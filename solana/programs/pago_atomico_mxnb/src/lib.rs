//! Pago atómico en MXNB con reparto creador / plataforma — prototipo para Solana.
//!
//! Mismo diseño que `contracts/PagoAtomicoMXNB.sol` (Arbitrum), adaptado al modelo de cuentas de Solana:
//!
//! - El **operador** (el backend) firma cada orden fuera de la cadena con Ed25519. No envía transacciones.
//! - El **comprador** envía en una sola transacción la instrucción del programa nativo Ed25519 (que
//!   verifica la firma) seguida de `pagar_orden`. El programa comprueba que esa instrucción verificó
//!   exactamente la orden esperada, con la clave del operador, y reparte el pago en la misma transacción.
//! - Cada orden pagada o cancelada crea una cuenta `RegistroOrden` (PDA por `order_id`). Como una cuenta
//!   solo se puede crear una vez, la misma orden nunca se cobra dos veces.
//! - El programa nunca custodia fondos: los tokens van directo del comprador al creador y a la tesorería.
//!
//! La comisión de red y el alquiler de las cuentas los puede pagar otra cuenta (`pagador`), así que el
//! comprador no necesita SOL.

use anchor_lang::prelude::*;
use anchor_spl::token_interface::{self, Mint, TokenAccount, TokenInterface, TransferChecked};
use solana_instructions_sysvar::{load_current_index_checked, load_instruction_at_checked};

pub mod mensaje;

use mensaje::{extraer_firma_ed25519, mensaje_orden, ErrorFirma};

declare_id!("24LuNV3b7warnD198v6dyjfYxcP8phckZ4J9etKjDQjv");

pub const SEMILLA_CONFIG: &[u8] = b"config";
pub const SEMILLA_ORDEN: &[u8] = b"orden";
pub const BPS: u16 = 10_000;
/// Comisión máxima de la plataforma (30 %). Garantiza a los creadores al menos el 70 %.
pub const COMISION_MAXIMA_BPS: u16 = 3_000;
/// Programa nativo de Solana que verifica firmas Ed25519.
pub const ED25519_PROGRAM_ID: Pubkey = pubkey!("Ed25519SigVerify111111111111111111111111111");

#[program]
pub mod pago_atomico_mxnb {
    use super::*;

    /// Crea la configuración. Solo la puede llamar la autoridad de actualización del programa, para que
    /// nadie se adelante a inicializarlo con sus propios parámetros justo después del despliegue.
    pub fn inicializar(
        ctx: Context<Inicializar>,
        operador: Pubkey,
        tesoreria: Pubkey,
        comision_bps: u16,
        dominio: [u8; 32],
    ) -> Result<()> {
        require!(comision_bps <= COMISION_MAXIMA_BPS, ErrorPago::ComisionInvalida);
        let config = &mut ctx.accounts.config;
        config.admin = ctx.accounts.admin.key();
        config.admin_pendiente = None;
        config.operador = operador;
        config.tesoreria = tesoreria;
        config.mint = ctx.accounts.mint.key();
        config.comision_bps = comision_bps;
        config.pausado = false;
        config.dominio = dominio;
        config.bump = ctx.bumps.config;
        Ok(())
    }

