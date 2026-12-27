//! Formato del mensaje que firma el operador y lectura de la instrucción del programa Ed25519.
//!
//! Se mantiene sin dependencias de la cadena para poder probarlo con `cargo test` y reproducirlo
//! byte a byte desde el backend (`solana/scripts/firmar-orden.mjs`).

use anchor_lang::prelude::Pubkey;

use crate::Orden;

/// Prefijo de versión del formato. Cambiarlo invalida todas las firmas anteriores.
pub const PREFIJO: &[u8; 18] = b"PagoAtomicoMXNB:v1";

/// Longitud del mensaje firmado: prefijo + programa + dominio + campos de la orden.
pub const LONGITUD_MENSAJE: usize = 18 + 32 + 32 + 16 + 32 + 32 + 8 + 2 + 8;

/// Mensaje que firma el operador para una orden:
///
/// `"PagoAtomicoMXNB:v1" ‖ program_id ‖ dominio ‖ order_id ‖ comprador ‖ creador ‖ monto (u64 LE)
///  ‖ comision_bps (u16 LE) ‖ expira_en (i64 LE)`
///
/// El `program_id` y el `dominio` del despliegue atan la firma a este programa y a esta configuración.
pub fn mensaje_orden(program_id: &Pubkey, dominio: &[u8; 32], orden: &Orden) -> Vec<u8> {
    let mut m = Vec::with_capacity(LONGITUD_MENSAJE);
    m.extend_from_slice(PREFIJO);
    m.extend_from_slice(program_id.as_ref());
    m.extend_from_slice(dominio);
    m.extend_from_slice(&orden.order_id);
    m.extend_from_slice(orden.comprador.as_ref());
    m.extend_from_slice(orden.creador.as_ref());
    m.extend_from_slice(&orden.monto.to_le_bytes());
    m.extend_from_slice(&orden.comision_bps.to_le_bytes());
    m.extend_from_slice(&orden.expira_en.to_le_bytes());
    m
}

#[derive(Debug, PartialEq, Eq)]
pub enum ErrorFirma {
    Formato,
}

/// Índice especial que indica "en esta misma instrucción".
const MISMA_INSTRUCCION: u16 = u16::MAX;
const TAM_FIRMA: usize = 64;
const TAM_CLAVE: usize = 32;
/// 2 bytes de cabecera (número de firmas + relleno) y 14 de offsets por firma.
const CABECERA: usize = 2;
const TAM_OFFSETS: usize = 14;

fn leer_u16(datos: &[u8], pos: usize) -> Result<u16, ErrorFirma> {
    let bytes = datos.get(pos..pos + 2).ok_or(ErrorFirma::Formato)?;
    Ok(u16::from_le_bytes([bytes[0], bytes[1]]))
}

fn rango(datos: &[u8], inicio: u16, tam: usize) -> Result<&[u8], ErrorFirma> {
    let inicio = usize::from(inicio);
    datos.get(inicio..inicio.checked_add(tam).ok_or(ErrorFirma::Formato)?).ok_or(ErrorFirma::Formato)
}

/// Devuelve la clave pública y el mensaje que verificó una instrucción del programa Ed25519.
///
/// Solo acepta exactamente **una** firma cuyos datos (firma, clave y mensaje) estén **dentro de la propia
/// instrucción**. Si los offsets apuntaran a otra instrucción, alguien podría hacer que el programa Ed25519
/// verificara unos datos y que este programa leyera otros.
pub fn extraer_firma_ed25519(datos: &[u8]) -> Result<([u8; 32], &[u8]), ErrorFirma> {
    if datos.len() < CABECERA + TAM_OFFSETS || datos[0] != 1 {
        return Err(ErrorFirma::Formato);
    }
    let o = CABECERA;
    let firma_offset = leer_u16(datos, o)?;
    let firma_ix = leer_u16(datos, o + 2)?;
    let clave_offset = leer_u16(datos, o + 4)?;
    let clave_ix = leer_u16(datos, o + 6)?;
    let mensaje_offset = leer_u16(datos, o + 8)?;
    let mensaje_tam = leer_u16(datos, o + 10)?;
    let mensaje_ix = leer_u16(datos, o + 12)?;

    if firma_ix != MISMA_INSTRUCCION || clave_ix != MISMA_INSTRUCCION || mensaje_ix != MISMA_INSTRUCCION {
        return Err(ErrorFirma::Formato);
    }
    rango(datos, firma_offset, TAM_FIRMA)?;
    let clave: [u8; 32] = rango(datos, clave_offset, TAM_CLAVE)?.try_into().map_err(|_| ErrorFirma::Formato)?;
    let mensaje = rango(datos, mensaje_offset, usize::from(mensaje_tam))?;
    Ok((clave, mensaje))
}

#[cfg(test)]
mod tests {
    use super::*;

