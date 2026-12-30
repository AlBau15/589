// Demostración: compras en MXNB con el pago apartado en CompraSeguraMXNB hasta que el comprador acepta o vence un plazo.
// La wallet de la plataforma hace de comprador y de operador; el vendedor solo recibe.
import crypto from 'node:crypto';
import { BaseError, ContractFunctionRevertedError, getAddress, parseAbi, parseEventLogs } from 'viem';
import { firmarCompra } from './firmas-compra.js';
import { abiErc20, confirmar } from './tarjeta.js';

export const ESTADOS = ['Inexistente', 'Apartada', 'Enviada', 'Entregada', 'En disputa', 'Pagada', 'Devuelta'];

export const abiCompra = parseAbi([
  'struct Orden { bytes16 compraId; address comprador; address vendedor; uint128 monto; uint16 comisionBps; uint64 limiteEnvio; uint64 expiraEn; }',
  'struct Compra { address comprador; uint8 estado; uint64 limite; address vendedor; uint16 comisionBps; uint64 limiteTotal; uint128 monto; }',
  'function apartarPago(Orden orden, bytes firma)',
  'function confirmarRecepcion(bytes16 compraId)',
  'function registrarEnvio(bytes16 compraId)',
  'function registrarEntrega(bytes16 compraId)',
  'function liberarPorPlazo(bytes16 compraId)',
  'function reembolsarPorPlazo(bytes16 compraId)',
  'function compras(bytes16 compraId) view returns (Compra)',
  'function comisionBps() view returns (uint16)',
  'function operador() view returns (address)',
  'function mxnb() view returns (address)',
  'function paused() view returns (bool)',
  'event VendedorPagado(bytes16 indexed compraId, address indexed vendedor, uint256 montoVendedor, uint256 montoPlataforma)',
  'event CompradorReembolsado(bytes16 indexed compraId, address indexed comprador, uint256 monto)',
  'error NoAutorizado()',
  'error DireccionInvalida()',
  'error ComisionCambiada()',
  'error MontoInvalido()',
  'error MontoRecibidoIncorrecto()',
  'error PlazoInvalido()',
  'error FirmaInvalida()',
  'error OrdenExpirada()',
  'error CompraYaExiste()',
  'error EstadoInvalido()',
  'error PlazoVigente()',
  'error PlazoVencido()',
  'error EnforcedPause()',
]);

const esperar = (ms) => new Promise((r) => setTimeout(r, ms));

export function crearDemo({ publico, wallet, contrato, pausaMs = 1_500 }) {
  const { account: cuenta } = wallet;
  const leer = (functionName, args) => publico.readContract({ address: contrato, abi: abiCompra, functionName, args });

  // El nodo que responde puede ir un bloque atrás del paso anterior y rechazar el siguiente: se reintenta la
  // simulación, nunca el envío.
  async function llamar(functionName, args) {
    for (let intento = 1; ; intento++) {
      let request;
      try {
        ({ request } = await publico.simulateContract({ account: cuenta, address: contrato, abi: abiCompra, functionName, args }));
      } catch (error) {
        const revirtio = error instanceof BaseError && error.walk((e) => e instanceof ContractFunctionRevertedError);
        if (!revirtio || intento === 5) throw error;
        await esperar(pausaMs);
        continue;
      }
      return confirmar(publico, await wallet.writeContract(request));
    }
  }

  const resultado = (recibo) => {
    const [evento] = parseEventLogs({ abi: abiCompra, eventName: ['VendedorPagado', 'CompradorReembolsado'], logs: recibo.logs });
    if (!evento) throw new Error('La transacción no movió el dinero apartado');
    return { hash: recibo.transactionHash, evento: evento.eventName, ...evento.args };
  };

  return {
    leerCompra: async (compraId) => {
      const compra = await leer('compras', [compraId]);
      return { ...compra, estado: ESTADOS[compra.estado] };
    },

    async apartar({ vendedor, monto, segundosEnvio }) {
      const [red, operador, token, comisionBps, pausado] = await Promise.all([
        publico.getChainId(),
        leer('operador'),
        leer('mxnb'),
        leer('comisionBps'),
        leer('paused'),
      ]);
      if (red !== 421614) throw new Error(`La demostración solo funciona en Arbitrum Sepolia (421614), no en ${red}`);
      if (getAddress(operador) !== cuenta.address) throw new Error(`La clave es de ${cuenta.address}, pero el operador es ${operador}`);
      if (pausado) throw new Error('El contrato está en pausa');
      if (vendedor === cuenta.address) throw new Error('El vendedor debe ser una wallet distinta de la del comprador');
      const [saldo, gas] = await Promise.all([
        publico.readContract({ address: token, abi: abiErc20, functionName: 'balanceOf', args: [cuenta.address] }),
        publico.getBalance({ address: cuenta.address }),
      ]);
      if (saldo < monto) throw new Error(`El comprador ${cuenta.address} tiene ${Number(saldo) / 1e6} MXNB y necesita ${Number(monto) / 1e6}`);
      if (gas < 50_000_000_000_000n) throw new Error(`La wallet ${cuenta.address} necesita ETH de Arbitrum Sepolia para el gas`);

      const permiso = () =>
        publico.readContract({ address: token, abi: abiErc20, functionName: 'allowance', args: [cuenta.address, contrato] });
      if ((await permiso()) < monto) {
        await confirmar(publico, await wallet.writeContract({ address: token, abi: abiErc20, functionName: 'approve', args: [contrato, monto] }));
        for (let i = 0; i < 10 && (await permiso()) < monto; i++) await esperar(pausaMs);
      }

      const { timestamp } = await publico.getBlock();
      const orden = {
        compraId: `0x${crypto.randomBytes(16).toString('hex')}`,
        comprador: cuenta.address,
        vendedor,
        monto,
        comisionBps,
        limiteEnvio: timestamp + BigInt(segundosEnvio),
        expiraEn: timestamp + 900n,
      };
      const firma = await firmarCompra(cuenta, { chainId: 421614, contrato, orden });
      const recibo = await llamar('apartarPago', [orden, firma]);
      return { ...orden, hash: recibo.transactionHash };
    },

    confirmar: async (compraId) => resultado(await llamar('confirmarRecepcion', [compraId])),

    async entregar(compraId) {
      const envio = await llamar('registrarEnvio', [compraId]);
      const entrega = await llamar('registrarEntrega', [compraId]);
      return { hashEnvio: envio.transactionHash, hashEntrega: entrega.transactionHash };
    },

    // Espera a que la red pase de `limite` (segundos), según el reloj de la blockchain.
    async esperarPlazo(limite) {
      while ((await publico.getBlock()).timestamp < limite) await esperar(pausaMs * 4);
    },

    // Termina una compra cuyo plazo venció: paga al vendedor si se entregó, o reembolsa al comprador.
    async terminarPorPlazo(compraId) {
      const { estado, limite } = await this.leerCompra(compraId);
      if (estado === 'Inexistente') throw new Error(`No existe la compra ${compraId} en este contrato`);
      if (estado === 'Pagada' || estado === 'Devuelta') return { yaTerminada: estado };
      const { timestamp } = await publico.getBlock();
      if (timestamp < limite) return { faltan: Number(limite - timestamp), limite: Number(limite), estado };
      return resultado(await llamar(estado === 'Entregada' ? 'liberarPorPlazo' : 'reembolsarPorPlazo', [compraId]));
    },
  };
}
