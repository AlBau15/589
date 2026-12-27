//! Pruebas de integración: ejecutan el programa compilado (`target/deploy/pago_atomico_mxnb.so`) en LiteSVM,
//! un simulador local de Solana con el mismo runtime que devnet, incluido el programa nativo Ed25519.
//!
//! Compila el programa antes con `cargo build-sbf` (o `anchor build`).

use anchor_lang::{prelude::Pubkey, system_program, AccountDeserialize, InstructionData, ToAccountMetas};
use litesvm::LiteSVM;
use litesvm_token::{get_spl_account, spl_token, CreateAssociatedTokenAccount, CreateMint, MintTo, TOKEN_ID};
use pago_atomico_mxnb::{
    accounts as cuentas, instruction as ix, mensaje::mensaje_orden, Config, EstadoOrden, Orden, RegistroOrden,
    ID as PROGRAMA, SEMILLA_CONFIG, SEMILLA_ORDEN,
};
use solana_clock::Clock;
use solana_instruction::Instruction;
use solana_keypair::Keypair;
use solana_signer::Signer;
use solana_transaction::Transaction;

const PROGRAMA_SO: &str = concat!(env!("CARGO_MANIFEST_DIR"), "/../../target/deploy/pago_atomico_mxnb.so");
const LOADER_ACTUALIZABLE: Pubkey = anchor_lang::pubkey!("BPFLoaderUpgradeab1e11111111111111111111111");
const COMISION: u16 = 500; // 5 %
const MONTO: u64 = 100_000_000; // 100 MXNB (6 decimales)
const DOMINIO: [u8; 32] = [42; 32];

struct Entorno {
    svm: LiteSVM,
    admin: Keypair,
    operador: Keypair,
    pagador: Keypair,
    comprador: Keypair,
    creador: Pubkey,
    tesoreria: Pubkey,
    mint: Pubkey,
    comprador_token: Pubkey,
    creador_token: Pubkey,
    tesoreria_token: Pubkey,
    siguiente_id: u8,
}

fn config_pda() -> Pubkey {
    Pubkey::find_program_address(&[SEMILLA_CONFIG], &PROGRAMA).0
}

fn registro_pda(order_id: &[u8; 16]) -> Pubkey {
    Pubkey::find_program_address(&[SEMILLA_ORDEN, order_id.as_ref()], &PROGRAMA).0
}

/// Carga el programa como actualizable y pone `autoridad` como autoridad de actualización.
fn cargar_programa(svm: &mut LiteSVM, autoridad: &Pubkey) {
    svm.add_program_from_file(PROGRAMA, PROGRAMA_SO)
        .expect("Falta target/deploy/pago_atomico_mxnb.so: compila antes con `cargo build-sbf`");
    let programdata = Pubkey::find_program_address(&[PROGRAMA.as_ref()], &LOADER_ACTUALIZABLE).0;
    let mut cuenta = svm.get_account(&programdata).unwrap();
    // UpgradeableLoaderState::ProgramData { slot, upgrade_authority_address: Some(autoridad) }
    cuenta.data[12] = 1;
    cuenta.data[13..45].copy_from_slice(autoridad.as_ref());
    svm.set_account(programdata, cuenta).unwrap();
}

fn enviar(svm: &mut LiteSVM, instrucciones: &[Instruction], pagador: &Keypair, firmantes: &[&Keypair]) -> Result<(), String> {
    let mut todos: Vec<&Keypair> = vec![pagador];
    todos.extend(firmantes.iter().filter(|k| k.pubkey() != pagador.pubkey()));
    let tx = Transaction::new_signed_with_payer(instrucciones, Some(&pagador.pubkey()), &todos, svm.latest_blockhash());
    let resultado = svm.send_transaction(tx).map(|_| ()).map_err(|e| format!("{:?}\n{}", e.err, e.meta.logs.join("\n")));
    svm.expire_blockhash();
    resultado
}

fn esperar_error(resultado: Result<(), String>, texto: &str) {
    match resultado {
        Ok(()) => panic!("se esperaba un error con '{texto}' y la transacción se ejecutó"),
        Err(e) => assert!(e.contains(texto), "se esperaba '{texto}' y el error fue:\n{e}"),
    }
}

fn saldo(svm: &LiteSVM, cuenta: &Pubkey) -> u64 {
    get_spl_account::<spl_token::state::Account>(svm, cuenta).unwrap().amount
}

