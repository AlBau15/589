# Pruebas en Arbitrum Sepolia

Registro de las pruebas hechas con los contratos desplegados en la testnet. No sustituyen una auditoría.

## 30 de diciembre de 2026: compras con el pago apartado

Tres compras de 100 MXNB con [`CompraSeguraMXNB`](compra-segura.md), hechas con el workflow *Demo de compra segura*. Las dos de artículos usados terminaron como se esperaba; la tercera sigue en plazo de revisión.

| Dato | Valor |
|------|-------|
| Contrato | [`0x2586E8AACf6eFAEA23cDf1667E13A4D1bdBf1A76`](https://arbitrum-sepolia.blockscout.com/address/0x2586E8AACf6eFAEA23cDf1667E13A4D1bdBf1A76) ([creación](https://arbitrum-sepolia.blockscout.com/tx/0x4755596c3fb91bddf5ad95c30d4e6b0bbf37e37c1be45cc59db6cfe46ef6bed9)) |
| Comprador y operador | `0x70C55cB14C4a65c644e1629eF352C65cdf74bA66` (wallet de la plataforma) |
| Vendedor | `0xc92C88D24B2ad8CAc1f0DeFf7bf56BEA9A73ba93` |
| Owner, tesorería y árbitro | `0x6F1A626e3DC0498E290Df112dd74eb6f7018cEE2` |

| Historia | Pasos | Resultado |
|----------|-------|-----------|
| [Usado: le gustó](https://github.com/AlBau15/589/actions/runs/52734291338) | [Apartar](https://arbitrum-sepolia.blockscout.com/tx/0xe525b7d0d708b8acf3bbe5bcf0199eea15c8bfc8a385b9dc46fea0805b3bd514) → [confirmar](https://arbitrum-sepolia.blockscout.com/tx/0xf646427712ff0c280a0dc2d00abb886b82266ca792f302f99a4806dae9df211d) | El vendedor recibió 95 MXNB al confirmar; 5 de comisión quedaron en el contrato |
| [Usado: no le gustó](https://github.com/AlBau15/589/actions/runs/52734833684) | [Apartar](https://arbitrum-sepolia.blockscout.com/tx/0xe5a3b979b53c5a2a0bf89d44bbbf16f38220ccf7d38d7e931667ab2bcfde9bee) → [reembolso por plazo](https://arbitrum-sepolia.blockscout.com/tx/0xa3b3c0d38d252ffef86a58b8caf31b4aeff02628fb5503909e1b5d3bf490ab16) | El comprador recuperó los 100 MXNB, sin comisión, al vencer los 3 minutos |
| [Nuevo con plazo de revisión](https://github.com/AlBau15/589/actions/runs/52735499839) | [Apartar](https://arbitrum-sepolia.blockscout.com/tx/0x3b9c3b379da8f592a88c4137afad11e227f14f65903221c039075eebe5fd9cfc) → [envío](https://arbitrum-sepolia.blockscout.com/tx/0x7dbd5b7c181136eb8f21f6af74a83b492ebadd2a68990f72950dc22c044b60be) → [entrega](https://arbitrum-sepolia.blockscout.com/tx/0x993075992136d7b75d116d763f7e8165607d82b58e94ab361d46cd467dfcea7d) | **Pendiente.** El vendedor puede cobrar desde el 2 de enero de 2027 a las 4:57 (hora del centro de México). Compra `0x2cb66a4007b107a3effc9bc7995a2614` |

Al terminar, el contrato tenía 105 MXNB: los 100 de la compra en revisión y 5 de comisión.

**Límites:** la misma wallet hizo de comprador y de operador. No se probaron disputas, devoluciones del vendedor ni el retiro de comisiones. El código no se pudo publicar en Blockscout porque el sitio pidió una verificación contra robots.

## 29 de diciembre de 2026: pago con tarjeta de prueba de 100 MXN

Un cobro pagado en Stripe con una tarjeta de prueba terminó repartido por el contrato, sin que el cliente usara una wallet. Se hizo con la [demo de pago con tarjeta](demo-tarjeta.md).

| Dato | Valor |
|------|-------|
| Ejecución | [Demo de pago con tarjeta #2](https://github.com/AlBau15/589/actions/runs/52600580519) |
| Transacción de pago | [`0x29171fc4…49b0064f`](https://arbitrum-sepolia.blockscout.com/tx/0x29171fc4091dbe30cd764630cf6758e52fa2baa032990aef80d8a59749b0064f?tab=logs) |
| Permiso (`approve`) | [`0x7a6f7253…8c1e1f8c`](https://arbitrum-sepolia.blockscout.com/tx/0x7a6f7253f32146c9ef008e8f4bf8ac9688b783ebaa2f8fda31bd7afc8c1e1f8c) |
| Bloque | 342263701 |
| Comprador y operador | `0x70C55cB14C4a65c644e1629eF352C65cdf74bA66` (wallet de la plataforma) |
| Creador | `0xc92C88D24B2ad8CAc1f0DeFf7bf56BEA9A73ba93` |
| Tesorería | `0x6F1A626e3DC0498E290Df112dd74eb6f7018cEE2` |
| `orderId` | `0xcac5dc2fc7df83bfcaf89e6ac862efd7` |
| Gas del pago | 0.00000219 ETH de testnet |

| Comprobación | Esperado | Obtenido |
|--------------|----------|----------|
| Cobro en Stripe (modo de prueba) | $100.00 MXN | Pagado |
| Pago al creador | 95 MXNB | 95 MXNB (su saldo pasó de 95 a 190) |
| Comisión a la tesorería | 5 MXNB | 5 MXNB |
| Evento del contrato | `CompraConfirmada` | Emitido |

A diferencia de la prueba del 28 de diciembre, la tesorería y el comprador eran wallets distintas, así que la comisión llegó a otra cuenta.

**Primer intento fallido:** la [ejecución #1](https://github.com/AlBau15/589/actions/runs/52599552099) se detuvo antes de crear el cobro porque Stripe retiró el parámetro `payment_method_types`. Se corrigió en el [PR #17](https://github.com/AlBau15/589/pull/17).

**Límites:** Stripe no entregó dinero; los MXNB salieron del fondo de prueba de la plataforma. No se probaron devoluciones, contracargos, tarjetas rechazadas ni repetir el reparto de un cobro ya repartido.

## 28 de diciembre de 2026: compra completa de 100 MXNB

El contrato aceptó una orden firmada por el operador, repartió el pago en una sola transacción y la dejó marcada como pagada.

| Dato | Valor |
|------|-------|
| Transacción de pago | [`0x79b0fbca…30c4b3c5`](https://arbitrum-sepolia.blockscout.com/tx/0x79b0fbca8771c78b25b8f33bdd0156b59c69f5d67f2dff56cd58b46230c4b3c5?tab=logs) |
| Bloque | 341964684 |
| Contrato | `0xFFcBE0476f7F1601D06Cc452455E4F148a12Cf46` |
| Token MXNB (testnet) | `0x82B9e52b26A2954E113F94Ff26647754d5a4247D` |
| Operador (firmante) | `0x70C55cB14C4a65c644e1629eF352C65cdf74bA66` |
| Comprador | `0x6F1A626e3DC0498E290Df112dd74eb6f7018cEE2` |
| Creador | `0xc92C88D24B2ad8CAc1f0DeFf7bf56BEA9A73ba93` |
| Tesorería | `0x6F1A626e3DC0498E290Df112dd74eb6f7018cEE2` (la misma wallet que el comprador) |
| `orderId` | `0xc8b57459e6d6d9114252b58b17a20c3a` |
| Comisión | 500 bps (5 %) |
| Gas del pago | 0.00000295 ETH de testnet |

### Pasos

1. **MXNB de prueba:** el faucet de Juno envió 10,000 MXNB al comprador ([transacción](https://arbitrum-sepolia.blockscout.com/tx/0xfb41217629535d41c7db238b135648404b660e781e3699486260c233f094a220)).
2. **Firma:** el workflow *Firmar orden de prueba* firmó la orden y comprobó que la clave es la del operador del contrato ([ejecución](https://github.com/AlBau15/589/actions/runs/52373875996)).
3. **Permiso:** el comprador autorizó 100 MXNB con `approve` desde Remix ([transacción](https://arbitrum-sepolia.blockscout.com/tx/0x23ea8623071ae62cccea3f68ee305ee24754f60765f31b80e136c968deb1f5e7)).
4. **Pago:** el comprador llamó a `pagarOrden` desde Remix.
5. **Segundo intento:** se volvió a llamar a `pagarOrden` con los mismos datos, antes de que la orden caducara.

### Resultados

| Comprobación | Esperado | Obtenido |
|--------------|----------|----------|
| Pago al creador | 95 MXNB | 95 MXNB |
| Comisión a la tesorería | 5 MXNB | 5 MXNB |
| Evento del contrato | `CompraConfirmada` | Emitido, con 100, 95 y 5 MXNB |
| `estados(orderId)` tras el pago | `1` (pagada) | `1` |
| Segundo pago de la misma orden | Rechazado | Falló la estimación de gas; no se envió |

### Límites de esta prueba

- **La tesorería era la wallet del comprador**, así que la comisión volvió a la misma cuenta. La prueba del 29 de diciembre ya usó wallets distintas.
- **El motivo del segundo rechazo no quedó a la vista.** Remix mostró `missing revert data` en lugar de `OrdenNoPagable`. El permiso de MXNB también estaba agotado, pero el contrato comprueba el estado de la orden antes de mover tokens, y ese estado ya era `1`. El error exacto lo cubre el test `test_PagarOrden_NoSePuedePagarDosVeces`.
- **No participó el backend** más allá de la firma: no se probaron la smart wallet, el paymaster ni el registro automático de la compra.

### Notas para repetirla en Remix

- En la versión 2.6.21, *At Address* se llama **Add Contract** y está en **Deploy → Deployed Contracts**. Usa el ABI de la pestaña que esté abierta.
- **Value** debe ser `0`: ese campo envía ETH, no MXNB.
- El `hash` de la consola de Remix no coincidió con el de la transacción en el explorador. Para identificarla, usa el número de bloque.
- El faucet de Juno mostró `Transaction failed: null` aunque los MXNB sí llegaron. Revisa el saldo antes de volver a pedirlos.

---

[← Volver al índice](README.md)
