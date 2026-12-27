// Vector de referencia compartido con el test de Rust `vector_cliente_js`
// (programs/pago_atomico_mxnb/tests/pago.rs). Si cambias el formato de la orden, actualiza ambos.
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { Keypair, PublicKey } from '@solana/web3.js';
import { datosPagarOrden, firmar, instruccionFirma, mensajeOrden } from './orden.mjs';

// Semilla de pruebas pública. NUNCA usarla con fondos reales.
const SEMILLA = Buffer.alloc(32, 1);
const PROGRAMA = '24LuNV3b7warnD198v6dyjfYxcP8phckZ4J9etKjDQjv';
const DOMINIO = Buffer.alloc(32, 42);
const ORDEN = {
  orderId: Buffer.from([...Array(16).keys()]),
  comprador: new PublicKey(Buffer.alloc(32, 1)),
  creador: new PublicKey(Buffer.alloc(32, 2)),
  monto: 100_000_000n,
  comisionBps: 500,
  expiraEn: 2_000_000_000n,
};
const MENSAJE = '5061676f41746f6d69636f4d584e423a76310fb6ef057a98fcf25d10b8160f0318d66061ab3828c50e1216debf28fc417cf52a2a2a2a2a2a2a2a2a2a2a2a2a2a2a2a2a2a2a2a2a2a2a2a2a2a2a2a2a2a2a2a000102030405060708090a0b0c0d0e0f0101010101010101010101010101010101010101010101010101010101010101020202020202020202020202020202020202020202020202020202020202020200e1f50500000000f4010094357700000000';
const FIRMA = '86178d3ce583f198a3fa6f9d759abb2f566efa4e1da160b7a5cde863b99a7dcae9e0e03954f4997f1f8d7f5b6a806251c78ebb7d622bbdf0e9542377251f2207';
const PAGAR = '8592496ad2a70f26000102030405060708090a0b0c0d0e0f0101010101010101010101010101010101010101010101010101010101010101020202020202020202020202020202020202020202020202020202020202020200e1f50500000000f4010094357700000000';

test('el mensaje coincide con el del programa', () => {
  assert.equal(mensajeOrden(PROGRAMA, DOMINIO, ORDEN).toString('hex'), MENSAJE);
});

test('la firma del operador coincide con el vector', () => {
  assert.equal(firmar(SEMILLA, Buffer.from(MENSAJE, 'hex')).toString('hex'), FIRMA);
});

test('los datos de pagar_orden coinciden con los que genera Anchor', () => {
  assert.equal(datosPagarOrden(ORDEN).toString('hex'), PAGAR);
});

test('la instrucción Ed25519 lleva la clave, la firma y el mensaje del vector', () => {
  const operador = Keypair.fromSeed(SEMILLA);
  const ix = instruccionFirma({ programId: PROGRAMA, dominio: DOMINIO, orden: ORDEN, operadorSecretKey: operador.secretKey });
  const datos = Buffer.from(ix.data).toString('hex');
  assert.ok(datos.includes(operador.publicKey.toBuffer().toString('hex')));
  assert.ok(datos.includes(FIRMA));
  assert.ok(datos.endsWith(MENSAJE));
});

test('cambiar cualquier campo cambia el mensaje', () => {
  for (const [campo, valor] of Object.entries({ monto: 1n, comisionBps: 0, expiraEn: 1n, creador: new PublicKey(Buffer.alloc(32, 9)) })) {
    assert.notEqual(mensajeOrden(PROGRAMA, DOMINIO, { ...ORDEN, [campo]: valor }).toString('hex'), MENSAJE, campo);
  }
});