fn leer<T: AccountDeserialize>(svm: &LiteSVM, direccion: &Pubkey) -> T {
    let cuenta = svm.get_account(direccion).unwrap();
    T::try_deserialize(&mut cuenta.data.as_slice()).unwrap()
}

impl Entorno {
    fn nuevo() -> Self {
        let mut e = Self::sin_inicializar();
        let ix = e.ix_inicializar(&e.admin.pubkey());
        let admin = e.admin.insecure_clone();
        enviar(&mut e.svm, &[ix], &admin, &[]).expect("inicializar");
        e
    }

    fn sin_inicializar() -> Self {
        let mut svm = LiteSVM::new().with_precompiles();
        let admin = Keypair::new();
        let operador = Keypair::new();
        let pagador = Keypair::new();
        // El comprador no recibe SOL: el pagador cubre comisiones y alquiler.
        let comprador = Keypair::new();
        let creador = Pubkey::new_unique();
        let tesoreria = Pubkey::new_unique();
        cargar_programa(&mut svm, &admin.pubkey());
        for k in [&admin, &operador, &pagador] {
            svm.airdrop(&k.pubkey(), 10_000_000_000).unwrap();
        }
        svm.set_sysvar(&Clock { unix_timestamp: 1_700_000_000, ..Clock::default() });

        let mint = CreateMint::new(&mut svm, &admin).decimals(6).send().unwrap();
        let comprador_token =
            CreateAssociatedTokenAccount::new(&mut svm, &admin, &mint).owner(&comprador.pubkey()).send().unwrap();
        let creador_token = CreateAssociatedTokenAccount::new(&mut svm, &admin, &mint).owner(&creador).send().unwrap();
        let tesoreria_token =
            CreateAssociatedTokenAccount::new(&mut svm, &admin, &mint).owner(&tesoreria).send().unwrap();
        MintTo::new(&mut svm, &admin, &mint, &comprador_token, 10_000_000_000).send().unwrap();

        Self {
            svm,
            admin,
            operador,
            pagador,
            comprador,
            creador,
            tesoreria,
            mint,
            comprador_token,
            creador_token,
            tesoreria_token,
            siguiente_id: 1,
        }
    }

    fn ix_inicializar(&self, firmante: &Pubkey) -> Instruction {
        let programdata = Pubkey::find_program_address(&[PROGRAMA.as_ref()], &LOADER_ACTUALIZABLE).0;
        Instruction {
            program_id: PROGRAMA,
            accounts: cuentas::Inicializar {
                config: config_pda(),
                mint: self.mint,
                admin: *firmante,
                programa: PROGRAMA,
                programa_data: programdata,
                system_program: system_program::ID,
            }
            .to_account_metas(None),
            data: ix::Inicializar {
                operador: self.operador.pubkey(),
                tesoreria: self.tesoreria,
                comision_bps: COMISION,
                dominio: DOMINIO,
            }
            .data(),
        }
    }

    fn ahora(&self) -> i64 {
        self.svm.get_sysvar::<Clock>().unix_timestamp
    }

    fn orden(&mut self, monto: u64) -> Orden {
        let mut order_id = [0u8; 16];
        order_id[0] = self.siguiente_id;
        self.siguiente_id += 1;
        Orden {
            order_id,
            comprador: self.comprador.pubkey(),
            creador: self.creador,
            monto,
            comision_bps: COMISION,
            expira_en: self.ahora() + 900,
        }
    }

    /// Instrucción Ed25519 con la firma de `firmante` sobre la orden, tal como la produce el backend.
    fn ix_firma(&self, firmante: &Keypair, orden: &Orden) -> Instruction {
        let mensaje = mensaje_orden(&PROGRAMA, &DOMINIO, orden);
        let firma = firmante.sign_message(&mensaje);
        let firma: [u8; 64] = firma.as_ref().try_into().unwrap();
        solana_ed25519_program::new_ed25519_instruction_with_signature(&mensaje, &firma, &firmante.pubkey().to_bytes())
    }

    fn ix_pagar(&self, orden: &Orden, comprador: &Pubkey, creador_token: Pubkey, tesoreria_token: Pubkey) -> Instruction {
        self.ix_pagar_desde(orden, comprador, self.comprador_token, creador_token, tesoreria_token)
    }

