import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import { afterEach, test } from 'node:test';
import { obtenerParesConversion } from '../../src/juno.js';
import { normalizarPares, paresCon } from '../../scripts/pares-juno.mjs';

// Forma del ejemplo de la documentación de Juno: por activo de origen, sus destinos con decimales y límites.
const RESPUESTA_DOC = [
  {
    source_asset: 'mxnb',
    target_assets: [{ asset: 'usdc', decimals: 6, min_source_amount: '25000', max_source_amount: '5000000' }],
  },
  { source_asset: 'usdc', target_assets: [{ asset: 'mxnb', decimals: 6, min_source_amount: '1000', max_source_amount: '250000' }] },
];

test('normaliza la respuesta con la forma de la documentación', () => {
  assert.deepEqual(normalizarPares(RESPUESTA_DOC), [
    { origen: 'MXNB', destino: 'USDC', decimales: 6, minimo: '25000', maximo: '5000000' },
    { origen: 'USDC', destino: 'MXNB', decimales: 6, minimo: '1000', maximo: '250000' },
  ]);
});

test('acepta destinos como texto y la lista envuelta en un objeto', () => {
  const filas = normalizarPares({ assets: [{ asset: 'MXNB', convertible_assets: ['USDC', 'RLUSD'] }] });
  assert.deepEqual(filas.map((f) => `${f.origen}>${f.destino}`), ['MXNB>USDC', 'MXNB>RLUSD']);
});

test('detecta si un activo aparece como origen o como destino', () => {
  const filas = normalizarPares([...RESPUESTA_DOC, { source_asset: 'RLUSD', target_assets: [{ asset: 'MXNB' }] }]);
  assert.equal(paresCon(filas, 'rlusd').length, 1);
  assert.equal(paresCon(filas, 'USDC').length, 2);
  assert.equal(paresCon(normalizarPares(RESPUESTA_DOC), 'RLUSD').length, 0);
});

test('una respuesta desconocida da cero filas en vez de fallar', () => {
  assert.deepEqual(normalizarPares({ algo: 'raro' }), []);
  assert.deepEqual(normalizarPares(null), []);
});

const fetchOriginal = globalThis.fetch;
afterEach(() => {
  globalThis.fetch = fetchOriginal;
});

test('obtenerParesConversion hace un GET firmado a retrieve_conversion_assets', async () => {
  process.env.JUNO_BASE_URL = 'https://stage.buildwithjuno.com';
  process.env.JUNO_API_KEY = 'clave-prueba';
  process.env.JUNO_API_SECRET = 'secreto-prueba';
  let llamada;
  globalThis.fetch = async (url, opciones) => {
    llamada = { url, opciones };
    return new Response(JSON.stringify({ success: true, payload: RESPUESTA_DOC }), { status: 200 });
  };

  assert.deepEqual(await obtenerParesConversion(), RESPUESTA_DOC);
  assert.equal(llamada.url, 'https://stage.buildwithjuno.com/mint_platform/v1/retrieve_conversion_assets');
  assert.equal(llamada.opciones.method, 'GET');
  assert.equal(llamada.opciones.body, undefined);

  const [, clave, nonce, firma] = /^Bitso ([^:]+):(\d+):([0-9a-f]{64})$/.exec(llamada.opciones.headers.Authorization);
  assert.equal(clave, 'clave-prueba');
  const esperada = crypto
    .createHmac('sha256', 'secreto-prueba')
    .update(`${nonce}GET/mint_platform/v1/retrieve_conversion_assets`)
    .digest('hex');
  assert.equal(firma, esperada);
});
