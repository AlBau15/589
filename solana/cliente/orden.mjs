// Cliente del programa pago_atomico_mxnb (prototipo Solana): firma de órdenes por el operador e
// instrucciones del programa. Debe coincidir byte a byte con programs/pago_atomico_mxnb/src/mensaje.rs;
// el test vector.test.mjs y el test de Rust `vector_cliente_js` lo comprueban con el mismo vector.
import crypto from 'node:crypto';
import {
  Ed25519Program,
  PublicKey,
  SYSVAR_INSTRUCTIONS_PUBKEY,
  SystemProgram,
  TransactionInstruction,
} from '@solana/web3.js';
import { TOKEN_PROGRAM_ID } from '@solana/spl-token';

export const PREFIJO = Buffer.from('PagoAtomicoMXNB:v1');
export const LOADER_ACTUALIZABLE = new PublicKey('BPFLoaderUpgradeab1e11111111111111111111111');

const u64 = (v) => {
  const b = Buffer.alloc(8);
  b.writeBigUInt64LE(BigInt(v));
  return b;
};
const i64 = (v) => {
  const b = Buffer.alloc(8);
  b.writeBigInt64LE(BigInt(v));
  return b;
};
const u16 = (v) => {
  const b = Buffer.alloc(2);
  b.writeUInt16LE(Number(v));
  return b;
};
const clave = (k) => new PublicKey(k).toBuffer();
const bytes = (v, n, nombre) => {
  const b = Buffer.from(v);
  if (b.length !== n) throw new Error(`${nombre} debe tener ${n} bytes (tiene ${b.length})`);
  return b;
};

/** Discriminador de Anchor de una instrucción: sha256("global:<nombre>")[0..8]. */
export const discriminador = (nombre) => crypto.createHash('sha256').update(`global:${nombre}`).digest().subarray(0, 8);

/** Serialización Borsh de `Orden` (el mismo orden de campos que en Rust). */
export function serializarOrden(orden) {
  return Buffer.concat([
    bytes(orden.orderId, 16, 'orderId'),
    clave(orden.comprador),
    clave(orden.creador),
    u64(orden.monto),
    u16(orden.comisionBps),
    i64(orden.expiraEn),
  ]);
}

/** Mensaje que firma el operador (ver mensaje.rs). */
export function mensajeOrden(programId, dominio, orden) {
  return Buffer.concat([PREFIJO, clave(programId), bytes(dominio, 32, 'dominio'), serializarOrden(orden)]);
}

/** Firma Ed25519 con la semilla de 32 bytes de una clave de Solana (los primeros 32 bytes de secretKey). */
export function firmar(semilla, mensaje) {
  const der = Buffer.concat([Buffer.from('302e020100300506032b657004220420', 'hex'), bytes(semilla, 32, 'semilla')]);
  const privada = crypto.createPrivateKey({ key: der, format: 'der', type: 'pkcs8' });
  return crypto.sign(null, mensaje, privada);
}

/** Firma una orden y devuelve la instrucción del programa Ed25519 que va justo antes de pagar_orden. */
export function instruccionFirma({ programId, dominio, orden, operadorSecretKey }) {
  const operador = Buffer.from(operadorSecretKey);
  const mensaje = mensajeOrden(programId, dominio, orden);
  const firma = firmar(operador.subarray(0, 32), mensaje);
  return Ed25519Program.createInstructionWithPublicKey({
    publicKey: operador.subarray(32, 64),
    message: mensaje,
    signature: firma,
  });
}

export const pdaConfig = (programId) => PublicKey.findProgramAddressSync([Buffer.from('config')], new PublicKey(programId))[0];
export const pdaOrden = (programId, orderId) =>
  PublicKey.findProgramAddressSync([Buffer.from('orden'), Buffer.from(orderId)], new PublicKey(programId))[0];
export const pdaProgramData = (programId) =>
  PublicKey.findProgramAddressSync([new PublicKey(programId).toBuffer()], LOADER_ACTUALIZABLE)[0];

export const datosPagarOrden = (orden) => Buffer.concat([discriminador('pagar_orden'), serializarOrden(orden)]);

export const datosInicializar = ({ operador, tesoreria, comisionBps, dominio }) =>
  Buffer.concat([
    discriminador('inicializar'),
    clave(operador),
    clave(tesoreria),
    u16(comisionBps),
    bytes(dominio, 32, 'dominio'),
  ]);

const cuenta = (pubkey, { firma = false, escritura = false } = {}) => ({
  pubkey: new PublicKey(pubkey),
  isSigner: firma,
  isWritable: escritura,
});

/** Instrucción pagar_orden. Las cuentas van en el mismo orden que `PagarOrden` en lib.rs. */
export function instruccionPagar({ programId, orden, pagador, mint, compradorToken, creadorToken, tesoreriaToken, tokenProgram = TOKEN_PROGRAM_ID }) {
  return new TransactionInstruction({
    programId: new PublicKey(programId),
    keys: [
      cuenta(pdaConfig(programId)),
      cuenta(pdaOrden(programId, orden.orderId), { escritura: true }),
      cuenta(orden.comprador, { firma: true }),
      cuenta(pagador, { firma: true, escritura: true }),
      cuenta(mint),
      cuenta(compradorToken, { escritura: true }),
      cuenta(creadorToken, { escritura: true }),
      cuenta(tesoreriaToken, { escritura: true }),
      cuenta(tokenProgram),
      cuenta(SystemProgram.programId),
      cuenta(SYSVAR_INSTRUCTIONS_PUBKEY),
    ],
    data: datosPagarOrden(orden),
  });
}

/** Instrucción inicializar. Solo la acepta la autoridad de actualización del programa. */
export function instruccionInicializar({ programId, mint, admin, operador, tesoreria, comisionBps, dominio }) {
  return new TransactionInstruction({
    programId: new PublicKey(programId),
    keys: [
      cuenta(pdaConfig(programId), { escritura: true }),
      cuenta(mint),
      cuenta(admin, { firma: true, escritura: true }),
      cuenta(programId),
      cuenta(pdaProgramData(programId)),
      cuenta(SystemProgram.programId),
    ],
    data: datosInicializar({ operador, tesoreria, comisionBps, dominio }),
  });
}