    fn ix_pagar_desde(
        &self,
        orden: &Orden,
        comprador: &Pubkey,
        comprador_token: Pubkey,
        creador_token: Pubkey,
        tesoreria_token: Pubkey,
    ) -> Instruction {
        Instruction {
            program_id: PROGRAMA,
            accounts: cuentas::PagarOrden {
                config: config_pda(),
                registro: registro_pda(&orden.order_id),
                comprador: *comprador,
                pagador: self.pagador.pubkey(),
                mint: self.mint,
                comprador_token,
                creador_token,
                tesoreria_token,
                token_program: TOKEN_ID,
                system_program: system_program::ID,
                instrucciones: solana_instructions_sysvar::ID,
            }
            .to_account_metas(None),
            data: ix::PagarOrden { orden: orden.clone() }.data(),
        }
    }

    /// Envía firma + pago desde el comprador, con el pagador cubriendo comisiones.
    fn pagar_con(&mut self, firma: Instruction, pago: Instruction) -> Result<(), String> {
        let pagador = self.pagador.insecure_clone();
        let comprador = self.comprador.insecure_clone();
        enviar(&mut self.svm, &[firma, pago], &pagador, &[&comprador])
    }

    fn pagar(&mut self, orden: &Orden) -> Result<(), String> {
        let firma = self.ix_firma(&self.operador, orden);
        let pago = self.ix_pagar(orden, &self.comprador.pubkey(), self.creador_token, self.tesoreria_token);
        self.pagar_con(firma, pago)
    }

    /// Cuenta de tokens nueva de `dueno`, con `saldo` unidades.
    fn cuenta_de(&mut self, dueno: &Pubkey, saldo: u64) -> Pubkey {
        let admin = self.admin.insecure_clone();
        let cuenta = CreateAssociatedTokenAccount::new(&mut self.svm, &admin, &self.mint).owner(dueno).send().unwrap();
        if saldo > 0 {
            MintTo::new(&mut self.svm, &admin, &self.mint, &cuenta, saldo).send().unwrap();
        }
        cuenta
    }

    fn admin_ix(&self, data: Vec<u8>, admin: &Pubkey) -> Instruction {
        Instruction {
            program_id: PROGRAMA,
            accounts: cuentas::Administrar { config: config_pda(), admin: *admin }.to_account_metas(None),
            data,
        }
    }

    fn como_admin(&mut self, data: Vec<u8>) -> Result<(), String> {
        let admin = self.admin.insecure_clone();
        let ix = self.admin_ix(data, &admin.pubkey());
        enviar(&mut self.svm, &[ix], &admin, &[])
    }
}

// ───────────── Inicialización ─────────────

#[test]
fn inicializar_guarda_la_configuracion() {
    let e = Entorno::nuevo();
    let config: Config = leer(&e.svm, &config_pda());
    assert_eq!(config.admin, e.admin.pubkey());
    assert_eq!(config.operador, e.operador.pubkey());
    assert_eq!(config.tesoreria, e.tesoreria);
    assert_eq!(config.mint, e.mint);
    assert_eq!(config.comision_bps, COMISION);
    assert!(!config.pausado);
    assert_eq!(config.dominio, DOMINIO);
}

#[test]
fn solo_la_autoridad_del_programa_puede_inicializar() {
    let mut e = Entorno::sin_inicializar();
    let intruso = Keypair::new();
    e.svm.airdrop(&intruso.pubkey(), 1_000_000_000).unwrap();
    let ix = e.ix_inicializar(&intruso.pubkey());
    esperar_error(enviar(&mut e.svm, &[ix], &intruso, &[]), "NoAutorizado");
}

#[test]
fn no_se_puede_inicializar_dos_veces() {
    let mut e = Entorno::nuevo();
    let admin = e.admin.insecure_clone();
    let ix = e.ix_inicializar(&admin.pubkey());
    esperar_error(enviar(&mut e.svm, &[ix], &admin, &[]), "already in use");
}

#[test]
fn inicializar_rechaza_comision_sobre_el_maximo() {
    let mut e = Entorno::sin_inicializar();
    let mut ix = e.ix_inicializar(&e.admin.pubkey());
    ix.data = ix::Inicializar {
        operador: e.operador.pubkey(),
        tesoreria: e.tesoreria,
        comision_bps: 3_001,
        dominio: DOMINIO,
    }
    .data();
    let admin = e.admin.insecure_clone();
    esperar_error(enviar(&mut e.svm, &[ix], &admin, &[]), "ComisionInvalida");
}

