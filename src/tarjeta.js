// Demostración: un cobro con tarjeta (Stripe, modo de prueba) que se reparte con PagoAtomicoMXNB.
// La wallet de la plataforma paga la orden; el cliente solo usa su tarjeta y nunca toca la blockchain.
import crypto from 'node:crypto';
import { getAddress, parseAbi, parseEventLogs } from 'viem';
import { firmarOrden } from './firmas.js';

const STRIPE_API = 'https://api.stripe.com/v1';
const STRIPE_VERSION = '2026-10-28.endive';
const CENTAVO_EN_MICRO = 10_000n; // 1 MXN = 100 centavos = 1,000,000 unidades de MXNB

export const abiPagos = parseAbi([
  'struct Orden { bytes16 orderId; address comprador; address creador; uint128 monto; uint16 comisionBps; uint64 expiraEn; }',
  'function pagarOrden(Orden orden, bytes firma)',
  'function estados(bytes16 orderId) view returns (uint8)',
  'function comisionBps() view returns (uint16)',
  'function operador() view returns (address)',
  'function mxnb() view returns (address)',
  'function paused() view returns (bool)',
  'event CompraConfirmada(bytes16 indexed orderId, address indexed comprador, address indexed creador, uint256 montoTotal, uint256 montoCreador, uint256 montoPlataforma)',
  'error EnforcedPause()',
  'error CompradorInvalido()',
  'error OrdenExpirada()',
  'error OrdenNoPagable()',
  'error MontoInvalido()',
  'error DireccionInvalida()',
  'error ComisionCambiada()',
  'error FirmaInvalida()',
]);
export const abiErc20 = parseAbi([
  'function balanceOf(address) view returns (uint256)',
  'function allowance(address, address) view returns (uint256)',
  'function approve(address, uint256) returns (bool)',
]);

const esperar = (ms) => new Promise((r) => setTimeout(r, ms));

export function aCentavos(texto) {
  if (!/^\d{1,5}(\.\d{1,2})?$/.test(texto)) throw new Error('El monto debe ser un número con hasta 2 decimales');
  const [pesos, decimales = ''] = texto.split('.');
  const centavos = Number(pesos) * 100 + Number(decimales.padEnd(2, '0'));
  if (centavos < 1_000 || centavos > 1_000_000) throw new Error('El monto debe estar entre 10 y 10,000 pesos');
  return centavos;
}

export const centavosAMicro = (centavos) => BigInt(centavos) * CENTAVO_EN_MICRO;

// El mismo cobro produce siempre la misma orden, así que el contrato impide repartirlo dos veces.
export const orderIdDeSesion = (sesionId) =>
  `0x${crypto.createHash('sha256').update(sesionId).digest('hex').slice(0, 32)}`;

export function crearStripe({ clave, pedir = fetch }) {
  if (!/^(sk|rk)_test_\w+$/.test(clave ?? '')) {
    throw new Error('STRIPE_SECRET_KEY debe ser una clave de prueba (sk_test_… o rk_test_…)');
  }
  const llamar = async (ruta, parametros, idempotencia) => {
    const respuesta = await pedir(`${STRIPE_API}${ruta}`, {
      method: parametros ? 'POST' : 'GET',
      headers: {
        Authorization: `Bearer ${clave}`,
        'Stripe-Version': STRIPE_VERSION,
        ...(parametros && { 'Content-Type': 'application/x-www-form-urlencoded' }),
        ...(idempotencia && { 'Idempotency-Key': idempotencia }),
      },
      body: parametros && new URLSearchParams(parametros).toString(),
      signal: AbortSignal.timeout(20_000),
    });
    const datos = await respuesta.json();
    if (!respuesta.ok) {
      throw Object.assign(new Error(`Stripe: ${datos.error?.message ?? respuesta.status}`), { status: respuesta.status });
    }
    return datos;
  };
  return {
    crearSesion: ({ centavos, creador, articulo, urlExito }) =>
      llamar(
        '/checkout/sessions',
        {
          mode: 'payment',
          'allowed_payment_method_types[0]': 'card',
          'line_items[0][quantity]': '1',
          'line_items[0][price_data][currency]': 'mxn',
          'line_items[0][price_data][unit_amount]': String(centavos),
          'line_items[0][price_data][product_data][name]': articulo,
          'metadata[creador]': creador,
          expires_at: String(Math.floor(Date.now() / 1000) + 35 * 60), // Stripe exige 30 minutos o más
          success_url: urlExito,
        },
        crypto.randomUUID()
      ),
    leerSesion: (id) => {
      if (!/^cs_test_\w+$/.test(id)) throw new Error('El cobro debe ser de prueba (cs_test_…)');
      return llamar(`/checkout/sessions/${id}`);
    },
  };
}

