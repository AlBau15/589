# Compra segura (`CompraSeguraMXNB`)

Aparta el pago de una compra en MXNB y se lo entrega al vendedor cuando el comprador confirma o termina el plazo de revisión. Está pensado para ventas por anuncios en redes sociales, donde comprador y vendedor no se conocen.

> [!WARNING]
> Este contrato **retiene dinero de usuarios** y no tiene auditoría externa. Es solo para la red de pruebas: el script de despliegue rechaza cualquier otra red.

Código: [`contracts/CompraSeguraMXNB.sol`](../contracts/CompraSeguraMXNB.sol) · Tests: [`test/contracts/CompraSeguraMXNB.t.sol`](../test/contracts/CompraSeguraMXNB.t.sol)

## Recorrido de una compra

```text
            registrarEnvio      registrarEntrega     confirma, o pasan 3 días
 APARTADA ─────────────────▶ ENVIADA ───────────▶ ENTREGADA ─────────────────▶ PAGADA
    │                          │                      │
    │ no envió a tiempo        │ reportarProblema     │ reportarProblema
    ▼                          ▼                      ▼
 DEVUELTA ◀───────────────  EN DISPUTA ─────────────────▶ PAGADA
            gana el comprador         gana el vendedor
            o nadie resuelve
```

Además, mientras el dinero siga apartado, el comprador puede confirmar y el vendedor puede devolver el pago en cualquier estado.

## Quién puede hacer qué

| Función | Quién | Efecto |
|---|---|---|
| `apartarPago` | Comprador | Paga una orden firmada por el operador; el dinero queda apartado |
| `registrarEnvio` | Operador | Marca el envío, después de comprobar la guía |
| `registrarEntrega` | Operador | Marca la entrega y abre 3 días de revisión |
| `confirmarRecepcion` | Comprador | Paga al vendedor. No se puede deshacer |
| `reportarProblema` | Comprador | Abre una disputa; el dinero sigue apartado |
| `devolverPago` | Vendedor | Regresa todo al comprador |
| `resolverDisputa` | Árbitro | Decide entre vendedor y comprador |
| `liberarPorPlazo` | Cualquiera | Paga al vendedor si terminó la revisión sin reportes |
| `reembolsarPorPlazo` | Cualquiera | Regresa el dinero si venció el plazo de envío, el total o el de la disputa |
| `retirarComisiones` | Cualquiera | Envía a la tesorería las comisiones ganadas |

El contrato no actúa solo cuando vence un plazo: alguien tiene que llamar a `liberarPorPlazo` o `reembolsarPorPlazo`. Lo normal es que lo haga el backend, pero puede hacerlo cualquiera, incluidos el comprador y el vendedor.

## Plazos

| Plazo | Valor | Dónde se fija |
|---|---|---|
| Envío | 15 días como máximo | En cada orden (`limiteEnvio`). El backend calcula los 3 días hábiles |
| Revisión | 3 días desde que se registra la entrega | Fijo en el contrato |
| Total | 45 días desde el pago | Fijo en el contrato |
| Disputa | Hasta el plazo total, con un mínimo de 15 días desde el reporte | Fijo en el contrato |

Los 3 días son un **plazo de revisión**, no una garantía: sirven para comprobar que llegó lo acordado. La [Ley Federal de Protección al Consumidor](https://mley.mx/LFPC/articulo/77/) fija 90 días como mínimo para lo que se ofrezca con garantía, y este plazo no la sustituye.

El mínimo de 15 días evita que un comprador reporte el último día y recupere el dinero antes de que alguien revise el caso.

## Garantías

- **Dos destinos posibles.** El dinero de una compra solo sale hacia su vendedor, con la comisión descontada, o completo hacia su comprador.
- **Nadie congela las salidas.** La pausa impide compras nuevas, no cobros ni reembolsos.
- **El owner no puede tocarlo.** `rescatarTokens` solo recupera lo que exceda los pagos apartados y las comisiones.
- **Comisión fija por compra.** Se conserva la firmada, con un máximo de 10 %. Si hay reembolso no se cobra.
- **Una falla de la tesorería no detiene al vendedor.** Las comisiones se acumulan y se retiran aparte.
- **Operador y árbitro son distintos.** La clave del backend no puede decidir disputas.

## En qué hay que confiar

- **Envío y entrega.** El contrato no puede ver un paquete. Un operador deshonesto o con la clave robada puede registrar una entrega falsa; el comprador tiene 3 días para reportarlo. También puede no registrar una entrega real, y el vendedor tendría que recurrir al comprador o al árbitro, que solo interviene si hay disputa.
- **Árbitro.** Puede decidir mal, pero solo entre las dos partes de esa compra. Si no responde, gana el comprador.
- **Owner.** Puede cambiar al operador y al árbitro.
- **MXNB.** Su emisor puede bloquear direcciones. Si bloquea a una de las partes, su compra podría quedar detenida; si bloquea al contrato, se detienen todas.

## Lo que todavía no hace

- Solo se puede probar con la demo: no está conectado al backend, a SPEI ni al rastreo de paqueterías.
- No reparte una disputa en partes: gana uno u otro.
- No cubre contracargos de tarjeta: si el pago entró con tarjeta y el banco lo revierte después de pagar al vendedor, la pérdida es de la plataforma.
- No contempla quién paga el envío de regreso.

## Pruebas

29 tests: el recorrido completo, cada plazo un segundo antes y al cumplirse, permisos por rol, reentrada, token con lista negra o que llega incompleto, y un vector de firma compartido con [`src/firmas-compra.js`](../src/firmas-compra.js). Cubren todas las líneas y ramas del contrato.

Una prueba de invariantes ejecuta 50,000 acciones aleatorias de todos los roles y comprueba que el saldo sea siempre igual a lo que se debe, que cada compra salga una sola vez y que nada salga antes de su plazo. También se introdujeron 17 errores a propósito y las pruebas detectaron todos. Es una revisión interna hecha con ayuda de IA, no una auditoría.

## Probar una compra

El contrato está desplegado en Arbitrum Sepolia: [`0x2586E8AACf6eFAEA23cDf1667E13A4D1bdBf1A76`](https://arbitrum-sepolia.blockscout.com/address/0x2586E8AACf6eFAEA23cDf1667E13A4D1bdBf1A76).

**Actions → Demo de compra segura (Arbitrum Sepolia) → Run workflow** y elige una historia:

| Historia | Qué pasa |
|---|---|
| Usado: le gustó | El comprador aparta el pago, revisa el producto y confirma. El vendedor cobra en el momento |
| Usado: no le gustó | El comprador no confirma. A los 3 minutos, el dinero regresa completo |
| Nuevo con plazo de revisión | Se registran el envío y la entrega, y el dinero sigue apartado 3 días |
| Terminar una compra pendiente | Con el número de compra, paga o reembolsa si el plazo ya venció |

El resumen de la ejecución enlaza cada transacción. La wallet de la plataforma hace de comprador y de operador, así que necesita MXNB y ETH de prueba. La comisión queda en el contrato hasta que alguien llame a `retirarComisiones`.

## Desplegar en la red de pruebas

**Actions → Desplegar en Arbitrum Sepolia → Run workflow**, con *CompraSeguraMXNB* como contrato. Los secrets son los mismos que se explican en [Contrato](contrato.md#despliegue-desde-github-actions). El árbitro debe ser una wallet distinta del operador.

---

[← Volver al índice](README.md)