// ───────────── Pago ─────────────

#[test]
fn paga_y_reparte_95_5_sin_que_el_comprador_tenga_sol() {
    let mut e = Entorno::nuevo();
    let inicial = saldo(&e.svm, &e.comprador_token);
    assert_eq!(e.svm.get_balance(&e.comprador.pubkey()).unwrap_or(0), 0, "el comprador no tiene SOL");

    let orden = e.orden(MONTO);
    e.pagar(&orden).unwrap();

    assert_eq!(saldo(&e.svm, &e.creador_token), 95_000_000);
    assert_eq!(saldo(&e.svm, &e.tesoreria_token), 5_000_000);
    assert_eq!(saldo(&e.svm, &e.comprador_token), inicial - MONTO);
    let registro: RegistroOrden = leer(&e.svm, &registro_pda(&orden.order_id));
    assert_eq!(registro.estado, EstadoOrden::Pagada);
}

#[test]
fn el_reparto_cuadra_con_montos_y_comisiones_distintos() {
    for (monto, comision) in [(1u64, 500u16), (3, 3_000), (999_999, 1), (10_000_000_000, 0), (123_456_789, 3_000)] {
        let mut e = Entorno::nuevo();
        e.como_admin(ix::SetComision { nueva: comision }.data()).unwrap();
        let mut orden = e.orden(monto);
        orden.comision_bps = comision;
        e.pagar(&orden).unwrap();
        let plataforma = (u128::from(monto) * u128::from(comision) / 10_000) as u64;
        assert_eq!(saldo(&e.svm, &e.tesoreria_token), plataforma, "monto {monto} comisión {comision}");
        assert_eq!(saldo(&e.svm, &e.creador_token), monto - plataforma, "monto {monto} comisión {comision}");
    }
}

#[test]
fn no_se_puede_pagar_dos_veces() {
    let mut e = Entorno::nuevo();
    let orden = e.orden(MONTO);
    e.pagar(&orden).unwrap();
    esperar_error(e.pagar(&orden), "already in use");
    assert_eq!(saldo(&e.svm, &e.creador_token), 95_000_000, "no se cobró la segunda vez");
}

#[test]
fn rechaza_firma_de_otra_clave() {
    let mut e = Entorno::nuevo();
    let orden = e.orden(MONTO);
    let intruso = Keypair::new();
    let firma = e.ix_firma(&intruso, &orden);
    let pago = e.ix_pagar(&orden, &e.comprador.pubkey(), e.creador_token, e.tesoreria_token);
    esperar_error(e.pagar_con(firma, pago), "FirmaInvalida");
}

#[test]
fn rechaza_una_orden_alterada() {
    let mut e = Entorno::nuevo();
    let orden = e.orden(MONTO);
    let firma = e.ix_firma(&e.operador, &orden);

    let mut barata = orden.clone();
    barata.monto = 1;
    let pago = e.ix_pagar(&barata, &e.comprador.pubkey(), e.creador_token, e.tesoreria_token);
    esperar_error(e.pagar_con(firma.clone(), pago), "FirmaInvalida");

    let mut larga = orden.clone();
    larga.expira_en += 86_400;
    let pago = e.ix_pagar(&larga, &e.comprador.pubkey(), e.creador_token, e.tesoreria_token);
    esperar_error(e.pagar_con(firma, pago), "FirmaInvalida");
}

#[test]
fn rechaza_el_pago_sin_la_instruccion_de_firma() {
    let mut e = Entorno::nuevo();
    let orden = e.orden(MONTO);
    let pago = e.ix_pagar(&orden, &e.comprador.pubkey(), e.creador_token, e.tesoreria_token);
    let pagador = e.pagador.insecure_clone();
    let comprador = e.comprador.insecure_clone();
    esperar_error(enviar(&mut e.svm, &[pago], &pagador, &[&comprador]), "FirmaAusente");
}

