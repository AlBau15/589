# 589

[![CI](https://github.com/AlBau15/589/actions/workflows/ci.yml/badge.svg)](https://github.com/AlBau15/589/actions/workflows/ci.yml)
[![Licencia: MIT](https://img.shields.io/badge/licencia-MIT-blue.svg)](LICENSE)

Orquestador de pagos en **MXNB** (peso mexicano digital) sobre **Arbitrum**. Un comprador paga a un creador y el contrato reparte el pago en la misma transacción: el creador recibe su parte y la plataforma su comisión, sin que nadie custodie el dinero en medio. Los fondos entran y salen del sistema con **Juno** (SPEI ↔ MXNB) y **Bridge** (USDC → USD por ACH).

> [!WARNING]
> **Proyecto en fase de pruebas.** Desplegado solo en Arbitrum Sepolia (testnet). El contrato **no ha sido auditado**: no lo uses con fondos reales.

> [!NOTE]
> Proyecto independiente. No está afiliado a Bitso, Juno, Stripe, Privy ni Bridge, ni cuenta con su respaldo.

## Estado

| Parte | Estado |
|---|---|
| Contrato en testnet | Funciona: dos compras de 100 MXNB repartidas 95/5 |
| Pago con tarjeta de prueba (Stripe) | Funciona en testnet |
| Revisión de seguridad interna | Hecha; quedan puntos pendientes |
| Backend con Privy, Juno y Bridge | Programado y con tests; falta probarlo con los servicios reales |
| Pago apartado hasta la entrega ([`CompraSeguraMXNB`](docs/compra-segura.md)) | Desplegado en testnet, con una demo de tres historias; falta conectarlo al backend |
| Contracargos de tarjeta | Sin resolver |
| Auditoría externa | Pendiente |

Las transacciones están en [Pruebas en Arbitrum Sepolia](docs/pruebas-sepolia.md).

## Cómo funciona

```text
 Banco MX ──SPEI──▶ Juno ──MXNB──▶ Wallet del comprador
                                          │  approve + pagarOrden (una sola transacción)
                                          ▼
                                  PagoAtomicoMXNB ──▶ 95 % creador
                                                  └─▶  5 % tesorería
 Retiros:  creador ── MXNB ──▶ Juno ──SPEI──▶ banco en México
           tesorería ── MXNB ──▶ USDC ──▶ Bridge ──ACH──▶ banco en EE. UU.
```

1. **El backend firma la orden** fuera de la cadena ([EIP-712](https://eips.ethereum.org/EIPS/eip-712)): comprador, creador, monto, comisión y caducidad. No envía transacciones ni gasta gas.
2. **El comprador paga** con su smart wallet ([Privy](https://www.privy.io/), con paymaster) en una sola operación.
3. **El contrato verifica la firma** y reparte el pago. Rechaza firmas falsas, órdenes alteradas o caducadas, y pagos repetidos.

## Demo: pago con tarjeta

El cliente paga con tarjeta en una página de Stripe y no necesita wallet ni criptomonedas. El contrato reparte el mismo monto en MXNB.

```text
 Tarjeta de prueba ──▶ Stripe ──confirma──▶ Wallet de la plataforma
                                                   │  approve, después pagarOrden
                                                   ▼
                                           PagoAtomicoMXNB ──▶ 95 % vendedor
                                                           └─▶  5 % tesorería
```

Stripe confirma el cobro, pero no financia el reparto: los MXNB salen de un fondo de la plataforma. Pasos y límites en [Demo de pago con tarjeta](docs/demo-tarjeta.md).

## Despliegue de prueba (Arbitrum Sepolia)

| | |
|---|---|
| Contrato `PagoAtomicoMXNB` | [`0xFFcBE0476f7F1601D06Cc452455E4F148a12Cf46`](https://sepolia.arbiscan.io/address/0xFFcBE0476f7F1601D06Cc452455E4F148a12Cf46) |
| Token MXNB (Juno) | [`0x82B9e52b26A2954E113F94Ff26647754d5a4247D`](https://sepolia.arbiscan.io/address/0x82B9e52b26A2954E113F94Ff26647754d5a4247D) |
| Comisión de la plataforma | 5 % (máximo permitido por el contrato: 30 %) |

Para hacer una compra de prueba sin tarjeta, consulta [Probar una compra en testnet](docs/contrato.md#probar-una-compra-en-testnet-sin-backend).

## Tecnología

- **Contrato:** Solidity 0.8.24, OpenZeppelin v5, Foundry. 72 tests entre los dos contratos, incluidos fuzzing, invariantes, simulaciones de ataque y un vector de firma compartido con el backend.
- **Backend:** Node.js 22 + Express, viem, PostgreSQL. Tests con `node --test`.
- **Integraciones:** Privy (autenticación y smart wallets), Juno / Bitso (SPEI, MXNB, USDC), Bridge (USD por ACH). Stripe, en modo de prueba, solo para la demo con tarjeta.
- **Prototipo en Solana:** el mismo pago atómico como programa de Rust con Anchor, con tests en LiteSVM y una demo en devnet. Ver [`solana/`](solana/README.md).
- **CI:** GitHub Actions compila y prueba el contrato, el backend y el prototipo de Solana en cada pull request. Hay workflows manuales para desplegar en Sepolia, firmar órdenes de prueba y correr la demo con tarjeta.

## Empezar

```bash
git clone --recurse-submodules https://github.com/AlBau15/589.git
cd 589
npm install
npm test          # tests del backend
forge test        # tests del contrato (requiere Foundry)
```

Guía completa en [docs/guia-de-inicio.md](docs/guia-de-inicio.md).

## Documentación

- [Guía de inicio](docs/guia-de-inicio.md): instalación, variables de entorno y problemas frecuentes.
- [Arquitectura](docs/arquitectura.md): flujo del dinero, módulos, API, estados y decisiones de diseño.
- [Contrato](docs/contrato.md): roles, garantías, tests, despliegue y compra de prueba.
- [Compra segura](docs/compra-segura.md): contrato que aparta el pago hasta la entrega.
- [Demo de pago con tarjeta](docs/demo-tarjeta.md): cómo ejecutarla y qué no cubre.
- [Pruebas en Arbitrum Sepolia](docs/pruebas-sepolia.md): registro de las compras hechas en la testnet.
- [Revisión de seguridad](docs/revision-seguridad.md): hallazgos y pendientes de la revisión interna.

## Seguridad

El contrato no ha sido auditado. La [revisión interna](docs/revision-seguridad.md), hecha con ayuda de IA, no sustituye una auditoría externa.

Si encuentras una vulnerabilidad, **no la publiques en un issue**: repórtala en privado desde la pestaña *Security → Report a vulnerability* del repositorio.

## Licencia

[MIT](LICENSE)
