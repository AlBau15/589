# Demo de pago con tarjeta

Muestra el contrato funcionando detrás de un pago con tarjeta. El cliente paga en una página normal de Stripe y el contrato reparte el mismo monto en MXNB entre el vendedor y la plataforma. Todo es de prueba: ni la tarjeta ni los tokens valen dinero.

## Cómo funciona

1. El workflow comprueba que el contrato y la wallet de la plataforma están listos, y crea un cobro de prueba en Stripe.
2. El cliente paga con una tarjeta de prueba.
3. Cuando Stripe confirma el pago, la wallet de la plataforma paga una orden firmada en `PagoAtomicoMXNB`.
4. El contrato entrega su parte al vendedor y la comisión a la tesorería.

El número de orden se calcula a partir del cobro de Stripe. Si se repite el reparto, el contrato ya tiene esa orden como pagada y no mueve dinero otra vez.

## Preparación (una sola vez)

1. **Stripe:** crea una cuenta, entra en modo de prueba (*sandbox*) y copia la clave secreta `sk_test_…`. No hace falta activar la cuenta ni dar datos bancarios. El script rechaza las claves reales.
2. **GitHub:** en **Settings → Environments → arbitrum-sepolia → Environment secrets**, añade `STRIPE_SECRET_KEY` con esa clave.
3. **Fondos de prueba:** en Arbitrum Sepolia, envía a la wallet del operador (`0x70C55cB14C4a65c644e1629eF352C65cdf74bA66`) unos 500 MXNB y 0.005 ETH.

## Ejecutarla

1. **Actions → Demo de pago con tarjeta (Arbitrum Sepolia) → Run workflow.** Pon la wallet del vendedor y el monto.
2. Cuando termine el primer paso, abre el enlace de pago que aparece en el resumen de la ejecución.
3. Paga con `4242 4242 4242 4242`, una fecha futura y cualquier CVC. **No uses una tarjeta real.**
4. Al terminar, el resumen muestra el reparto y el enlace a la transacción.

Si se cobró pero el reparto falló, vuelve a lanzar el workflow con el id del cobro (`cs_test_…`) en el campo **cobro**.

## Qué no cubre

- **Stripe no financia el reparto.** Los MXNB salen de un fondo de la plataforma. En un caso real, el dinero del procesador llega días después y hay que reponer ese fondo.
- **Contracargos y reembolsos.** Si el banco revierte el cobro, el pago del contrato sigue siendo definitivo y la plataforma asume la pérdida.
- **La comisión del procesador** no se descuenta: el contrato reparte el monto completo.
- **Una sola clave** firma las órdenes y guarda el fondo. En producción deben ser dos wallets distintas.
- **El backend no participa.** Un servicio real recibiría el aviso de Stripe por webhook en lugar de consultarlo.

---

[← Volver al índice](README.md)
