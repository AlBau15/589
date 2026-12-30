// SPDX-License-Identifier: MIT
pragma solidity ^0.8.24;

import {IERC20} from "@openzeppelin/contracts/token/ERC20/IERC20.sol";
import {SafeERC20} from "@openzeppelin/contracts/token/ERC20/utils/SafeERC20.sol";
import {Ownable} from "@openzeppelin/contracts/access/Ownable.sol";
import {Ownable2Step} from "@openzeppelin/contracts/access/Ownable2Step.sol";
import {Pausable} from "@openzeppelin/contracts/utils/Pausable.sol";
import {ReentrancyGuard} from "@openzeppelin/contracts/utils/ReentrancyGuard.sol";
import {EIP712} from "@openzeppelin/contracts/utils/cryptography/EIP712.sol";
import {ECDSA} from "@openzeppelin/contracts/utils/cryptography/ECDSA.sol";

/// @title Compra segura en MXNB: el pago se aparta hasta la entrega (Arbitrum)
/// @notice El comprador aparta el pago y el vendedor cobra cuando el comprador confirma o termina el plazo de revisión.
///         El dinero de una compra solo puede ir a su vendedor (menos la comisión) o regresar a su comprador.
/// @dev Este contrato SÍ retiene fondos de usuarios, a diferencia de PagoAtomicoMXNB.
///      La pausa solo impide compras nuevas: nadie puede congelar las salidas de una compra ya pagada.
contract CompraSeguraMXNB is Ownable2Step, Pausable, ReentrancyGuard, EIP712 {
    using SafeERC20 for IERC20;

    uint16 public constant BPS = 10_000;

    /// @notice Comisión máxima de la plataforma (10 %).
    uint16 public constant COMISION_MAXIMA_BPS = 1_000;

    /// @notice Tope del plazo de envío que puede fijar la orden firmada.
    uint64 public constant PLAZO_MAXIMO_ENVIO = 15 days;

    /// @notice Días que tiene el comprador para reportar un problema desde que se registra la entrega.
    uint64 public constant PLAZO_REVISION = 3 days;

    /// @notice Pasado este plazo desde el pago, una compra sin entregar o sin resolver regresa al comprador.
    uint64 public constant PLAZO_TOTAL = 45 days;

    /// @notice Tiempo mínimo que tiene el árbitro para resolver, aunque el reporte llegue al final del plazo total.
    uint64 public constant PLAZO_MINIMO_DISPUTA = 15 days;

    bytes32 public constant ORDEN_TYPEHASH = keccak256(
        "Orden(bytes16 compraId,address comprador,address vendedor,uint128 monto,uint16 comisionBps,uint64 limiteEnvio,uint64 expiraEn)"
    );

    /// @notice Orden que firma el operador fuera de la cadena (EIP-712).
    struct Orden {
        bytes16 compraId;
        address comprador; // única dirección que puede pagarla
        address vendedor;
        uint128 monto; // en unidades mínimas de MXNB (6 decimales)
        uint16 comisionBps; // debe coincidir con la comisión vigente al pagar
        uint64 limiteEnvio; // timestamp límite para enviar; el backend descuenta fines de semana y feriados
        uint64 expiraEn; // timestamp a partir del cual ya no se puede pagar
    }

    enum Estado {
        Inexistente,
        Apartada,
        Enviada,
        Entregada,
        EnDisputa,
        Pagada,
        Devuelta
    }

    struct Compra {
        address comprador;
        Estado estado;
        uint64 limite; // fin del plazo que corre: envío, total o revisión, según el estado
        address vendedor;
        uint16 comisionBps;
        uint64 limiteTotal;
        uint128 monto;
    }

    IERC20 public immutable mxnb;
    address public tesoreria;
    address public operador;
    address public arbitro;
    uint16 public comisionBps;

    /// @notice Suma de los pagos apartados que aún no salen del contrato.
    uint256 public totalApartado;

    /// @notice Comisiones ganadas que la tesorería todavía no retira.
    uint256 public comisionesPorRetirar;

    mapping(bytes16 => Compra) private _compras;

    event PagoApartado(
        bytes16 indexed compraId,
        address indexed comprador,
        address indexed vendedor,
        uint256 monto,
        uint16 comisionBps,
        uint64 limiteEnvio
    );
    event EnvioRegistrado(bytes16 indexed compraId);
    event EntregaRegistrada(bytes16 indexed compraId, uint64 revisionHasta);
    event ProblemaReportado(bytes16 indexed compraId, uint64 limiteResolucion);
    event VendedorPagado(
        bytes16 indexed compraId, address indexed vendedor, uint256 montoVendedor, uint256 montoPlataforma
    );
    event CompradorReembolsado(bytes16 indexed compraId, address indexed comprador, uint256 monto);
    event ComisionesRetiradas(address indexed tesoreria, uint256 monto);
    event TesoreriaActualizada(address tesoreria);
    event OperadorActualizado(address operador);
    event ArbitroActualizado(address arbitro);
    event ComisionActualizada(uint16 comisionBps);
    event TokensRescatados(address indexed token, address indexed destino, uint256 monto);

    error NoAutorizado();
    error DireccionInvalida();
    error ComisionInvalida();
    error ComisionCambiada();
    error MontoInvalido();
    error MontoRecibidoIncorrecto();
    error PlazoInvalido();
    error FirmaInvalida();
    error OrdenExpirada();
    error CompraYaExiste();
    error EstadoInvalido();
    error PlazoVigente();
    error PlazoVencido();
    error SaldoApartado();
    error RenunciaDeshabilitada();

    constructor(
        IERC20 mxnb_,
        address tesoreria_,
        address operador_,
        address arbitro_,
        uint16 comisionBps_,
        address owner_
    ) Ownable(owner_) EIP712("CompraSeguraMXNB", "1") {
        if (address(mxnb_) == address(0)) revert DireccionInvalida();
        mxnb = mxnb_;
        _setTesoreria(tesoreria_);
        _setOperador(operador_);
        _setArbitro(arbitro_);
        _setComisionBps(comisionBps_);
    }

    // ───────────── Comprador ─────────────

    /// @notice Aparta el pago de una orden firmada por el operador. Requiere `approve` previo de `orden.monto`.
    function apartarPago(Orden calldata orden, bytes calldata firma) external nonReentrant whenNotPaused {
        if (msg.sender != orden.comprador) revert NoAutorizado();
        if (block.timestamp >= orden.expiraEn) revert OrdenExpirada();
        if (_compras[orden.compraId].estado != Estado.Inexistente) revert CompraYaExiste();
        if (orden.monto == 0) revert MontoInvalido();
        if (orden.vendedor == address(0) || orden.vendedor == orden.comprador || orden.vendedor == address(this)) {
            revert DireccionInvalida();
        }
        if (orden.comisionBps != comisionBps) revert ComisionCambiada();
        if (orden.limiteEnvio <= block.timestamp || orden.limiteEnvio > block.timestamp + PLAZO_MAXIMO_ENVIO) {
            revert PlazoInvalido();
        }
        (address firmante, ECDSA.RecoverError error_,) = ECDSA.tryRecover(hashOrden(orden), firma);
        if (error_ != ECDSA.RecoverError.NoError || firmante != operador) revert FirmaInvalida();

        _compras[orden.compraId] = Compra({
            comprador: msg.sender,
            estado: Estado.Apartada,
            limite: orden.limiteEnvio,
            vendedor: orden.vendedor,
            comisionBps: orden.comisionBps,
            limiteTotal: uint64(block.timestamp) + PLAZO_TOTAL,
            monto: orden.monto
        });
        totalApartado += orden.monto;

        // Si el token descontara algo al moverse, faltaría dinero para las demás compras.
        uint256 saldoPrevio = mxnb.balanceOf(address(this));
        mxnb.safeTransferFrom(msg.sender, address(this), orden.monto);
        if (mxnb.balanceOf(address(this)) - saldoPrevio != orden.monto) revert MontoRecibidoIncorrecto();

        emit PagoApartado(orden.compraId, msg.sender, orden.vendedor, orden.monto, orden.comisionBps, orden.limiteEnvio);
    }

    /// @notice El comprador confirma que recibió lo que pidió y se paga al vendedor. No se puede deshacer.
    function confirmarRecepcion(bytes16 compraId) external nonReentrant {
        Compra storage compra = _activa(compraId);
        if (msg.sender != compra.comprador) revert NoAutorizado();
        _pagarVendedor(compraId, compra);
    }

    /// @notice El comprador reporta un problema (no llegó, llegó roto o distinto). El dinero sigue apartado.
    function reportarProblema(bytes16 compraId) external {
        Compra storage compra = _activa(compraId);
        if (msg.sender != compra.comprador) revert NoAutorizado();
        if (compra.estado == Estado.Entregada) {
            if (block.timestamp >= compra.limite) revert PlazoVencido();
        } else if (compra.estado != Estado.Enviada) {
            revert EstadoInvalido();
        }
        // Sin este mínimo, el comprador podría reportar el último día y cobrar antes de que alguien revise.
        uint64 minimo = uint64(block.timestamp) + PLAZO_MINIMO_DISPUTA;
        uint64 limite = compra.limiteTotal > minimo ? compra.limiteTotal : minimo;
        compra.estado = Estado.EnDisputa;
        compra.limite = limite;
        emit ProblemaReportado(compraId, limite);
    }

    // ───────────── Vendedor ─────────────

    /// @notice El vendedor devuelve todo el dinero, por ejemplo si acepta cancelar la venta.
    function devolverPago(bytes16 compraId) external nonReentrant {
        Compra storage compra = _activa(compraId);
        if (msg.sender != compra.vendedor) revert NoAutorizado();
        _reembolsar(compraId, compra);
    }

    // ───────────── Plazos: cualquiera puede ejecutarlos ─────────────

    /// @notice Paga al vendedor si terminó el plazo de revisión y el comprador no reportó nada.
    function liberarPorPlazo(bytes16 compraId) external nonReentrant {
        Compra storage compra = _compras[compraId];
        if (compra.estado != Estado.Entregada) revert EstadoInvalido();
        if (block.timestamp < compra.limite) revert PlazoVigente();
        _pagarVendedor(compraId, compra);
    }

    /// @notice Regresa el dinero al comprador si el vendedor no envió a tiempo, o si la entrega o la disputa
    ///         siguen sin resolverse al terminar su plazo.
    function reembolsarPorPlazo(bytes16 compraId) external nonReentrant {
        Compra storage compra = _activa(compraId);
        if (compra.estado == Estado.Entregada) revert EstadoInvalido();
        if (block.timestamp < compra.limite) revert PlazoVigente();
        _reembolsar(compraId, compra);
    }

    // ───────────── Operador y árbitro ─────────────

    /// @notice Registra que el vendedor envió el paquete. El backend debe comprobar antes la guía.
    function registrarEnvio(bytes16 compraId) external {
        if (msg.sender != operador) revert NoAutorizado();
        Compra storage compra = _compras[compraId];
        if (compra.estado != Estado.Apartada) revert EstadoInvalido();
        if (block.timestamp >= compra.limite) revert PlazoVencido();
        compra.estado = Estado.Enviada;
        compra.limite = compra.limiteTotal;
        emit EnvioRegistrado(compraId);
    }

    /// @notice Registra la entrega y abre el plazo de revisión del comprador.
    function registrarEntrega(bytes16 compraId) external {
        if (msg.sender != operador) revert NoAutorizado();
        Compra storage compra = _compras[compraId];
        if (compra.estado != Estado.Enviada) revert EstadoInvalido();
        if (block.timestamp >= compra.limite) revert PlazoVencido();
        uint64 revisionHasta = uint64(block.timestamp) + PLAZO_REVISION;
        compra.estado = Estado.Entregada;
        compra.limite = revisionHasta;
        emit EntregaRegistrada(compraId, revisionHasta);
    }

    /// @notice El árbitro decide una disputa: o cobra el vendedor o se reembolsa al comprador.
    function resolverDisputa(bytes16 compraId, bool aFavorDelComprador) external nonReentrant {
        if (msg.sender != arbitro) revert NoAutorizado();
        Compra storage compra = _compras[compraId];
        if (compra.estado != Estado.EnDisputa) revert EstadoInvalido();
        if (aFavorDelComprador) _reembolsar(compraId, compra);
        else _pagarVendedor(compraId, compra);
    }

    /// @notice Envía a la tesorería las comisiones ganadas. Va aparte para que un problema con la tesorería
    ///         nunca impida pagar a un vendedor.
    function retirarComisiones() external nonReentrant {
        uint256 monto = comisionesPorRetirar;
        if (monto == 0) revert MontoInvalido();
        comisionesPorRetirar = 0;
        mxnb.safeTransfer(tesoreria, monto);
        emit ComisionesRetiradas(tesoreria, monto);
    }

    // ───────────── Consultas ─────────────

    function compras(bytes16 compraId) external view returns (Compra memory) {
        return _compras[compraId];
    }

    /// @notice Digest EIP-712 que firma el operador.
    function hashOrden(Orden calldata orden) public view returns (bytes32) {
        return _hashTypedDataV4(
            keccak256(
                abi.encode(
                    ORDEN_TYPEHASH,
                    orden.compraId,
                    orden.comprador,
                    orden.vendedor,
                    orden.monto,
                    orden.comisionBps,
                    orden.limiteEnvio,
                    orden.expiraEn
                )
            )
        );
    }

    // ───────────── Internas ─────────────

    /// @dev Devuelve la compra solo si su dinero sigue apartado.
    function _activa(bytes16 compraId) private view returns (Compra storage compra) {
        compra = _compras[compraId];
        Estado estado = compra.estado;
        if (estado == Estado.Inexistente || estado == Estado.Pagada || estado == Estado.Devuelta) {
            revert EstadoInvalido();
        }
    }

    function _pagarVendedor(bytes16 compraId, Compra storage compra) private {
        uint256 monto = compra.monto;
        uint256 montoPlataforma = (monto * compra.comisionBps) / BPS;
        uint256 montoVendedor = monto - montoPlataforma;
        address vendedor = compra.vendedor;

        compra.estado = Estado.Pagada;
        totalApartado -= monto;
        comisionesPorRetirar += montoPlataforma;

        mxnb.safeTransfer(vendedor, montoVendedor);
        emit VendedorPagado(compraId, vendedor, montoVendedor, montoPlataforma);
    }

    function _reembolsar(bytes16 compraId, Compra storage compra) private {
        uint256 monto = compra.monto;
        address comprador = compra.comprador;

        compra.estado = Estado.Devuelta;
        totalApartado -= monto;

        mxnb.safeTransfer(comprador, monto);
        emit CompradorReembolsado(compraId, comprador, monto);
    }

    // ───────────── Administración (owner, idealmente un multisig) ─────────────

    function setTesoreria(address nueva) external onlyOwner {
        _setTesoreria(nueva);
    }

    /// @dev Cambiar el operador invalida las órdenes que firmó el anterior y siguen sin pagarse.
    function setOperador(address nuevo) external onlyOwner {
        _setOperador(nuevo);
    }

    function setArbitro(address nuevo) external onlyOwner {
        _setArbitro(nuevo);
    }

    /// @dev Las compras ya pagadas conservan la comisión con la que se firmaron.
    function setComisionBps(uint16 nueva) external onlyOwner {
        _setComisionBps(nueva);
    }

    /// @notice Impide compras nuevas. Las compras en curso siguen su camino.
    function pausar() external onlyOwner {
        _pause();
    }

    function reanudar() external onlyOwner {
        _unpause();
    }

    /// @notice Recupera tokens enviados por error. Nunca toca los pagos apartados ni las comisiones.
    function rescatarTokens(IERC20 token, address destino, uint256 monto) external nonReentrant onlyOwner {
        if (destino == address(0)) revert DireccionInvalida();
        token.safeTransfer(destino, monto);
        if (mxnb.balanceOf(address(this)) < totalApartado + comisionesPorRetirar) revert SaldoApartado();
        emit TokensRescatados(address(token), destino, monto);
    }

    /// @notice Deshabilitado: sin owner nadie podría sustituir a un operador o árbitro comprometido.
    function renounceOwnership() public view override onlyOwner {
        revert RenunciaDeshabilitada();
    }

    function _setTesoreria(address nueva) private {
        if (nueva == address(0) || nueva == address(this)) revert DireccionInvalida();
        tesoreria = nueva;
        emit TesoreriaActualizada(nueva);
    }

    /// @dev Operador y árbitro deben ser distintos: la clave del backend no debe poder decidir disputas.
    function _setOperador(address nuevo) private {
        if (nuevo == address(0) || nuevo == arbitro) revert DireccionInvalida();
        operador = nuevo;
        emit OperadorActualizado(nuevo);
    }

    function _setArbitro(address nuevo) private {
        if (nuevo == address(0) || nuevo == operador) revert DireccionInvalida();
        arbitro = nuevo;
        emit ArbitroActualizado(nuevo);
    }

    function _setComisionBps(uint16 nueva) private {
        if (nueva > COMISION_MAXIMA_BPS) revert ComisionInvalida();
        comisionBps = nueva;
        emit ComisionActualizada(nueva);
    }
}
