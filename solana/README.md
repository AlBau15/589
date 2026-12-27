# Prototipo en Solana

Versión para Solana del contrato de pago atómico (`contracts/PagoAtomicoMXNB.sol`): el comprador paga una orden firmada por el operador y el programa reparte el pago en la misma transacción, con el **95 %** para el creador y el **5 %** para la tesorería, sin custodiar fondos.

> [!WARNING]
> **Prototipo para devnet.** No está auditado y no se ha comprobado que MXNB exista en Solana. La demo usa un token de prueba con 6 decimales en su lugar. No lo uses con fondos reales.

## Qué cambia respecto a Arbitrum

| | Arbitrum (`contracts/`) | Solana (este prototipo) |
|---|---|---|
| Lenguaje | Solidity + OpenZeppelin | Rust + [Anchor](https://www.anchor-lang.com/) 1.2.2 |
| Firma del operador | EIP-712, verificada con `ecrecover` | Ed25519, verificada por el programa nativo de Solana. El programa comprueba que la instrucción anterior verificó exactamente esta orden con la clave del operador. |
| Atar la firma al despliegue | `chainId` + dirección del contrato | `program_id` + `dominio` aleatorio guardado en la configuración |
| Pagar solo una vez | `estados[orderId]` | Una cuenta `RegistroOrden` por orden (PDA), que solo se puede crear una vez |
| El comprador no paga gas | Smart wallet ERC-4337 + paymaster | Nativo: otra cuenta (`pagador`) paga comisiones y alquiler |
| Token | ERC-20 | SPL Token o Token-2022 (`token_interface`) |
| Proteger la inicialización | Constructor | Solo la autoridad de actualización del programa puede llamar a `inicializar` |

Se mantiene todo lo demás:
- comisión firmada que debe coincidir con la vigente, con un máximo del 30 %;
- caducidad de las órdenes y cancelación por el operador;
- pausa;
- cambio de administrador en dos pasos;
- la rotación del operador invalida sus firmas pendientes.

## Estructura

```text
solana/
├── programs/pago_atomico_mxnb/
│   ├── src/lib.rs        # Programa: instrucciones, cuentas, eventos y errores
│   ├── src/mensaje.rs    # Mensaje que firma el operador y lectura de la instrucción Ed25519
│   └── tests/pago.rs     # Tests de integración con LiteSVM sobre el programa compilado
└── cliente/
    ├── orden.mjs         # Firma de órdenes e instrucciones (@solana/web3.js)
    ├── clave.mjs         # Lee una wallet en JSON (solana-keygen) o base58 (Phantom)
    ├── demo-devnet.mjs   # Demo de compra de punta a punta en devnet
    └── *.test.mjs        # Tests del cliente, incluido el vector compartido con Rust
```

## Compilar y probar

Requiere Rust estable y `cargo-build-sbf`, el compilador oficial de Solana (`cargo install cargo-build-sbf --version 4.6.0 --locked`).

```bash
cd solana
cargo build-sbf --manifest-path programs/pago_atomico_mxnb/Cargo.toml   # genera target/deploy/pago_atomico_mxnb.so
cargo test                                                              # 6 unitarios + 26 de integración
cd cliente && npm ci && npm test                                        # 8 tests del cliente
```

Los tests de integración ejecutan el programa compilado en [LiteSVM](https://github.com/LiteSVM/litesvm), un simulador local con el runtime de Solana y el programa nativo Ed25519. Cubren:

- **El pago:** reparte 95/5 aunque el comprador no tenga SOL, y el reparto cuadra con montos y comisiones distintos.
- **Lo que rechaza:**
  - firmas de otra clave, órdenes alteradas, firmas de otro despliegue y pagos sin firma;
  - órdenes caducadas o cobradas dos veces;
  - desviar el pago a la cuenta de otro, o que pague alguien que no es el comprador;
  - una comisión cambiada desde la firma;
  - pagar con el programa en pausa.
- **La administración:** inicialización solo por la autoridad del programa, cancelación solo por el operador, funciones de admin solo por el admin, cambio de admin en dos pasos.

El test `vector_cliente_js` comprueba que el cliente JavaScript y el programa producen **exactamente los mismos bytes** para el mensaje, la firma y la instrucción.

El CI (job `solana`) compila el programa y ejecuta todos estos tests en cada pull request.

## Probarlo en devnet

El workflow **Actions → Solana devnet (prototipo) → Run workflow** hace en cada ejecución:
1. despliega un programa nuevo en devnet;
2. crea un token de prueba;
3. firma una orden con un operador de prueba;
4. la paga desde un comprador **sin SOL**;
5. comprueba el reparto 95/5 y que un segundo cobro se rechaza.

El resumen del job enlaza cada transacción en el explorador de Solana.

### Configuración (una sola vez)

1. Crea una wallet **solo para devnet**. Por ejemplo, en Phantom: *Configuración → Configuración de desarrollador → Modo testnet*, y una cuenta nueva.
2. Pide SOL de devnet en [faucet.solana.com](https://faucet.solana.com). Hacen falta unos **4 SOL**: el despliegue reserva el alquiler del programa, de unos 2 SOL.
3. En el repositorio, ve a **Settings → Environments → New environment**, crea `solana-devnet` y añade el secret `SOLANA_DEVNET_KEYPAIR` con la clave privada de esa wallet. Acepta la clave base58 que exporta Phantom o el JSON de `solana-keygen`. Opcional: `SOLANA_DEVNET_RPC_URL`.

El workflow comprueba que la RPC sea de devnet y que la wallet tenga saldo antes de desplegar.

## Limitaciones del prototipo

- **MXNB en Solana no está confirmado.** Antes de ir más allá, hay que confirmar con Juno que existe y que permite depositar y retirar en Solana.
- **El backend no está integrado.** `cliente/orden.mjs` tiene lo necesario (firma e instrucciones), pero `src/` sigue apuntando a Arbitrum.
- **Cada ejecución de la demo despliega un programa nuevo**, y el operador se genera en la propia demo. En un despliegue real, el operador es la clave del backend y la autoridad del programa debería ser un multisig ([Squads](https://squads.so/)).
- **Sin auditoría.**