#[test]
fn rechaza_una_firma_valida_pero_de_otro_dominio() {
    let mut e = Entorno::nuevo();
    let orden = e.orden(MONTO);
    let mensaje = mensaje_orden(&PROGRAMA, &[7; 32], &orden); // otro despliegue
    let firma: [u8; 64] = e.operador.sign_message(&mensaje).as_ref().try_into().unwrap();
    let ix_firma = solana_ed25519_program::new_ed25519_instruction_with_signature(
        &mensaje,
        &firma,
        &e.operador.pubkey().to_bytes(),
    );
    let pago = e.ix_pagar(&orden, &e.comprador.pubkey(), e.creador_token, e.tesoreria_token);
    esperar_error(e.pagar_con(ix_firma, pago), "FirmaInvalida");
}

#[test]
fn solo_el_comprador_puede_pagar() {
    let mut e = Entorno::nuevo();
    let orden = e.orden(MONTO);
    let intruso = Keypair::new();
    let firma = e.ix_firma(&e.operador, &orden);
    let pagador = e.pagador.insecure_clone();

    // No puede gastar los tokens del comprador: la cuenta no es suya.
    let pago = e.ix_pagar(&orden, &intruso.pubkey(), e.creador_token, e.tesoreria_token);
    esperar_error(enviar(&mut e.svm, &[firma.clone(), pago], &pagador, &[&intruso]), "ConstraintTokenOwner");

    // Ni pagar con su propia cuenta una orden firmada para otro comprador.
    let cuenta_intruso = e.cuenta_de(&intruso.pubkey(), MONTO);
    let pago = e.ix_pagar_desde(&orden, &intruso.pubkey(), cuenta_intruso, e.creador_token, e.tesoreria_token);
    esperar_error(enviar(&mut e.svm, &[firma, pago], &pagador, &[&intruso]), "CompradorInvalido");
}

#[test]
fn rechaza_una_orden_caducada() {
    let mut e = Entorno::nuevo();
    let orden = e.orden(MONTO);
    let mut reloj = e.svm.get_sysvar::<Clock>();
    reloj.unix_timestamp = orden.expira_en;
    e.svm.set_sysvar(&reloj);
    esperar_error(e.pagar(&orden), "OrdenExpirada");
}

#[test]
fn funciona_justo_antes_de_caducar() {
    let mut e = Entorno::nuevo();
    let orden = e.orden(MONTO);
    let mut reloj = e.svm.get_sysvar::<Clock>();
    reloj.unix_timestamp = orden.expira_en - 1;
    e.svm.set_sysvar(&reloj);
    e.pagar(&orden).unwrap();
}

#[test]
fn rechaza_si_cambio_la_comision() {
    let mut e = Entorno::nuevo();
    let orden = e.orden(MONTO);
    e.como_admin(ix::SetComision { nueva: 2_000 }.data()).unwrap();
    esperar_error(e.pagar(&orden), "ComisionCambiada");
}

#[test]
fn rechaza_desviar_la_parte_del_creador() {
    let mut e = Entorno::nuevo();
    let orden = e.orden(MONTO);
    let firma = e.ix_firma(&e.operador, &orden);

    // A otra cuenta: no pertenece al creador de la orden.
    let atacante = Pubkey::new_unique();
    let cuenta_atacante = e.cuenta_de(&atacante, 0);
    let pago = e.ix_pagar(&orden, &e.comprador.pubkey(), cuenta_atacante, e.tesoreria_token);
    esperar_error(e.pagar_con(firma.clone(), pago), "CreadorInvalido");

    // A la misma cuenta de la tesorería: Anchor rechaza cuentas mutables duplicadas.
    let pago = e.ix_pagar(&orden, &e.comprador.pubkey(), e.tesoreria_token, e.tesoreria_token);
    esperar_error(e.pagar_con(firma, pago), "ConstraintDuplicateMutableAccount");
    assert_eq!(saldo(&e.svm, &cuenta_atacante), 0);
}

#[test]
fn rechaza_desviar_la_comision_a_una_tesoreria_ajena() {
    let mut e = Entorno::nuevo();
    let orden = e.orden(MONTO);
    let firma = e.ix_firma(&e.operador, &orden);
    let atacante = Pubkey::new_unique();
    let cuenta_atacante = e.cuenta_de(&atacante, 0);
    let pago = e.ix_pagar(&orden, &e.comprador.pubkey(), e.creador_token, cuenta_atacante);
    esperar_error(e.pagar_con(firma, pago), "TesoreriaInvalida");
    assert_eq!(saldo(&e.svm, &cuenta_atacante), 0);
}

#[test]
fn rechaza_monto_cero() {
    let mut e = Entorno::nuevo();
    let orden = e.orden(0);
    esperar_error(e.pagar(&orden), "MontoInvalido");
}

