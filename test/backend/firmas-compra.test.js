// Vector compartido con test/contracts/CompraSeguraMXNB.t.sol (test_VectorFirmaBackend): actualiza ambos a la vez.
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { privateKeyToAccount } from 'viem/accounts';
import { firmarCompra, hashCompra } from '../../src/firmas-compra.js';

// Clave pública de pruebas (anvil #0). NUNCA usarla en producción.
const CLAVE_PRUEBA = '0xac0974bec39a17e36ba4a6b4d238ff944bacb478cbed5efcae784d7bf4f2ff80';

const VECTOR = {
  chainId: 42161,
  contrato: '0x00000000000000000000000000000000c0ffee02',
  orden: {
    compraId: '0x000102030405060708090a0b0c0d0e0f',
    comprador: '0x000000000000000000000000000000000000aaaa',
    vendedor: '0x000000000000000000000000000000000000bbbb',
    monto: 3_000_000_000n,
    comisionBps: 500,
    limiteEnvio: 1_900_300_000n,
    expiraEn: 1_900_000_900n,
  },
};
const DIGEST = '0x8399eb53fb6a0151663e85dc4491a953ea1f4a9f354c8d2e2e5d75d6c36912a6';
const FIRMA =
  '0x867659eaf54354935bd9b0ab1b373e406da1cbf3782d607340e95e3469283819747289f364d9a56bb581bf180c8db1c022ae1c8efd3c36d1697a224bb5b2c5471b';

test('el digest y la firma de una compra coinciden con el vector del contrato', async () => {
  assert.equal(hashCompra(VECTOR), DIGEST);
  assert.equal(await firmarCompra(privateKeyToAccount(CLAVE_PRUEBA), VECTOR), FIRMA);
});

test('cambiar cualquier campo de la compra cambia el digest', () => {
  const campos = {
    compraId: '0x00000000000000000000000000000001',
    comprador: '0x000000000000000000000000000000000000cccc',
    vendedor: '0x000000000000000000000000000000000000cccc',
    monto: 1n,
    comisionBps: 0,
    limiteEnvio: 1n,
    expiraEn: 1n,
  };
  for (const [campo, valor] of Object.entries(campos)) {
    assert.notEqual(hashCompra({ ...VECTOR, orden: { ...VECTOR.orden, [campo]: valor } }), DIGEST, campo);
  }
  assert.notEqual(hashCompra({ ...VECTOR, chainId: 421614 }), DIGEST, 'chainId');
});