export async function esperarPago({ stripe, sesionId, limiteMs = 36 * 60_000, pausaMs = 5_000 }) {
  const fin = Date.now() + limiteMs;
  for (;;) {
    let sesion;
    try {
      sesion = await stripe.leerSesion(sesionId);
    } catch (error) {
      // Un fallo de red o del servidor es pasajero; un rechazo de Stripe no.
      if ((error.status && error.status < 500 && error.status !== 429) || Date.now() > fin) throw error;
    }
    if (sesion?.payment_status === 'paid') return sesion;
    if (sesion?.status === 'expired') throw new Error('El enlace de pago caducó sin pagarse. No se repartió nada.');
    if (Date.now() > fin) throw new Error('Nadie pagó a tiempo. No se repartió nada.');
    await esperar(pausaMs);
  }
}

// Comprueba la red y los fondos antes de cobrar, para no cobrar algo que no se pueda repartir.
export async function revisarPlataforma({ publico, cuenta, contrato, monto }) {
  const leer = (functionName) => publico.readContract({ address: contrato, abi: abiPagos, functionName });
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
  const [saldo, gas] = await Promise.all([
    publico.readContract({ address: token, abi: abiErc20, functionName: 'balanceOf', args: [cuenta.address] }),
    publico.getBalance({ address: cuenta.address }),
  ]);
  if (saldo < monto) {
    throw new Error(`La wallet de la plataforma ${cuenta.address} tiene ${Number(saldo) / 1e6} MXNB y necesita ${Number(monto) / 1e6}`);
  }
  if (gas < 50_000_000_000_000n) throw new Error(`La wallet de la plataforma ${cuenta.address} necesita ETH de Arbitrum Sepolia para el gas`);
  return { token, comisionBps };
}

export const confirmar = async (publico, hash) => {
  const recibo = await publico.waitForTransactionReceipt({ hash });
  if (recibo.status !== 'success') throw new Error(`La transacción ${hash} se revirtió`);
  return recibo;
};

// Reparte un cobro ya pagado. Se puede repetir sin riesgo: si la orden ya consta como pagada, no hace nada.
export async function repartirCobro({ sesion, publico, wallet, contrato, pausaMs = 1_500 }) {
  if (sesion.livemode !== false || sesion.payment_status !== 'paid' || sesion.currency !== 'mxn') {
    throw new Error('El cobro no es un pago de prueba en pesos ya completado');
  }
  const { account: cuenta } = wallet;
  const orderId = orderIdDeSesion(sesion.id);
  const estado = await publico.readContract({ address: contrato, abi: abiPagos, functionName: 'estados', args: [orderId] });
  if (estado === 1) return { orderId, yaRepartido: true };
  if (estado !== 0) throw new Error(`La orden ${orderId} está cancelada en el contrato`);

  const monto = centavosAMicro(sesion.amount_total);
  const { token, comisionBps } = await revisarPlataforma({ publico, cuenta, contrato, monto });

  const permiso = () =>
    publico.readContract({ address: token, abi: abiErc20, functionName: 'allowance', args: [cuenta.address, contrato] });
  if ((await permiso()) < monto) {
    await confirmar(publico, await wallet.writeContract({ address: token, abi: abiErc20, functionName: 'approve', args: [contrato, monto] }));
    // El nodo que responde puede ir un bloque atrás del que confirmó el permiso.
    for (let i = 0; i < 10 && (await permiso()) < monto; i++) await esperar(pausaMs);
  }

  const { timestamp } = await publico.getBlock();
  const orden = {
    orderId,
    comprador: cuenta.address,
    creador: getAddress(sesion.metadata.creador),
    monto,
    comisionBps,
    expiraEn: timestamp + 900n,
  };
  const firma = await firmarOrden(cuenta, { chainId: 421614, contrato, orden });
  const { request } = await publico.simulateContract({
    account: cuenta,
    address: contrato,
    abi: abiPagos,
    functionName: 'pagarOrden',
    args: [orden, firma],
  });
  const recibo = await confirmar(publico, await wallet.writeContract(request));
  const [evento] = parseEventLogs({ abi: abiPagos, eventName: 'CompraConfirmada', logs: recibo.logs });
  if (evento?.args.orderId !== orderId) throw new Error('La transacción no emitió CompraConfirmada');
  return { orderId, hash: recibo.transactionHash, ...evento.args };
}
