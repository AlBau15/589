# 589

[![CI](https://github.com/AlBau15/589/actions/workflows/ci.yml/badge.svg)](https://github.com/AlBau15/589/actions/workflows/ci.yml)
[![Licencia: MIT](https://img.shields.io/badge/licencia-MIT-blue.svg)](LICENSE)

Orquestador de pagos en **MXNB** (peso mexicano digital) sobre **Arbitrum**. Un comprador paga a un creador y el contrato reparte el pago en la misma transacción: el creador recibe su parte y la plataforma su comisión, sin que nadie custodie el dinero en medio. Los fondos entran y salen del sistema con **Juno** (SPEI ↔ MXNB) y **Bridge** (USDC → USD por ACH).

> [!WARNING]
> **Proyecto en fase de pruebas.** Desplegado solo en Arbitrum Sepolia (testnet). El contrato **no ha sido auditado**: no lo uses con fondos reales.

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

## Despliegue de prueba (Arbitrum Sepolia)

| | |
|---|---|
| Contrato `PagoAtomicoMXNB` | [`0xFFcBE0476f7F1601D06Cc452455E4F148a12Cf46`](https://sepolia.arbiscan.io/address/0xFFcBE0476f7F1601D06Cc452455E4F148a12Cf46) |
| Token MXNB (Juno) | [`0x82B9e52b26A2954E113F94Ff26647754d5a4247D`](https://sepolia.arbiscan.io/address/0x82B9e52b26A2954E113F94Ff26647754d5a4247D) |
| Comisión de la plataforma | 5 % (máximo permitido por el contrato: 30 %) |

Para hacer una compra de prueba, consulta [Probar una compra en testnet](docs/contrato.md#probar-una-compra-en-testnet-sin-backend).

## Tecnología

- **Contrato:** Solidity 0.8.24, OpenZeppelin v5, Foundry. 35 tests, incluidos de fuzzing y un vector de firma compartido con el backend.
- **Backend:** Node.js 22 + Express, viem, PostgreSQL. Tests con `node --test`.
- **Integraciones:** Privy (autenticación y smart wallets), Juno / Bitso (SPEI, MXNB, USDC), Bridge (USD por ACH).
- **Prototipo en Solana:** el mismo pago atómico como programa de Rust con Anchor, con tests en LiteSVM y una demo en devnet. Ver [`solana/`](solana/README.md).
- **CI:** GitHub Actions compila y prueba el contrato, el backend y el prototipo de Solana en cada pull request. Hay workflows manuales para desplegar en Sepolia y firmar órdenes de prueba.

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

## Seguridad

El contrato no ha sido auditado. Si encuentras una vulnerabilidad, **no la publiques en un issue**: repórtala en privado desde la pestaña *Security → Report a vulnerability* del repositorio.

## Licencia

[MIT](LICENSE)
