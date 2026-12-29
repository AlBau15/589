// Confirmación de pagos: decide cuándo una orden de la base de datos se da por pagada, cancelada o a revisar.
// El contrato es la fuente de verdad; la base de datos solo se actualiza con lo que ocurrió en la cadena.
import * as chain from './chain.js';
import * as db from './db.js';

const igual = (a, b) => a.toLowerCase() === b.toLowerCase();

// Recibe los datos de CompraConfirmada. La firma del operador ya fija el monto y las wallets, pero se comparan
// con la orden guardada: con la clave del operador robada se podría firmar el mismo orderId por un monto mínimo.
export async function alPagarOrden({ orderId, txHash, monto, comprador, creador }) {
  const orden = await db.obtenerOrden(orderId);
  if (!orden) {
    console.log(`Compra ajena a este backend: ${orderId} (${txHash})`);
    return;
  }
  if (monto === orden.monto && igual(comprador, orden.comprador) && igual(creador, orden.creador)) {
    if (await db.marcarOrdenPagada(orderId, txHash)) console.log(`Orden pagada: ${orderId} (${txHash})`);
  } else if (await db.marcarOrdenEnRevision(orderId, txHash)) {
    console.error(
      `REVISIÓN MANUAL: el pago de ${orderId} (${txHash}) no coincide con la orden. ` +
        `Pagado ${monto} de ${comprador} a ${creador}; esperado ${orden.monto} de ${orden.comprador} a ${orden.creador}`
    );
  }
}

async function reconciliarOrden({ orderId, expiraEn, bloqueCreacion }) {
  const { pagada, cancelada, hora } = await chain.estadoOrden(orderId);
  if (pagada) {
    // El estado solo dice que se pagó: el monto y las wallets están en el evento.
    const compra = await chain.buscarCompra(orderId, bloqueCreacion);
    if (!compra) throw new Error('consta como pagada, pero aún no aparece su evento CompraConfirmada');
    await alPagarOrden(compra);
  } else if (cancelada || hora >= BigInt(Math.floor(expiraEn.getTime() / 1000))) {
    // `hora` es la del mismo bloque en que se leyó el estado, así que un nodo atrasado no cancela una orden pagada.
    await db.marcarOrdenCancelada(orderId);
  }
}

export async function reconciliarOrdenes() {
  for (const orden of await db.ordenesPendientesAntiguas(60)) {
    try {
      await reconciliarOrden(orden);
    } catch (error) {
      // Una orden con problemas no detiene a las demás; se reintenta en el siguiente ciclo.
      console.error(`reconciliar orden ${orden.orderId}:`, error.message);
    }
  }
}