    /// Paga una orden firmada por el operador. La instrucción inmediatamente anterior de la transacción
    /// debe ser la del programa Ed25519 con la firma de la orden.
    pub fn pagar_orden(ctx: Context<PagarOrden>, orden: Orden) -> Result<()> {
        let config = &ctx.accounts.config;
        require!(!config.pausado, ErrorPago::Pausado);
        require_keys_eq!(ctx.accounts.comprador.key(), orden.comprador, ErrorPago::CompradorInvalido);
        require!(Clock::get()?.unix_timestamp < orden.expira_en, ErrorPago::OrdenExpirada);
        require!(orden.monto > 0, ErrorPago::MontoInvalido);
        require!(orden.comision_bps == config.comision_bps, ErrorPago::ComisionCambiada);
        require_keys_eq!(ctx.accounts.creador_token.owner, orden.creador, ErrorPago::CreadorInvalido);

        let esperado = mensaje_orden(ctx.program_id, &config.dominio, &orden);
        verificar_firma_operador(&ctx.accounts.instrucciones, &config.operador, &esperado)?;

        // La cuenta se acaba de crear (init): si la orden ya existía, la transacción habría fallado antes.
        let registro = &mut ctx.accounts.registro;
        registro.estado = EstadoOrden::Pagada;
        registro.bump = ctx.bumps.registro;

        let monto_plataforma = (u128::from(orden.monto) * u128::from(orden.comision_bps) / u128::from(BPS)) as u64;
        let monto_creador = orden.monto - monto_plataforma;
        let decimales = ctx.accounts.mint.decimals;

        let cuentas = &ctx.accounts;
        if monto_creador > 0 {
            transferir(cuentas, cuentas.creador_token.to_account_info(), monto_creador, decimales)?;
        }
        if monto_plataforma > 0 {
            transferir(cuentas, cuentas.tesoreria_token.to_account_info(), monto_plataforma, decimales)?;
        }

        emit!(CompraConfirmada {
            order_id: orden.order_id,
            comprador: orden.comprador,
            creador: orden.creador,
            monto_total: orden.monto,
            monto_creador,
            monto_plataforma,
        });
        Ok(())
    }

    /// Invalida una orden firmada antes de que se pague. Las órdenes también caducan solas en `expira_en`.
    pub fn cancelar_orden(ctx: Context<CancelarOrden>, order_id: [u8; 16]) -> Result<()> {
        let registro = &mut ctx.accounts.registro;
        registro.estado = EstadoOrden::Cancelada;
        registro.bump = ctx.bumps.registro;
        emit!(OrdenCancelada { order_id });
        Ok(())
    }

    // ───────────── Administración ─────────────

    /// Cambiar el operador invalida todas las órdenes firmadas por el anterior que sigan sin pagar.
    pub fn set_operador(ctx: Context<Administrar>, nuevo: Pubkey) -> Result<()> {
        ctx.accounts.config.operador = nuevo;
        Ok(())
    }

    pub fn set_tesoreria(ctx: Context<Administrar>, nueva: Pubkey) -> Result<()> {
        ctx.accounts.config.tesoreria = nueva;
        Ok(())
    }

    /// Las órdenes firmadas con la comisión anterior dejan de poder pagarse (ComisionCambiada).
    pub fn set_comision(ctx: Context<Administrar>, nueva: u16) -> Result<()> {
        require!(nueva <= COMISION_MAXIMA_BPS, ErrorPago::ComisionInvalida);
        ctx.accounts.config.comision_bps = nueva;
        Ok(())
    }

    pub fn pausar(ctx: Context<Administrar>) -> Result<()> {
        ctx.accounts.config.pausado = true;
        Ok(())
    }

    pub fn reanudar(ctx: Context<Administrar>) -> Result<()> {
        ctx.accounts.config.pausado = false;
        Ok(())
    }

    /// Cambio de administrador en dos pasos: el actual propone y el nuevo acepta.
    pub fn proponer_admin(ctx: Context<Administrar>, nuevo: Pubkey) -> Result<()> {
        ctx.accounts.config.admin_pendiente = Some(nuevo);
        Ok(())
    }

    pub fn aceptar_admin(ctx: Context<AceptarAdmin>) -> Result<()> {
        let config = &mut ctx.accounts.config;
        require!(
            config.admin_pendiente == Some(ctx.accounts.nuevo_admin.key()),
            ErrorPago::NoAutorizado
        );
        config.admin = ctx.accounts.nuevo_admin.key();
        config.admin_pendiente = None;
        Ok(())
    }
}

/// Transfiere `monto` de la cuenta del comprador a `destino`, firmado por el comprador.
fn transferir<'info>(cuentas: &PagarOrden<'info>, destino: AccountInfo<'info>, monto: u64, decimales: u8) -> Result<()> {
    let transferencia = TransferChecked {
        from: cuentas.comprador_token.to_account_info(),
        mint: cuentas.mint.to_account_info(),
        to: destino,
        authority: cuentas.comprador.to_account_info(),
    };
    token_interface::transfer_checked(
        CpiContext::new(cuentas.token_program.key(), transferencia),
        monto,
        decimales,
    )
}

