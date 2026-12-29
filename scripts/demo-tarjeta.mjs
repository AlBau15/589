// Demostración de pago con tarjeta de prueba (Stripe) repartido por el contrato en Arbitrum Sepolia.
//   node scripts/demo-tarjeta.mjs crear <contrato> <creador> <montoMXN>   → imprime el id del cobro y su enlace
//   node scripts/demo-tarjeta.mjs repartir <contrato> <idDelCobro>        → espera el pago y lo reparte
// Variables: STRIPE_SECRET_KEY (de prueba), OPERADOR_PRIVATE_KEY y, opcional, ARBITRUM_RPC_URL.
import { appendFileSync } from 'node:fs';
import { createPublicClient, createWalletClient, getAddress, http } from 'viem';
import { privateKeyToAccount } from 'viem/accounts';
import { arbitrumSepolia } from 'viem/chains';
import { aCentavos, centavosAMicro, crearStripe, esperarPago, repartirCobro, revisarPlataforma } from '../src/tarjeta.js';

const escribir = (archivo, texto) => archivo && appendFileSync(archivo, `${texto}\n`);
const informar = (texto) => {
  console.log(texto);
  escribir(process.env.GITHUB_STEP_SUMMARY, texto);
};

async function principal([accion, contratoArg, ...resto]) {
  if (!['crear', 'repartir'].includes(accion) || !contratoArg || !resto[0]) {
    throw new Error('Uso: demo-tarjeta.mjs crear <contrato> <creador> <monto> | repartir <contrato> <cobro>');
  }
  const clave = (process.env.OPERADOR_PRIVATE_KEY ?? '').replace(/[\s"']/g, '').replace(/^0x/, '');
  if (!/^[0-9a-fA-F]{64}$/.test(clave)) throw new Error('OPERADOR_PRIVATE_KEY falta o no tiene 64 caracteres hexadecimales');
  const contrato = getAddress(contratoArg.toLowerCase());
  const cuenta = privateKeyToAccount(`0x${clave}`);
  const transport = http(process.env.ARBITRUM_RPC_URL?.replace(/[\s"']/g, '') || undefined);
  const publico = createPublicClient({ chain: arbitrumSepolia, transport });
  const stripe = crearStripe({ clave: process.env.STRIPE_SECRET_KEY?.trim() });

  if (accion === 'crear') {
    const creador = getAddress(resto[0].toLowerCase());
    const centavos = aCentavos(resto[1] ?? '');
    await revisarPlataforma({ publico, cuenta, contrato, monto: centavosAMicro(centavos) });
    const sesion = await stripe.crearSesion({
      centavos,
      creador,
      articulo: 'Lancha Coral (artículo de demostración)',
      urlExito: 'https://github.com/AlBau15/589/actions/workflows/demo-tarjeta.yml',
    });
    escribir(process.env.GITHUB_OUTPUT, `cobro=${sesion.id}`);
    informar('## 1. Paga con una tarjeta de prueba\n');
    informar(`**[Abrir la página de pago de $${(centavos / 100).toFixed(2)} MXN](${sesion.url})**\n`);
    informar('Tarjeta `4242 4242 4242 4242`, cualquier fecha futura y cualquier CVC. No uses una tarjeta real.\n');
    informar(`Tienes 35 minutos. Cobro: \`${sesion.id}\`\n`);
    return;
  }

  const sesion = await esperarPago({ stripe, sesionId: resto[0] });
  console.log('Pago con tarjeta aprobado. Repartiendo…');
  const wallet = createWalletClient({ account: cuenta, chain: arbitrumSepolia, transport });
  const r = await repartirCobro({ sesion, publico, wallet, contrato });
  if (r.yaRepartido) return informar(`## Este cobro ya estaba repartido\n\nOrden \`${r.orderId}\`. No se movió dinero otra vez.`);
  const mxnb = (v) => `${(Number(v) / 1e6).toFixed(2)} MXNB`;
  informar('## 2. El contrato repartió el pago\n');
  informar('| Parte | Monto |\n|---|---|');
  informar(`| Cobrado con tarjeta | $${(sesion.amount_total / 100).toFixed(2)} MXN |`);
  informar(`| Creador \`${r.creador}\` | ${mxnb(r.montoCreador)} |`);
  informar(`| Tesorería | ${mxnb(r.montoPlataforma)} |\n`);
  informar(`[Ver la transacción](https://arbitrum-sepolia.blockscout.com/tx/${r.hash}?tab=logs) · orden \`${r.orderId}\``);
}

principal(process.argv.slice(2)).catch((error) => {
  const mensaje = error.shortMessage ?? error.message;
  console.error(process.env.GITHUB_ACTIONS ? `::error::${mensaje.replaceAll('\n', ' ')}` : mensaje);
  process.exitCode = 1;
});