#[test]
fn en_pausa_no_se_paga_y_al_reanudar_si() {
    let mut e = Entorno::nuevo();
    let orden = e.orden(MONTO);
    e.como_admin(ix::Pausar {}.data()).unwrap();
    esperar_error(e.pagar(&orden), "Pausado");
    e.como_admin(ix::Reanudar {}.data()).unwrap();
    e.pagar(&orden).unwrap();
}

#[test]
fn una_firma_del_operador_anterior_deja_de_valer() {
    let mut e = Entorno::nuevo();
    let orden = e.orden(MONTO);
    let nuevo = Keypair::new();
    e.como_admin(ix::SetOperador { nuevo: nuevo.pubkey() }.data()).unwrap();
    esperar_error(e.pagar(&orden), "FirmaInvalida");
}

// ───────────── Cancelación ─────────────

#[test]
fn el_operador_cancela_y_la_orden_ya_no_se_paga() {
    let mut e = Entorno::nuevo();
    let orden = e.orden(MONTO);
    let operador = e.operador.insecure_clone();
    let cancelar = Instruction {
        program_id: PROGRAMA,
        accounts: cuentas::CancelarOrden {
            config: config_pda(),
            registro: registro_pda(&orden.order_id),
            operador: operador.pubkey(),
            system_program: system_program::ID,
        }
        .to_account_metas(None),
        data: ix::CancelarOrden { order_id: orden.order_id }.data(),
    };
    enviar(&mut e.svm, &[cancelar], &operador, &[]).unwrap();
    let registro: RegistroOrden = leer(&e.svm, &registro_pda(&orden.order_id));
    assert_eq!(registro.estado, EstadoOrden::Cancelada);
    esperar_error(e.pagar(&orden), "already in use");
}

#[test]
fn solo_el_operador_puede_cancelar() {
    let mut e = Entorno::nuevo();
    let orden = e.orden(MONTO);
    let intruso = Keypair::new();
    e.svm.airdrop(&intruso.pubkey(), 1_000_000_000).unwrap();
    let cancelar = Instruction {
        program_id: PROGRAMA,
        accounts: cuentas::CancelarOrden {
            config: config_pda(),
            registro: registro_pda(&orden.order_id),
            operador: intruso.pubkey(),
            system_program: system_program::ID,
        }
        .to_account_metas(None),
        data: ix::CancelarOrden { order_id: orden.order_id }.data(),
    };
    esperar_error(enviar(&mut e.svm, &[cancelar], &intruso, &[]), "NoAutorizado");
}

// ───────────── Administración ─────────────

#[test]
fn las_funciones_de_admin_solo_las_llama_el_admin() {
    let mut e = Entorno::nuevo();
    let intruso = Keypair::new();
    e.svm.airdrop(&intruso.pubkey(), 1_000_000_000).unwrap();
    let llamadas = [
        ix::SetOperador { nuevo: intruso.pubkey() }.data(),
        ix::SetTesoreria { nueva: intruso.pubkey() }.data(),
        ix::SetComision { nueva: 0 }.data(),
        ix::Pausar {}.data(),
        ix::Reanudar {}.data(),
        ix::ProponerAdmin { nuevo: intruso.pubkey() }.data(),
    ];
    for data in llamadas {
        let ix = e.admin_ix(data, &intruso.pubkey());
        esperar_error(enviar(&mut e.svm, &[ix], &intruso, &[]), "NoAutorizado");
    }
}

#[test]
fn la_comision_no_puede_superar_el_maximo() {
    let mut e = Entorno::nuevo();
    esperar_error(e.como_admin(ix::SetComision { nueva: 3_001 }.data()), "ComisionInvalida");
    e.como_admin(ix::SetComision { nueva: 3_000 }.data()).unwrap();
}