/// Comprueba que la instrucción anterior es del programa Ed25519 y que verificó `esperado` con la clave
/// del operador. El propio runtime ya rechazó la transacción si la firma no era válida.
fn verificar_firma_operador(instrucciones: &AccountInfo, operador: &Pubkey, esperado: &[u8]) -> Result<()> {
    let actual = load_current_index_checked(instrucciones)?;
    require!(actual > 0, ErrorPago::FirmaAusente);
    let ix = load_instruction_at_checked(usize::from(actual - 1), instrucciones)?;
    require_keys_eq!(ix.program_id, ED25519_PROGRAM_ID, ErrorPago::FirmaAusente);

    let (clave, mensaje) = extraer_firma_ed25519(&ix.data).map_err(|e| match e {
        ErrorFirma::Formato => error!(ErrorPago::FirmaInvalida),
    })?;
    require!(clave == operador.to_bytes(), ErrorPago::FirmaInvalida);
    require!(mensaje == esperado, ErrorPago::FirmaInvalida);
    Ok(())
}

// ───────────── Datos ─────────────

/// Orden que firma el operador. Su serialización firmada está en `mensaje::mensaje_orden`.
#[derive(AnchorSerialize, AnchorDeserialize, Clone, Debug, PartialEq, Eq)]
pub struct Orden {
    pub order_id: [u8; 16],
    pub comprador: Pubkey,
    pub creador: Pubkey,
    /// En unidades mínimas del token (MXNB usa 6 decimales).
    pub monto: u64,
    pub comision_bps: u16,
    /// Unix timestamp a partir del cual ya no se puede pagar.
    pub expira_en: i64,
}

#[account]
#[derive(InitSpace)]
pub struct Config {
    pub admin: Pubkey,
    pub admin_pendiente: Option<Pubkey>,
    pub operador: Pubkey,
    /// Dueño de la cuenta de tokens que recibe la comisión.
    pub tesoreria: Pubkey,
    pub mint: Pubkey,
    pub comision_bps: u16,
    pub pausado: bool,
    /// Valor único de este despliegue incluido en cada firma: una orden firmada para un despliegue o red
    /// no sirve en otro.
    pub dominio: [u8; 32],
    pub bump: u8,
}

#[derive(AnchorSerialize, AnchorDeserialize, Clone, Copy, Debug, PartialEq, Eq, InitSpace)]
pub enum EstadoOrden {
    Pagada,
    Cancelada,
}

#[account]
#[derive(InitSpace)]
pub struct RegistroOrden {
    pub estado: EstadoOrden,
    pub bump: u8,
}

// ───────────── Cuentas de cada instrucción ─────────────

#[derive(Accounts)]
pub struct Inicializar<'info> {
    #[account(init, payer = admin, space = 8 + Config::INIT_SPACE, seeds = [SEMILLA_CONFIG], bump)]
    pub config: Account<'info, Config>,
    pub mint: InterfaceAccount<'info, Mint>,
    #[account(mut)]
    pub admin: Signer<'info>,
    #[account(constraint = programa.programdata_address()? == Some(programa_data.key()) @ ErrorPago::NoAutorizado)]
    pub programa: Program<'info, program::PagoAtomicoMxnb>,
    #[account(constraint = programa_data.upgrade_authority_address == Some(admin.key()) @ ErrorPago::NoAutorizado)]
    pub programa_data: Account<'info, ProgramData>,
    pub system_program: Program<'info, System>,
}

