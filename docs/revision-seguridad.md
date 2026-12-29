# Revisión de seguridad interna

> **Esto no es una auditoría externa.** La hizo Claude, un asistente de IA que también ha trabajado en este proyecto, así que no es independiente. Sirve para llegar mejor preparados a una auditoría, no para sustituirla ni para usar el contrato con dinero real.

- **Fecha:** 28 de diciembre de 2026
- **Código revisado:** `contracts/PagoAtomicoMXNB.sol` en el commit `98ffe8a` (144 líneas sin comentarios), y la parte del backend que confirma los pagos
- **Herramientas:** Slither 0.11.6, Foundry 1.8.6, solc 0.8.24, OpenZeppelin 5.6.1

## Resultado

**No se encontró ninguna forma de robar dinero ni de cobrar dos veces en el contrato.** Hubo un hallazgo de gravedad media y uno bajo en el backend, ya corregidos, y hay tres bajos en el contrato o su operación.

| # | Hallazgo | Dónde | Gravedad | Estado |
|---|----------|-------|----------|--------|
| 1 | El backend no compara el monto pagado con el de la orden | Backend | Media | Corregido |
| 2 | Una orden cancelada por error en la base de datos no se corrige si se pagó | Backend | Baja | Corregido |
| 3 | Una sola wallet concentra la administración | Operación | Baja en testnet, alta en producción | Pendiente |
| 4 | Si MXNB bloquea la tesorería, se detienen todos los pagos | Contrato | Baja | Aceptable; documentado |
| 5 | Se acepta al propio contrato como creador o tesorería | Contrato | Baja | Pendiente |

## Hallazgos

### 1. El backend no compara el monto pagado (media)

`alPagarOrden` recibe solo `orderId` y `txHash`, y la reconciliación solo consulta `estados(orderId)`. Ninguno revisa el monto, el comprador ni el creador.

**Qué podría pasar:** en uso normal, nada, porque la firma fija esos datos. Pero si alguien roba la clave del operador, puede firmar una orden con un `orderId` legítimo y un monto de 0.000001 MXNB. El contrato la acepta y el backend la da por pagada completa.

**Propuesta:** comparar `montoTotal`, `comprador` y `creador` de `CompraConfirmada` con la base de datos, y dejar en revisión manual lo que no coincida. La reconciliación tendría que buscar ese evento en lugar de fiarse solo del estado.

**Corrección:** `src/ordenes.js` compara los tres datos tanto al recibir el evento como en la reconciliación.

### 2. Una orden cancelada por error no se corrige (baja)

La reconciliación cancela en la base de datos una orden caducada que el nodo todavía muestra como pendiente. Si el nodo iba más de 60 segundos atrasado y la orden sí se pagó, el aviso que llega después se ignora, porque `marcarOrdenPagada` solo actualiza órdenes en estado `creada`. El cliente habría pagado y su compra aparecería cancelada.

**Propuesta:** permitir el cambio de `cancelada` a `pagada`. El contrato es la fuente de verdad.

**Corrección:** se permite ese cambio y, además, la caducidad se decide con la hora del mismo bloque en que se lee el estado, así que un nodo atrasado ya no cancela órdenes pagadas.

### 3. Una sola wallet concentra la administración (baja en testnet, alta en producción)

El owner puede pausar los pagos, cambiar la tesorería y el operador, y subir la comisión hasta el 30 %. **No puede** tocar el dinero de los compradores, ni siquiera con permisos sobrantes. En la testnet, la tesorería es además la wallet que hizo de comprador en las pruebas.

**Propuesta:** antes de producción, un multisig como owner, y wallets distintas para tesorería y operador.

### 4. Dependencia de MXNB (baja)

MXNB se puede pausar, actualizar y bloquear por dirección. Si bloquea la tesorería, falla todo pago con comisión hasta que el owner la cambie con `setTesoreria`. Si bloquea a un creador, fallan solo sus ventas. En ningún caso se pierde dinero, porque el pago completo se deshace.

**Propuesta:** aceptar el riesgo y tener preparada una tesorería de respaldo.

### 5. El contrato se acepta a sí mismo como destino (baja)

Si una orden firmada lleva como creador la dirección del contrato, el dinero queda dentro y no llega a nadie. Lo mismo pasa con `setTesoreria`. Requiere un error del operador o del owner, y se recupera con `rescatarTokens`.

**Propuesta:** rechazar `address(this)` en la próxima versión. El contrato no es actualizable, así que cambiarlo implica volver a desplegar.

## Observaciones menores

- **Hora de la red:** en Arbitrum, la hora del bloque la pone el secuenciador y puede variar respecto a la real. La caducidad de 15 minutos es aproximada, no exacta.
- **Orden inexistente:** `estados` responde `0` tanto para una orden pendiente como para una que nunca existió.
- **Eventos de administración:** no incluyen el valor anterior ni indexan las direcciones.
- **Versión del compilador:** el contrato admite `^0.8.24`. Conviene fijarla antes de producción.
- **Sin reembolsos:** es una decisión de diseño, no un fallo, pero necesita una política.

## Slither

Slither dio cuatro avisos, ninguno explotable:

| Aviso | Evaluación |
|-------|------------|
| `unused-return` en `_verificarFirma` | Correcto así: el valor ignorado solo da detalle del error; el error sí se comprueba. |
| `timestamp` en `pagarOrden` | Esperado: es la caducidad de la orden. |
| `unindexed-event-address` (dos) | Mejora menor de los eventos. |

## Pruebas de ataque

Están en `test/contracts/PagoAtomicoMXNB.seguridad.t.sol` y corren en cada pull request.

| Intento | Resultado |
|---------|-----------|
| Usar el permiso sobrante de un comprador (owner, operador o un tercero) | Rechazado |
| Pagar otra orden mientras la primera sigue en curso (reentrada) | Rechazado |
| Usar la firma gemela de una firma válida | Rechazado |
| Usar una firma de otra red | Rechazado |
| Token que falla sin avisar | Rechazado; la orden sigue pendiente |
| Tesorería en la lista negra | Todo se deshace; se recupera al cambiarla |

Además, 500,000 acciones al azar (pagos, repeticiones, cancelaciones, cambios de comisión y pausas) mantuvieron siempre estas reglas:

- El contrato no retiene dinero.
- Lo que sale del comprador es exactamente lo que reciben creador y tesorería.
- El creador recibe al menos el 70 %.
- Ninguna orden se paga dos veces.

Para comprobar que las pruebas sirven, se quitaron cinco protecciones en una copia del contrato, una por una, y las pruebas fallaron en los cinco casos.

Las 35 pruebas anteriores también pasan y cubren el 100 % de las líneas y ramas del contrato.

## Qué no se revisó

- Que el contrato desplegado en `0xFFcBE0476f7F1601D06Cc452455E4F148a12Cf46` corresponda exactamente a este código. Falta verificarlo en el explorador.
- El código de MXNB, la smart wallet, el paymaster, Privy, Juno y Bridge.
- El resto del backend y el prototipo de Solana.
- Verificación formal.

## Antes de usar dinero real

- [x] Corregir los hallazgos 1 y 2
- [ ] Verificar el código del contrato en el explorador
- [ ] Poner la administración en un multisig y separar las wallets
- [ ] Definir la política de reembolsos
- [ ] Contratar una auditoría externa con el código ya congelado

---

[← Volver al índice](README.md)
