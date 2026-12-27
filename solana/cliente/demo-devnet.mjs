// Demo de punta a punta en Solana devnet: inicializa el programa recién desplegado, crea un token de prueba
// con 6 decimales (hace de MXNB), firma una orden con el operador y la paga desde un comprador SIN SOL.
// Comprueba el reparto 95/5 y que la misma orden no se puede cobrar dos veces.
//
// Uso: PROGRAMA=<program id> KEYPAIR=<ruta al JSON de la wallet> node demo-devnet.mjs
//   KEYPAIR debe ser la autoridad de actualización del programa (quien lo desplegó) y tener SOL de devnet.
//   SOLANA_RPC_URL es opcional (por defecto, la RPC pública de devnet).
import crypto from 'node:crypto';
import fs from 'node:fs';
import { Connection, Keypair, PublicKey, Transaction, sendAndConfirmTransaction } from '@solana/web3.js';
import { createMint, getAccount, getOrCreateAssociatedTokenAccount, mintTo } from '@solana/spl-token';
import { instruccionFirma, instruccionInicializar, instruccionPagar, pdaConfig } from './orden.mjs';

const RPC = process.env.SOLANA_RPC_URL || 'https://api.devnet.solana.com';
const COMISION_BPS = 500;
const MONTO = 100_000_000n; // 100 tokens de 6 decimales
const enlace = (firma) => `https://explorer.solana.com/tx/${firma}?cluster=devnet`;
const cuentaEnlace = (k) => `https://explorer.solana.com/address/${k}?cluster=devnet`;

if (!process.env.PROGRAMA || !process.env.KEYPAIR) {
  console.error('Uso: PROGRAMA=<program id> KEYPAIR=<ruta al JSON> node demo-devnet.mjs');
  process.exit(1);
}
const programa = new PublicKey(process.env.PROGRAMA);
const admin = Keypair.fromSecretKey(Uint8Array.from(JSON.parse(fs.readFileSync(process.env.KEYPAIR, 'utf8'))));
const conexion = new Connection(RPC, 'confirmed');
const resumen = [];
const paso = (texto) => {
  console.log(`\n▶ ${texto}`);
};

paso(`Programa ${programa.toBase58()} · admin ${admin.publicKey.toBase58()}`);
if (await conexion.getAccountInfo(pdaConfig(programa))) {
  console.error('Este programa ya está inicializado. La demo necesita un despliegue nuevo (cada ejecución del workflow despliega uno).');
  process.exit(1);
}

// Participantes de la demo. El operador se genera aquí solo para la prueba: en producción es la clave del backend.
const operador = Keypair.generate();
const comprador = Keypair.generate(); // sin SOL: el admin paga comisiones y alquiler
const creador = Keypair.generate().publicKey;
const tesoreria = Keypair.generate().publicKey;

paso('Creando el token de prueba (6 decimales, hace de MXNB) y las cuentas de token');
const mint = await createMint(conexion, admin, admin.publicKey, null, 6);
const cuentaDe = async (dueno) => (await getOrCreateAssociatedTokenAccount(conexion, admin, mint, dueno)).address;
const compradorToken = await cuentaDe(comprador.publicKey);
const creadorToken = await cuentaDe(creador);
const tesoreriaToken = await cuentaDe(tesoreria);
await mintTo(conexion, admin, mint, compradorToken, admin, 1_000_000_000n);
console.log(`  mint ${mint.toBase58()} · el comprador tiene 1,000 tokens`);

paso('Inicializando el programa (solo puede la autoridad de actualización)');
const dominio = crypto.randomBytes(32);
const firmaInit = await sendAndConfirmTransaction(
  conexion,
  new Transaction().add(
    instruccionInicializar({ programId: programa, mint, admin: admin.publicKey, operador: operador.publicKey, tesoreria, comisionBps: COMISION_BPS, dominio }),
  ),
  [admin],
);
console.log(`  ${enlace(firmaInit)}`);

paso('El operador firma una orden de 100 tokens (fuera de la cadena) y el comprador la paga');
const orden = {
  orderId: crypto.randomBytes(16),
  comprador: comprador.publicKey,
  creador,
  monto: MONTO,
  comisionBps: COMISION_BPS,
  expiraEn: BigInt(Math.floor(Date.now() / 1000) + 900),
};
const transaccionPago = () =>
  new Transaction().add(
    instruccionFirma({ programId: programa, dominio, orden, operadorSecretKey: operador.secretKey }),
    instruccionPagar({ programId: programa, orden, pagador: admin.publicKey, mint, compradorToken, creadorToken, tesoreriaToken }),
  );
const firmaPago = await sendAndConfirmTransaction(conexion, transaccionPago(), [admin, comprador]);
console.log(`  ${enlace(firmaPago)}`);

paso('Comprobando el reparto');
const saldo = async (cuenta) => (await getAccount(conexion, cuenta)).amount;
const [deCreador, deTesoreria, solComprador] = await Promise.all([
  saldo(creadorToken),
  saldo(tesoreriaToken),
  conexion.getBalance(comprador.publicKey),
]);
console.log(`  creador ${deCreador} · tesorería ${deTesoreria} · SOL del comprador ${solComprador}`);
const repartoOk = deCreador === 95_000_000n && deTesoreria === 5_000_000n;
if (!repartoOk) {
  console.error('  ✗ El reparto no es 95/5');
  process.exitCode = 1;
}

paso('Intentando cobrar la misma orden otra vez (debe fallar)');
let segundoCobroRechazado = false;
try {
  await sendAndConfirmTransaction(conexion, transaccionPago(), [admin, comprador]);
} catch (error) {
  segundoCobroRechazado = /already in use/.test(String(error?.transactionLogs ?? error?.logs ?? error));
  console.log(`  rechazado: ${segundoCobroRechazado ? 'sí, la orden ya estaba registrada' : String(error.message).slice(0, 200)}`);
}
if (!segundoCobroRechazado) {
  console.error('  ✗ El segundo cobro no se rechazó como se esperaba');
  process.exitCode = 1;
}

resumen.push(
  '## Demo en Solana devnet',
  '',
  '| | |',
  '|---|---|',
  `| Programa | [\`${programa.toBase58()}\`](${cuentaEnlace(programa.toBase58())}) |`,
  `| Token de prueba (6 decimales) | [\`${mint.toBase58()}\`](${cuentaEnlace(mint.toBase58())}) |`,
  `| Inicialización | [ver transacción](${enlace(firmaInit)}) |`,
  `| Pago de 100 tokens | [ver transacción](${enlace(firmaPago)}) |`,
  `| Recibió el creador | ${Number(deCreador) / 1e6} (95 %) ${deCreador === 95_000_000n ? '✅' : '❌'} |`,
  `| Recibió la tesorería | ${Number(deTesoreria) / 1e6} (5 %) ${deTesoreria === 5_000_000n ? '✅' : '❌'} |`,
  `| SOL del comprador | ${solComprador} (no paga comisiones) |`,
  `| Segundo cobro de la misma orden | ${segundoCobroRechazado ? 'rechazado ✅' : 'NO rechazado ❌'} |`,
);
if (process.env.GITHUB_STEP_SUMMARY) fs.appendFileSync(process.env.GITHUB_STEP_SUMMARY, `${resumen.join('\n')}\n`);
console.log(`\n${resumen.join('\n')}`);