#[test]
fn cambio_de_admin_en_dos_pasos() {
    let mut e = Entorno::nuevo();
    let nuevo = Keypair::new();
    e.svm.airdrop(&nuevo.pubkey(), 1_000_000_000).unwrap();
    let aceptar = Instruction {
        program_id: PROGRAMA,
        accounts: cuentas::AceptarAdmin { config: config_pda(), nuevo_admin: nuevo.pubkey() }.to_account_metas(None),
        data: ix::AceptarAdmin {}.data(),
    };

    // Sin propuesta, aceptar falla.
    esperar_error(enviar(&mut e.svm, &[aceptar.clone()], &nuevo, &[]), "NoAutorizado");

    e.como_admin(ix::ProponerAdmin { nuevo: nuevo.pubkey() }.data()).unwrap();
    let config: Config = leer(&e.svm, &config_pda());
    assert_eq!(config.admin, e.admin.pubkey(), "hasta aceptar, el admin sigue siendo el anterior");

    enviar(&mut e.svm, &[aceptar], &nuevo, &[]).unwrap();
    let config: Config = leer(&e.svm, &config_pda());
    assert_eq!(config.admin, nuevo.pubkey());
    assert_eq!(config.admin_pendiente, None);
    // El admin anterior ya no puede administrar.
    esperar_error(e.como_admin(ix::Pausar {}.data()), "NoAutorizado");
}

// ───────────── Compatibilidad con el cliente JavaScript ─────────────

/// Vector generado con solana/cliente/orden.mjs (ver vector.test.mjs): el programa y el cliente producen
/// exactamente los mismos bytes para el mensaje, la firma y los datos de pagar_orden.
#[test]
fn vector_cliente_js() {
    let hex = |s: &str| (0..s.len()).step_by(2).map(|i| u8::from_str_radix(&s[i..i + 2], 16).unwrap()).collect::<Vec<u8>>();
    let orden = Orden {
        order_id: core::array::from_fn(|i| i as u8),
        comprador: Pubkey::new_from_array([1; 32]),
        creador: Pubkey::new_from_array([2; 32]),
        monto: 100_000_000,
        comision_bps: 500,
        expira_en: 2_000_000_000,
    };
    let mensaje = mensaje_orden(&PROGRAMA, &DOMINIO, &orden);
    assert_eq!(mensaje, hex("5061676f41746f6d69636f4d584e423a76310fb6ef057a98fcf25d10b8160f0318d66061ab3828c50e1216debf28fc417cf52a2a2a2a2a2a2a2a2a2a2a2a2a2a2a2a2a2a2a2a2a2a2a2a2a2a2a2a2a2a2a2a000102030405060708090a0b0c0d0e0f0101010101010101010101010101010101010101010101010101010101010101020202020202020202020202020202020202020202020202020202020202020200e1f50500000000f4010094357700000000"));

    // Semilla de pruebas pública. NUNCA usarla con fondos reales.
    let operador = Keypair::new_from_array([1; 32]);
    assert_eq!(operador.sign_message(&mensaje).as_ref(), hex("86178d3ce583f198a3fa6f9d759abb2f566efa4e1da160b7a5cde863b99a7dcae9e0e03954f4997f1f8d7f5b6a806251c78ebb7d622bbdf0e9542377251f2207").as_slice());

    // La instrucción Ed25519 que arma el cliente (Ed25519Program.createInstructionWithPublicKey) se lee bien.
    let datos_ed25519 = hex("01003000ffff1000ffff7000b400ffff8a88e3dd7409f195fd52db2d3cba5d72ca6709bf1d94121bf3748801b40f6f5c86178d3ce583f198a3fa6f9d759abb2f566efa4e1da160b7a5cde863b99a7dcae9e0e03954f4997f1f8d7f5b6a806251c78ebb7d622bbdf0e9542377251f22075061676f41746f6d69636f4d584e423a76310fb6ef057a98fcf25d10b8160f0318d66061ab3828c50e1216debf28fc417cf52a2a2a2a2a2a2a2a2a2a2a2a2a2a2a2a2a2a2a2a2a2a2a2a2a2a2a2a2a2a2a2a000102030405060708090a0b0c0d0e0f0101010101010101010101010101010101010101010101010101010101010101020202020202020202020202020202020202020202020202020202020202020200e1f50500000000f4010094357700000000");
    let (clave, leido) = pago_atomico_mxnb::mensaje::extraer_firma_ed25519(&datos_ed25519).unwrap();
    assert_eq!(clave, operador.pubkey().to_bytes());
    assert_eq!(leido, mensaje.as_slice());

    assert_eq!(ix::PagarOrden { orden }.data(), hex("8592496ad2a70f26000102030405060708090a0b0c0d0e0f0101010101010101010101010101010101010101010101010101010101010101020202020202020202020202020202020202020202020202020202020202020200e1f50500000000f4010094357700000000"));
}
