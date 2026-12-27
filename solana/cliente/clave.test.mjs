import assert from 'node:assert/strict';
import { test } from 'node:test';
import { Keypair } from '@solana/web3.js';
import { base58, leerClave } from './clave.mjs';

const ALFABETO = '123456789ABCDEFGHJKLMNPQRSTUVWXYZabcdefghijkmnopqrstuvwxyz';
const aBase58 = (bytes) => {
  let n = BigInt(`0x${Buffer.from(bytes).toString('hex') || '0'}`);
  let s = '';
  while (n > 0n) {
    s = ALFABETO[Number(n % 58n)] + s;
    n /= 58n;
  }
  for (const b of bytes) {
    if (b) break;
    s = `1${s}`;
  }
  return s;
};

test('lee la clave en JSON y en base58 (Phantom)', () => {
  const k = Keypair.generate();
  assert.deepEqual(leerClave(JSON.stringify(Array.from(k.secretKey))), k.secretKey);
  assert.deepEqual(leerClave(aBase58(k.secretKey)), k.secretKey);
  assert.deepEqual(leerClave(`  "${aBase58(k.secretKey)}"\n`), k.secretKey);
});

test('la dirección pública se convierte bien pero se rechaza por no ser una clave', () => {
  const k = Keypair.generate();
  assert.deepEqual(base58(k.publicKey.toBase58()), k.publicKey.toBytes());
  assert.throws(() => leerClave(k.publicKey.toBase58()), /dirección pública/);
});

test('rechaza claves vacías o con caracteres inválidos', () => {
  assert.throws(() => leerClave(''), /vacía/);
  assert.throws(() => leerClave('0OIl'), /base58/);
});
