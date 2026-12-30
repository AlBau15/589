// Demostración de compras con el pago apartado en CompraSeguraMXNB (Arbitrum Sepolia).
//   node scripts/demo-compra-segura.mjs <gusto|no-gusto|revision> <contrato> <vendedor> <montoMXN>
//   node scripts/demo-compra-segura.mjs terminar <contrato> <compraId>
// Variables: OPERADOR_PRIVATE_KEY y, opcionales, ARBITRUM_RPC_URL y SEGUNDOS_PLAZO (historia "no-gusto").
import { appendFileSync } from 'node:fs';
import { createPublicClient, createWalletClient, getAddress, http } from 'viem';
import { privateKeyToAccount } from 'viem/accounts';
import { arbitrumSepolia } from 'viem/chains';
import { crearDemo } from '../src/compra-segura.js';
import { aCentavos, centavosAMicro } from '../src/tarjeta.js';

const informar = (texto) => {
  console.log(texto);
  if (process.env.GITHUB_STEP_SUMMARY) appendFileSync(process.env.GITHUB_STEP_SUMMARY, `${texto}\n`);
};
const mxnb = (v) => `${(Number(v) / 1e6).toFixed(2)} MXNB`;
const tx = (hash) => `[ver](https://arbitrum-sepolia.blockscout.com/tx/${hash})`;
const fecha = (s) =>
  new Date(Number(s) * 1000).toLocaleString('es-MX', { timeZone: 'America/Mexico_City', dateStyle: 'long', timeStyle: 'short' });

const TITULOS = {
  gusto: 'Usado en persona: le gustó',
  'no-gusto': 'Usado en persona: no le gustó',
  revision: 'Nuevo con plazo de revisión',
};

function contarFinal(r) {
  if (r.evento === 'VendedorPagado') {
    informar(`| El vendedor cobró ${mxnb(r.montoVendedor)}; comisión ${mxnb(r.montoPlataforma)} | ${tx(r.hash)} |`);
  } else {
    informar(`| El comprador recuperó ${mxnb(r.monto)}, completo y sin comisión | ${tx(r.hash)} |`);
  }
}

async function principal([historia, contratoArg, ...resto]) {
  if (!(historia in TITULOS || historia === 'terminar') || !contratoArg || !resto[0]) {
    throw new Error('Uso: demo-compra-segura.mjs <gusto|no-gusto|revision> <contrato> <vendedor> <monto> | terminar <contrato> <compraId>');
  }
  const clave = (process.env.OPERADOR_PRIVATE_KEY ?? '').replace(/[\s"']/g, '').replace(/^0x/, '');
  if (!/^[0-9a-fA-F]{64}$/.test(clave)) throw new Error('OPERADOR_PRIVATE_KEY falta o no tiene 64 caracteres hexadecimales');
  const transport = http(process.env.ARBITRUM_RPC_URL?.replace(/[\s"']/g, '') || undefined);
  const demo = crearDemo({
    publico: createPublicClient({ chain: arbitrumSepolia, transport }),
    wallet: createWalletClient({ account: privateKeyToAccount(`0x${clave}`), chain: arbitrumSepolia, transport }),
    contrato: getAddress(contratoArg.trim().toLowerCase()),
  });

  if (historia === 'terminar') {
    const compraId = resto[0].trim().toLowerCase();
    if (!/^0x[0-9a-f]{32}$/.test(compraId)) throw new Error('El número de compra debe ser 0x seguido de 32 caracteres');
    const r = await demo.terminarPorPlazo(compraId);
    informar(`## Compra \`${compraId}\`\n`);
    if (r.yaTerminada) return informar(`Ya había terminado: ${r.yaTerminada.toLowerCase()}. No se movió dinero.`);
    if (r.faltan) return informar(`Todavía no se puede terminar (${r.estado.toLowerCase()}). El plazo vence el **${fecha(r.limite)}**, hora del centro de México.`);
    informar('| Paso | Transacción |\n|---|---|');
    return contarFinal(r);
  }

  const vendedor = getAddress(resto[0].trim().toLowerCase());
  const monto = centavosAMicro(aCentavos((resto[1] ?? '').trim()));
  const segundosEnvio = historia === 'no-gusto' ? Number(process.env.SEGUNDOS_PLAZO || 180) : 86_400;

  const compra = await demo.apartar({ vendedor, monto, segundosEnvio });
  informar(`## ${TITULOS[historia]}\n`);
  informar('| Paso | Transacción |\n|---|---|');
  informar(`| El comprador apartó ${mxnb(monto)} en el contrato | ${tx(compra.hash)} |`);

  if (historia === 'gusto') {
    informar('| Se ven, revisa el producto y le gusta | — |');
    contarFinal(await demo.confirmar(compra.compraId));
  } else if (historia === 'no-gusto') {
    informar(`| Se ven, lo revisa y no firma. El vendedor se queda con el producto; se esperan ${Math.round(segundosEnvio / 60)} minutos de plazo | — |`);
    await demo.esperarPlazo(compra.limiteEnvio);
    contarFinal(await demo.terminarPorPlazo(compra.compraId));
  } else {
    const { hashEnvio, hashEntrega } = await demo.entregar(compra.compraId);
    informar(`| Se registró el envío | ${tx(hashEnvio)} |`);
    informar(`| Se registró la entrega y empezó el plazo de revisión | ${tx(hashEntrega)} |`);
    const { limite } = await demo.leerCompra(compra.compraId);
    informar(`\nEl dinero sigue apartado. El vendedor puede cobrar desde el **${fecha(limite)}**, hora del centro de México.\n`);
    informar('Ese día, lanza de nuevo este workflow con la historia **Terminar una compra pendiente** y este número de compra:\n');
    informar(`\`\`\`\n${compra.compraId}\n\`\`\``);
    return;
  }
  informar(`\nNúmero de compra: \`${compra.compraId}\``);
}

principal(process.argv.slice(2)).catch((error) => {
  const mensaje = error.shortMessage ?? error.message;
  console.error(process.env.GITHUB_ACTIONS ? `::error::${mensaje.replaceAll('\n', ' ')}` : mensaje);
  process.exitCode = 1;
});
