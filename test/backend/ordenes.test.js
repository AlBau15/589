import assert from 'node:assert/strict';
import { beforeEach, mock, test } from 'node:test';

const ID = 'ab'.repeat(16);
const COMPRADOR = '0x6F1A626e3DC0498E290Df112dd74eb6f7018cEE2';
const CREADOR = '0xc92C88D24B2ad8CAc1f0DeFf7bf56BEA9A73ba93';
const compra = { orderId: ID, txHash: '0xpago', monto: 100_000_000n, comprador: COMPRADOR, creador: CREADOR };
const EXPIRA = 1_800_000_000;

let orden, estado, compras, enCadena, pendientes;
const cerrar = (nuevo) => async (id, tx) => {
  if (!['creada', 'cancelada'].includes(orden.estado)) return false;
  Object.assign(orden, { estado: nuevo, tx });
  return true;
};
mock.module('../../src/db.js', {
  namedExports: {
    obtenerOrden: async (id) => (id === ID ? orden : undefined),
    marcarOrdenPagada: cerrar('pagada'),
    marcarOrdenEnRevision: cerrar('revision_manual'),
    marcarOrdenCancelada: async () => void (orden.estado = 'cancelada'),
    ordenesPendientesAntiguas: async () => pendientes,
  },
});
mock.module('../../src/chain.js', {
  namedExports: {
    estadoOrden: async (id) => {
      if (id !== ID) throw new Error('nodo caído');
      return enCadena;
    },
    buscarCompra: async () => compras[0] ?? null,
  },
});
const { alPagarOrden, reconciliarOrdenes } = await import('../../src/ordenes.js');
mock.method(console, 'error', () => {});
mock.method(console, 'log', () => {});

beforeEach(() => {
  orden = { estado: 'creada', monto: 100_000_000n, comprador: COMPRADOR, creador: CREADOR };
  enCadena = { pagada: false, cancelada: false, hora: BigInt(EXPIRA - 1) };
  compras = [];
  pendientes = [{ orderId: ID, expiraEn: new Date(EXPIRA * 1000), bloqueCreacion: 1n }];
});

test('marca como pagada una compra que coincide, sin importar mayúsculas en las direcciones', async () => {
  await alPagarOrden({ ...compra, comprador: COMPRADOR.toLowerCase() });
  assert.deepEqual([orden.estado, orden.tx], ['pagada', '0xpago']);
});

test('manda a revisión un pago con otro monto, comprador o creador', async () => {
  for (const cambio of [{ monto: 1n }, { monto: 100_000_001n }, { comprador: CREADOR }, { creador: COMPRADOR }]) {
    orden.estado = 'creada';
    await alPagarOrden({ ...compra, ...cambio });
    assert.equal(orden.estado, 'revision_manual');
  }
});

test('una orden cancelada por error pasa a pagada si el contrato la cobró', async () => {
  orden.estado = 'cancelada';
  await alPagarOrden(compra);
  assert.equal(orden.estado, 'pagada');
});

test('un aviso repetido no cambia una orden ya cerrada, e ignora órdenes ajenas', async () => {
  await alPagarOrden(compra);
  await alPagarOrden({ ...compra, monto: 1n, txHash: '0xotro' });
  assert.deepEqual([orden.estado, orden.tx], ['pagada', '0xpago']);
  await alPagarOrden({ ...compra, orderId: 'cd'.repeat(16) });
});

test('la reconciliación también compara el monto pagado', async () => {
  enCadena.pagada = true;
  compras = [{ ...compra, monto: 1n }];
  await reconciliarOrdenes();
  assert.equal(orden.estado, 'revision_manual');
});

test('si aún no aparece el evento del pago, la orden queda pendiente para reintentar', async () => {
  enCadena.pagada = true;
  await reconciliarOrdenes();
  assert.equal(orden.estado, 'creada');
  compras = [compra];
  await reconciliarOrdenes();
  assert.equal(orden.estado, 'pagada');
});

test('caduca según la hora de la cadena, no la del servidor', async () => {
  await reconciliarOrdenes(); // nodo atrasado: para él la orden sigue vigente
  assert.equal(orden.estado, 'creada');
  enCadena.hora = BigInt(EXPIRA);
  await reconciliarOrdenes();
  assert.equal(orden.estado, 'cancelada');
});

test('una orden con error no detiene a las demás', async () => {
  pendientes.unshift({ orderId: 'cd'.repeat(16), expiraEn: new Date(0), bloqueCreacion: 1n });
  enCadena.cancelada = true;
  await reconciliarOrdenes();
  assert.equal(orden.estado, 'cancelada');
});
