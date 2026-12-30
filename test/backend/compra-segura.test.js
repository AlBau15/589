import assert from 'node:assert/strict';
import { test } from 'node:test';
import { encodeAbiParameters, encodeEventTopics } from 'viem';
import { privateKeyToAccount } from 'viem/accounts';
import { abiCompra, crearDemo } from '../../src/compra-segura.js';

// Clave pública de pruebas (anvil #0). NUNCA usarla en producción.
const account = privateKeyToAccount('0xac0974bec39a17e36ba4a6b4d238ff944bacb478cbed5efcae784d7bf4f2ff80');
const contrato = '0x00000000000000000000000000000000c0ffee02';
const vendedor = '0xc92C88D24B2ad8CAc1f0DeFf7bf56BEA9A73ba93';
const ID = '0x000102030405060708090a0b0c0d0e0f';

const reciboPagado = {
  status: 'success',
  transactionHash: '0xabc',
  logs: [
    {
      address: contrato,
      topics: encodeEventTopics({ abi: abiCompra, eventName: 'VendedorPagado', args: { compraId: ID, vendedor } }),
      data: encodeAbiParameters([{ type: 'uint256' }, { type: 'uint256' }], [95_000_000n, 5_000_000n]),
    },
  ],
};

function preparar({ estado = 3, limite = 100n, ahora = 100n, lecturas = {}, red = 421614 } = {}) {
  const llamadas = [];
  const publico = {
    getChainId: async () => red,
    getBalance: async () => 10n ** 18n,
    getBlock: async () => ({ timestamp: ahora }),
    readContract: async ({ functionName }) =>
      ({ compras: { estado, limite }, operador: account.address, mxnb: contrato, comisionBps: 500, paused: false, balanceOf: 10n ** 9n, ...lecturas })[functionName],
    simulateContract: async ({ functionName }) => ({ request: { functionName } }),
    waitForTransactionReceipt: async () => reciboPagado,
  };
  const wallet = { account, writeContract: async ({ functionName }) => (llamadas.push(functionName), '0xabc') };
  return { demo: crearDemo({ publico, wallet, contrato, pausaMs: 1 }), llamadas };
}

test('al vencer el plazo paga si se entregó y reembolsa si no', async () => {
  for (const [estado, esperada] of [[1, 'reembolsarPorPlazo'], [2, 'reembolsarPorPlazo'], [3, 'liberarPorPlazo'], [4, 'reembolsarPorPlazo']]) {
    const { demo, llamadas } = preparar({ estado });
    await demo.terminarPorPlazo(ID);
    assert.deepEqual(llamadas, [esperada]);
  }
});

test('no envía nada si el plazo sigue vigente, ya terminó o la compra no existe', async () => {
  const vigente = preparar({ limite: 160n });
  assert.deepEqual(await vigente.demo.terminarPorPlazo(ID), { faltan: 60, limite: 160, estado: 'Entregada' });
  const pagada = preparar({ estado: 5 });
  assert.deepEqual(await pagada.demo.terminarPorPlazo(ID), { yaTerminada: 'Pagada' });
  const inexistente = preparar({ estado: 0 });
  await assert.rejects(inexistente.demo.terminarPorPlazo(ID), /No existe la compra/);
  for (const { llamadas } of [vigente, pagada, inexistente]) assert.deepEqual(llamadas, []);
});

test('devuelve el reparto que emitió el contrato', async () => {
  const r = await preparar().demo.confirmar(ID);
  assert.equal(r.evento, 'VendedorPagado');
  assert.equal(r.montoVendedor, 95_000_000n);
  assert.equal(r.montoPlataforma, 5_000_000n);
});

test('no aparta en otra red, sin fondos, en pausa, con otro operador ni si vendedor y comprador coinciden', async () => {
  const datos = { vendedor, monto: 100_000_000n, segundosEnvio: 60 };
  const casos = [
    [{ red: 42161 }, datos, /solo funciona en Arbitrum Sepolia/],
    [{ lecturas: { balanceOf: 1n } }, datos, /necesita 100/],
    [{ lecturas: { paused: true } }, datos, /en pausa/],
    [{ lecturas: { operador: vendedor } }, datos, /el operador es/],
    [{}, { ...datos, vendedor: account.address }, /wallet distinta/],
  ];
  for (const [opciones, compra, error] of casos) {
    const { demo, llamadas } = preparar(opciones);
    await assert.rejects(demo.apartar(compra), error);
    assert.deepEqual(llamadas, []);
  }
});
