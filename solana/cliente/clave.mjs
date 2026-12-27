// Convierte la clave de una wallet de Solana al formato JSON que usan la CLI y la demo.
// Acepta el arreglo JSON de `solana-keygen` ([12,34,...]) o la clave base58 que exporta Phantom.
// Lee la clave de la variable CLAVE y escribe el JSON en stdout. Nunca la imprime en los logs.
const ALFABETO = '123456789ABCDEFGHJKLMNPQRSTUVWXYZabcdefghijkmnopqrstuvwxyz';

export function base58(texto) {
  let n = 0n;
  for (const c of texto) {
    const v = ALFABETO.indexOf(c);
    if (v < 0) throw new Error('La clave tiene caracteres que no son base58');
    n = n * 58n + BigInt(v);
  }
  const bytes = [];
  while (n > 0n) {
    bytes.unshift(Number(n % 256n));
    n /= 256n;
  }
  for (const c of texto) {
    if (c !== '1') break;
    bytes.unshift(0);
  }
  return Uint8Array.from(bytes);
}

export function leerClave(valor) {
  const limpio = String(valor ?? '').trim().replace(/^["']|["']$/g, '');
  if (!limpio) throw new Error('La clave está vacía');
  const bytes = limpio.startsWith('[') ? Uint8Array.from(JSON.parse(limpio)) : base58(limpio);
  if (bytes.length !== 64) {
    throw new Error(`La clave debe tener 64 bytes (tiene ${bytes.length}). ¿Pegaste la dirección pública en vez de la clave privada?`);
  }
  return bytes;
}

if (import.meta.url === `file://${process.argv[1]}`) {
  try {
    process.stdout.write(JSON.stringify(Array.from(leerClave(process.env.CLAVE))));
  } catch (error) {
    console.error(`::error::${error.message}`);
    process.exit(1);
  }
}
