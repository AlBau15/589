// Lista los pares de conversión que Juno ofrece a tu cuenta (p. ej. MXNB → USDC) y avisa si aparece
// un activo concreto, por defecto RLUSD.
//
// Uso (desde la raíz, con JUNO_BASE_URL, JUNO_API_KEY y JUNO_API_SECRET en .env):
//   node --env-file=.env scripts/pares-juno.mjs [ACTIVO]
//
// Solo lee: no pide cotizaciones ni convierte nada.
import { obtenerParesConversion } from '../src/juno.js';

const primero = (o, nombres) => nombres.map((n) => o?.[n]).find((v) => v !== undefined && v !== null);

/** Convierte la respuesta de Juno en filas { origen, destino, decimales, minimo, maximo }. */
export function normalizarPares(respuesta) {
  const lista = Array.isArray(respuesta)
    ? respuesta
    : primero(respuesta, ['assets', 'conversion_assets', 'pairs', 'data']) ?? [];
  const filas = [];
  for (const entrada of lista) {
    const origen = primero(entrada, ['source_asset', 'asset', 'source', 'from']);
    const destinos = primero(entrada, ['target_assets', 'convertible_assets', 'targets', 'to']) ?? [];
    for (const d of destinos) {
      const destino = typeof d === 'string' ? d : primero(d, ['asset', 'target_asset', 'target', 'to']);
      filas.push({
        origen: String(origen ?? '?').toUpperCase(),
        destino: String(destino ?? '?').toUpperCase(),
        decimales: typeof d === 'object' ? primero(d, ['decimals', 'precision']) ?? '' : '',
        minimo: typeof d === 'object' ? primero(d, ['min_source_amount', 'minimum', 'min']) ?? '' : '',
        maximo: typeof d === 'object' ? primero(d, ['max_source_amount', 'maximum', 'max']) ?? '' : '',
      });
    }
  }
  return filas;
}

/** Pares en los que participa `activo`, como origen o como destino. */
export const paresCon = (filas, activo) =>
  filas.filter((f) => f.origen === activo.toUpperCase() || f.destino === activo.toUpperCase());

if (import.meta.url === `file://${process.argv[1]}`) {
  const activo = (process.argv[2] ?? 'RLUSD').toUpperCase();
  for (const v of ['JUNO_BASE_URL', 'JUNO_API_KEY', 'JUNO_API_SECRET']) {
    if (!process.env[v]) {
      console.error(`Falta ${v}. Uso: node --env-file=.env scripts/pares-juno.mjs [ACTIVO]`);
      process.exit(1);
    }
  }
  try {
    const respuesta = await obtenerParesConversion();
    const filas = normalizarPares(respuesta);
    console.log(`Juno (${process.env.JUNO_BASE_URL}) · ${filas.length} pares de conversión\n`);
    if (filas.length) console.table(filas);
    else console.log('No se reconoció el formato de la respuesta. Respuesta completa:\n', JSON.stringify(respuesta, null, 2));
    const con = paresCon(filas, activo);
    console.log(
      con.length
        ? `\n✅ ${activo} aparece en ${con.length} par(es): ${con.map((f) => `${f.origen} → ${f.destino}`).join(', ')}`
        : `\n❌ ${activo} no aparece entre los pares disponibles para esta cuenta.`,
    );
  } catch (error) {
    console.error(`Juno respondió con un error${error.status ? ` (HTTP ${error.status})` : ''}:`, error.cuerpo ?? error.message);
    process.exit(1);
  }
}
