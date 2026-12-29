import assert from 'node:assert/strict';
import { test } from 'node:test';
import { aCentavos, centavosAMicro, crearStripe, esperarPago, orderIdDeSesion, repartirCobro } from '../../src/tarjeta.js';

const clave = 'sk_test_abc';
const responder = (datos, status = 200) => ({ ok: status < 400, status, json: async () => datos });

test('convierte pesos a centavos y a unidades de MXNB', () => {
  assert.equal(aCentavos('100'), 10_000);
  assert.equal(aCentavos('12.5'), 1_250);
  assert.equal(centavosAMicro(10_000), 100_000_000n);
  for (const malo of ['', '9.99', '10000.01', '1.234', '-20', '1e3', '20,5']) assert.throws(() => aCentavos(malo), malo);
});

test('solo acepta claves y cobros de prueba de Stripe', () => {
  for (const mala of [undefined, '', 'sk_live_abc', 'rk_live_abc', 'pk_test_abc']) assert.throws(() => crearStripe({ clave: mala }));
  assert.throws(() => crearStripe({ clave }).leerSesion('cs_live_abc'));
  assert.throws(() => crearStripe({ clave }).leerSesion('../charges'));
});

test('crea el cobro en pesos con el creador en los metadatos', async () => {
  let peticion;
  const stripe = crearStripe({ clave, pedir: async (url, op) => ((peticion = { url, ...op }), responder({ id: 'cs_test_1' })) });
  await stripe.crearSesion({ centavos: 10_000, creador: '0xabc', articulo: 'Lancha', urlExito: 'https://example.com' });
  const cuerpo = new URLSearchParams(peticion.body);
  assert.equal(peticion.url, 'https://api.stripe.com/v1/checkout/sessions');
  assert.equal(cuerpo.get('line_items[0][price_data][currency]'), 'mxn');
  assert.equal(cuerpo.get('line_items[0][price_data][unit_amount]'), '10000');
  assert.equal(cuerpo.get('metadata[creador]'), '0xabc');
  // Stripe rechaza payment_method_types al crear cobros desde la versión 2026-09-30.endive.
  assert.equal(cuerpo.get('allowed_payment_method_types[0]'), 'card');
  assert.ok(![...cuerpo.keys()].some((k) => k.startsWith('payment_method_types')));
});

test('espera hasta que el cobro esté pagado y tolera fallos pasajeros', async () => {
  const pasos = [responder({ error: {} }, 500), responder({ status: 'open', payment_status: 'unpaid' }), responder({ payment_status: 'paid' })];
  const stripe = crearStripe({ clave, pedir: async () => pasos.shift() });
  assert.equal((await esperarPago({ stripe, sesionId: 'cs_test_1', pausaMs: 1 })).payment_status, 'paid');
});

test('no reparte si el cobro caduca, si Stripe lo rechaza o si nadie paga', async () => {
  const con = (r) => crearStripe({ clave, pedir: async () => r });
  const opciones = { sesionId: 'cs_test_1', pausaMs: 1 };
  await assert.rejects(esperarPago({ stripe: con(responder({ status: 'expired', payment_status: 'unpaid' })), ...opciones }), /caducó/);
  await assert.rejects(esperarPago({ stripe: con(responder({ error: { message: 'No such' } }, 404)), ...opciones }), /No such/);
  await assert.rejects(esperarPago({ stripe: con(responder({ status: 'open', payment_status: 'unpaid' })), limiteMs: 5, ...opciones }), /a tiempo/);
});

test('el mismo cobro produce siempre la misma orden', () => {
  assert.match(orderIdDeSesion('cs_test_1'), /^0x[0-9a-f]{32}$/);
  assert.equal(orderIdDeSesion('cs_test_1'), orderIdDeSesion('cs_test_1'));
  assert.notEqual(orderIdDeSesion('cs_test_1'), orderIdDeSesion('cs_test_2'));
});

test('no reparte cobros sin pagar, reales o en otra moneda, ni repite uno repartido', async () => {
  const pagado = { id: 'cs_test_1', livemode: false, payment_status: 'paid', currency: 'mxn' };
  const publico = { readContract: async () => 1 };
  for (const cambio of [{ payment_status: 'unpaid' }, { livemode: true }, { currency: 'usd' }]) {
    await assert.rejects(repartirCobro({ sesion: { ...pagado, ...cambio }, publico, wallet: {} }), /no es un pago de prueba/);
  }
  assert.equal((await repartirCobro({ sesion: pagado, publico, wallet: {} })).yaRepartido, true);
});
