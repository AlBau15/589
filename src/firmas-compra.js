// Firma EIP-712 de compras con pago apartado. Debe coincidir con ORDEN_TYPEHASH y el dominio de CompraSeguraMXNB.sol.
import { hashTypedData } from 'viem';

export const TIPOS_COMPRA = {
  Orden: [
    { name: 'compraId', type: 'bytes16' },
    { name: 'comprador', type: 'address' },
    { name: 'vendedor', type: 'address' },
    { name: 'monto', type: 'uint128' },
    { name: 'comisionBps', type: 'uint16' },
    { name: 'limiteEnvio', type: 'uint64' },
    { name: 'expiraEn', type: 'uint64' },
  ],
};

const datos = ({ chainId, contrato, orden }) => ({
  domain: { name: 'CompraSeguraMXNB', version: '1', chainId, verifyingContract: contrato },
  types: TIPOS_COMPRA,
  primaryType: 'Orden',
  message: orden,
});

// `cuenta` es una cuenta local de viem (privateKeyToAccount). Devuelve la firma de 65 bytes en hex.
export const firmarCompra = (cuenta, params) => cuenta.signTypedData(datos(params));

// Digest que verifica el contrato (equivale a CompraSeguraMXNB.hashOrden)
export const hashCompra = (params) => hashTypedData(datos(params));