    fn orden() -> Orden {
        Orden {
            order_id: [7; 16],
            comprador: Pubkey::new_from_array([1; 32]),
            creador: Pubkey::new_from_array([2; 32]),
            monto: 100_000_000,
            comision_bps: 500,
            expira_en: 2_000_000_000,
        }
    }

    /// Construye los datos de una instrucción Ed25519 con el mismo formato que el programa nativo
    /// (`Ed25519Program.createInstructionWithPublicKey` en @solana/web3.js).
    fn datos_ed25519(clave: [u8; 32], firma: [u8; 64], mensaje: &[u8]) -> Vec<u8> {
        let clave_offset: u16 = 16;
        let firma_offset: u16 = clave_offset + 32;
        let mensaje_offset: u16 = firma_offset + 64;
        let mut d = vec![1u8, 0];
        for v in [firma_offset, u16::MAX, clave_offset, u16::MAX, mensaje_offset, mensaje.len() as u16, u16::MAX] {
            d.extend_from_slice(&v.to_le_bytes());
        }
        d.extend_from_slice(&clave);
        d.extend_from_slice(&firma);
        d.extend_from_slice(mensaje);
        d
    }

    #[test]
    fn el_mensaje_tiene_el_formato_documentado() {
        let programa = Pubkey::new_from_array([9; 32]);
        let m = mensaje_orden(&programa, &[3; 32], &orden());
        assert_eq!(m.len(), LONGITUD_MENSAJE);
        assert_eq!(&m[..18], PREFIJO);
        assert_eq!(&m[18..50], &[9; 32]);
        assert_eq!(&m[50..82], &[3; 32]);
        assert_eq!(&m[82..98], &[7; 16]);
        assert_eq!(&m[98..130], &[1; 32]);
        assert_eq!(&m[130..162], &[2; 32]);
        assert_eq!(&m[162..170], &100_000_000u64.to_le_bytes());
        assert_eq!(&m[170..172], &500u16.to_le_bytes());
        assert_eq!(&m[172..180], &2_000_000_000i64.to_le_bytes());
    }

    #[test]
    fn cambiar_cualquier_campo_cambia_el_mensaje() {
        let programa = Pubkey::new_from_array([9; 32]);
        let base = mensaje_orden(&programa, &[3; 32], &orden());
        let variantes = [
            Orden { monto: 1, ..orden() },
            Orden { comision_bps: 0, ..orden() },
            Orden { expira_en: 1, ..orden() },
            Orden { creador: Pubkey::new_from_array([8; 32]), ..orden() },
            Orden { comprador: Pubkey::new_from_array([8; 32]), ..orden() },
            Orden { order_id: [0; 16], ..orden() },
        ];
        for v in variantes {
            assert_ne!(mensaje_orden(&programa, &[3; 32], &v), base);
        }
        assert_ne!(mensaje_orden(&Pubkey::new_from_array([4; 32]), &[3; 32], &orden()), base);
        assert_ne!(mensaje_orden(&programa, &[5; 32], &orden()), base);
    }

    #[test]
    fn lee_clave_y_mensaje_de_una_instruccion_valida() {
        let datos = datos_ed25519([5; 32], [6; 64], b"hola");
        let (clave, mensaje) = extraer_firma_ed25519(&datos).unwrap();
        assert_eq!(clave, [5; 32]);
        assert_eq!(mensaje, b"hola");
    }

    #[test]
    fn rechaza_datos_que_apuntan_a_otra_instruccion() {
        for campo in [4usize, 8, 14] {
            let mut datos = datos_ed25519([5; 32], [6; 64], b"hola");
            datos[campo..campo + 2].copy_from_slice(&0u16.to_le_bytes());
            assert_eq!(extraer_firma_ed25519(&datos), Err(ErrorFirma::Formato), "campo {campo}");
        }
    }

    #[test]
    fn rechaza_mas_de_una_firma_o_ninguna() {
        let mut datos = datos_ed25519([5; 32], [6; 64], b"hola");
        datos[0] = 2;
        assert_eq!(extraer_firma_ed25519(&datos), Err(ErrorFirma::Formato));
        datos[0] = 0;
        assert_eq!(extraer_firma_ed25519(&datos), Err(ErrorFirma::Formato));
    }

    #[test]
    fn rechaza_offsets_fuera_de_rango_y_datos_truncados() {
        let datos = datos_ed25519([5; 32], [6; 64], b"hola");
        assert_eq!(extraer_firma_ed25519(&datos[..datos.len() - 1]), Err(ErrorFirma::Formato));
        assert_eq!(extraer_firma_ed25519(&datos[..10]), Err(ErrorFirma::Formato));
        let mut largo = datos.clone();
        largo[12..14].copy_from_slice(&u16::MAX.to_le_bytes()); // tamaño del mensaje enorme
        assert_eq!(extraer_firma_ed25519(&largo), Err(ErrorFirma::Formato));
    }
}