#[derive(Accounts)]
#[instruction(orden: Orden)]
pub struct PagarOrden<'info> {
    #[account(seeds = [SEMILLA_CONFIG], bump = config.bump, has_one = mint)]
    pub config: Account<'info, Config>,
    #[account(
        init,
        payer = pagador,
        space = 8 + RegistroOrden::INIT_SPACE,
        seeds = [SEMILLA_ORDEN, orden.order_id.as_ref()],
        bump
    )]
    pub registro: Account<'info, RegistroOrden>,
    pub comprador: Signer<'info>,
    /// Paga la comisión de red y el alquiler del registro. Puede ser la plataforma o el propio comprador.
    #[account(mut)]
    pub pagador: Signer<'info>,
    pub mint: InterfaceAccount<'info, Mint>,
    #[account(mut, token::mint = mint, token::authority = comprador, token::token_program = token_program)]
    pub comprador_token: InterfaceAccount<'info, TokenAccount>,
    #[account(mut, token::mint = mint, token::token_program = token_program)]
    pub creador_token: InterfaceAccount<'info, TokenAccount>,
    #[account(
        mut,
        token::mint = mint,
        token::token_program = token_program,
        constraint = tesoreria_token.owner == config.tesoreria @ ErrorPago::TesoreriaInvalida
    )]
    pub tesoreria_token: InterfaceAccount<'info, TokenAccount>,
    pub token_program: Interface<'info, TokenInterface>,
    pub system_program: Program<'info, System>,
    /// CHECK: sysvar de instrucciones; se valida su dirección y solo se lee.
    #[account(address = solana_instructions_sysvar::ID)]
    pub instrucciones: UncheckedAccount<'info>,
}

#[derive(Accounts)]
#[instruction(order_id: [u8; 16])]
pub struct CancelarOrden<'info> {
    #[account(seeds = [SEMILLA_CONFIG], bump = config.bump, has_one = operador @ ErrorPago::NoAutorizado)]
    pub config: Account<'info, Config>,
    #[account(
        init,
        payer = operador,
        space = 8 + RegistroOrden::INIT_SPACE,
        seeds = [SEMILLA_ORDEN, order_id.as_ref()],
        bump
    )]
    pub registro: Account<'info, RegistroOrden>,
    #[account(mut)]
    pub operador: Signer<'info>,
    pub system_program: Program<'info, System>,
}

#[derive(Accounts)]
pub struct Administrar<'info> {
    #[account(mut, seeds = [SEMILLA_CONFIG], bump = config.bump, has_one = admin @ ErrorPago::NoAutorizado)]
    pub config: Account<'info, Config>,
    pub admin: Signer<'info>,
}

#[derive(Accounts)]
pub struct AceptarAdmin<'info> {
    #[account(mut, seeds = [SEMILLA_CONFIG], bump = config.bump)]
    pub config: Account<'info, Config>,
    pub nuevo_admin: Signer<'info>,
}

// ───────────── Eventos y errores ─────────────

#[event]
pub struct CompraConfirmada {
    pub order_id: [u8; 16],
    pub comprador: Pubkey,
    pub creador: Pubkey,
    pub monto_total: u64,
    pub monto_creador: u64,
    pub monto_plataforma: u64,
}

#[event]
pub struct OrdenCancelada {
    pub order_id: [u8; 16],
}

#[error_code]
pub enum ErrorPago {
    #[msg("No autorizado")]
    NoAutorizado,
    #[msg("Comisión mayor que el máximo permitido")]
    ComisionInvalida,
    #[msg("La comisión cambió desde que se firmó la orden")]
    ComisionCambiada,
    #[msg("El monto debe ser mayor que cero")]
    MontoInvalido,
    #[msg("Falta la instrucción Ed25519 con la firma del operador")]
    FirmaAusente,
    #[msg("La firma no es del operador o no corresponde a esta orden")]
    FirmaInvalida,
    #[msg("La orden caducó")]
    OrdenExpirada,
    #[msg("Quien paga no es el comprador de la orden")]
    CompradorInvalido,
    #[msg("La cuenta del creador no pertenece al creador de la orden")]
    CreadorInvalido,
    #[msg("La cuenta de tesorería no pertenece a la tesorería configurada")]
    TesoreriaInvalida,
    #[msg("El programa está en pausa")]
    Pausado,
}
