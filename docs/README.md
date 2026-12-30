# Documentación de 589

Bienvenido a la documentación del proyecto **589**.

## Índice

| Documento | Descripción |
|-----------|-------------|
| [Guía de inicio](guia-de-inicio.md) | Requisitos, instalación y primeros pasos. |
| [Arquitectura](arquitectura.md) | Visión general de la estructura y los componentes del proyecto. |
| [Prototipo en Solana](../solana/README.md) | El pago atómico como programa de Solana (Anchor): diferencias con Arbitrum, tests y demo en devnet. |
| [Contrato](contrato.md) | Roles, ciclo de una orden, garantías, tests y despliegue de `PagoAtomicoMXNB`. |
| [Compra segura](compra-segura.md) | `CompraSeguraMXNB`: aparta el pago hasta la entrega, con plazos, reembolsos y disputas. |
| [Revisión de seguridad](revision-seguridad.md) | Revisión interna del contrato: hallazgos, pruebas de ataque y pendientes. No es una auditoría externa. |
| [Demo de pago con tarjeta](demo-tarjeta.md) | Cobro con tarjeta de prueba (Stripe) que el contrato reparte en la testnet. |
| [Pruebas en Arbitrum Sepolia](pruebas-sepolia.md) | Registro de las compras de prueba hechas con el contrato desplegado. |

## Cómo contribuir a la documentación

- Escribe cada documento en Markdown dentro de esta carpeta `docs/`.
- Añade cada documento nuevo a la tabla del índice de arriba.
- Usa títulos claros y enlaces relativos entre documentos.
