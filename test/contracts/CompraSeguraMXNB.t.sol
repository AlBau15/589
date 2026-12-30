// SPDX-License-Identifier: MIT
pragma solidity ^0.8.24;

import {Test} from "forge-std/Test.sol";
import {IERC20} from "@openzeppelin/contracts/token/ERC20/IERC20.sol";
import {ERC20} from "@openzeppelin/contracts/token/ERC20/ERC20.sol";
import {Ownable} from "@openzeppelin/contracts/access/Ownable.sol";
import {Pausable} from "@openzeppelin/contracts/utils/Pausable.sol";
import {ReentrancyGuard} from "@openzeppelin/contracts/utils/ReentrancyGuard.sol";
import {CompraSeguraMXNB as CS} from "../../contracts/CompraSeguraMXNB.sol";

/// @dev Token de 6 decimales con lista negra, cobro al mover y aviso al destinatario, para simular ataques.
contract TokenPrueba is ERC20 {
    mapping(address => bool) public bloqueado;
    uint256 public descuento;
    address public avisarA;

    constructor() ERC20("MXNB prueba", "MXNB") {}

    function mint(address a, uint256 m) external {
        _mint(a, m);
    }

    function bloquear(address a, bool si) external {
        bloqueado[a] = si;
    }

    function setDescuento(uint256 d) external {
        descuento = d;
    }

    function setAvisarA(address a) external {
        avisarA = a;
    }

    function _update(address de, address a, uint256 m) internal override {
        require(!bloqueado[de] && !bloqueado[a], "bloqueado");
        super._update(de, a, m);
        if (descuento > 0 && de != address(0) && a != address(0)) super._update(a, address(0xdead), descuento);
        if (a == avisarA && a != address(0)) VendedorReentrante(a).alCobrar();
    }
}

/// @dev Vendedor que intenta cobrar o devolver otra compra mientras recibe el pago de la primera.
contract VendedorReentrante {
    CS internal immutable cs;
    bytes16 internal immutable otra;

    constructor(CS cs_, bytes16 otra_) {
        (cs, otra) = (cs_, otra_);
    }

    function alCobrar() external {
        cs.devolverPago(otra);
    }
}

abstract contract BaseCompra is Test {
    TokenPrueba internal token;
    CS internal cs;
    address internal owner = makeAddr("owner");
    address internal tesoreria = makeAddr("tesoreria");
    address internal arbitro = makeAddr("arbitro");
    address internal comprador = makeAddr("comprador");
    address internal vendedor = makeAddr("vendedor");
    address internal cualquiera = makeAddr("cualquiera");
    address internal operador;
    uint256 internal pk;
    uint128 internal constant MONTO = 3_000e6;
    bytes16 internal constant ID = "celular";

    function _desplegar() internal {
        vm.warp(1_800_000_000);
        (operador, pk) = makeAddrAndKey("operador");
        token = new TokenPrueba();
        cs = new CS(IERC20(address(token)), tesoreria, operador, arbitro, 500, owner);
        token.mint(comprador, 1e24);
        vm.prank(comprador);
        token.approve(address(cs), type(uint256).max);
    }

    function _orden(bytes16 id) internal view returns (CS.Orden memory) {
        return CS.Orden({
            compraId: id,
            comprador: comprador,
            vendedor: vendedor,
            monto: MONTO,
            comisionBps: cs.comisionBps(),
            limiteEnvio: uint64(block.timestamp + 5 days),
            expiraEn: uint64(block.timestamp + 900)
        });
    }

    function _firmar(CS.Orden memory o) internal view returns (bytes memory) {
        (uint8 v, bytes32 r, bytes32 s) = vm.sign(pk, cs.hashOrden(o));
        return abi.encodePacked(r, s, v);
    }

    function _apartar(bytes16 id) internal {
        CS.Orden memory o = _orden(id);
        bytes memory f = _firmar(o);
        vm.prank(comprador);
        cs.apartarPago(o, f);
    }

    function _enviar(bytes16 id) internal {
        vm.prank(operador);
        cs.registrarEnvio(id);
    }

    function _entregar(bytes16 id) internal {
        vm.prank(operador);
        cs.registrarEntrega(id);
    }

    function _reportar(bytes16 id) internal {
        vm.prank(comprador);
        cs.reportarProblema(id);
    }

    function _estado(bytes16 id) internal view returns (CS.Estado) {
        return cs.compras(id).estado;
    }
}

contract CompraSeguraMXNBTest is BaseCompra {
    uint256 internal saldoInicial;

    function setUp() public {
        _desplegar();
        saldoInicial = token.balanceOf(comprador);
    }

    function _verificarPagada(bytes16 id) internal view {
        assertEq(uint8(_estado(id)), uint8(CS.Estado.Pagada));
        assertEq(token.balanceOf(vendedor), 2_850e6);
        assertEq(cs.comisionesPorRetirar(), 150e6);
        assertEq(cs.totalApartado(), 0);
    }

    function _verificarDevuelta(bytes16 id) internal view {
        assertEq(uint8(_estado(id)), uint8(CS.Estado.Devuelta));
        assertEq(token.balanceOf(comprador), saldoInicial);
        assertEq(token.balanceOf(vendedor), 0);
        assertEq(token.balanceOf(address(cs)), 0);
        assertEq(cs.totalApartado(), 0);
    }

    // ───────────── Apartar ─────────────

    function test_Apartar_GuardaElDineroSinPagarANadie() public {
        CS.Orden memory o = _orden(ID);
        bytes memory f = _firmar(o);
        vm.expectEmit(address(cs));
        emit CS.PagoApartado(ID, comprador, vendedor, MONTO, 500, o.limiteEnvio);
        vm.prank(comprador);
        cs.apartarPago(o, f);

        assertEq(token.balanceOf(address(cs)), MONTO);
        assertEq(token.balanceOf(vendedor), 0);
        assertEq(cs.totalApartado(), MONTO);
        CS.Compra memory c = cs.compras(ID);
        assertEq(uint8(c.estado), uint8(CS.Estado.Apartada));
        assertEq(c.limite, o.limiteEnvio);
        assertEq(c.limiteTotal, block.timestamp + 45 days);
    }

    function _rechaza(CS.Orden memory o, address quien, bytes4 error_) internal {
        bytes memory f = _firmar(o);
        vm.prank(quien);
        vm.expectRevert(error_);
        cs.apartarPago(o, f);
    }

    function test_Apartar_RechazaDatosInvalidos() public {
        CS.Orden memory o = _orden(ID);
        _rechaza(o, cualquiera, CS.NoAutorizado.selector);
        o.monto = 0;
        _rechaza(o, comprador, CS.MontoInvalido.selector);
        o = _orden(ID);
        o.vendedor = address(0);
        _rechaza(o, comprador, CS.DireccionInvalida.selector);
        o.vendedor = comprador;
        _rechaza(o, comprador, CS.DireccionInvalida.selector);
        o.vendedor = address(cs);
        _rechaza(o, comprador, CS.DireccionInvalida.selector);
        o = _orden(ID);
        o.comisionBps = 499;
        _rechaza(o, comprador, CS.ComisionCambiada.selector);
        o = _orden(ID);
        o.limiteEnvio = uint64(block.timestamp);
        _rechaza(o, comprador, CS.PlazoInvalido.selector);
        o.limiteEnvio = uint64(block.timestamp + 15 days + 1);
        _rechaza(o, comprador, CS.PlazoInvalido.selector);
        o = _orden(ID);
        o.expiraEn = uint64(block.timestamp);
        _rechaza(o, comprador, CS.OrdenExpirada.selector);
    }

    function test_Apartar_RechazaFirmaAjenaOAlterada() public {
        CS.Orden memory o = _orden(ID);
        bytes memory f = _firmar(o);
        o.vendedor = cualquiera;
        vm.prank(comprador);
        vm.expectRevert(CS.FirmaInvalida.selector);
        cs.apartarPago(o, f);

        o = _orden(ID);
        (, uint256 otra) = makeAddrAndKey("impostor");
        (uint8 v, bytes32 r, bytes32 s) = vm.sign(otra, cs.hashOrden(o));
        vm.prank(comprador);
        vm.expectRevert(CS.FirmaInvalida.selector);
        cs.apartarPago(o, abi.encodePacked(r, s, v));

        vm.prank(comprador);
        vm.expectRevert(CS.FirmaInvalida.selector);
        cs.apartarPago(o, hex"1234");
    }

    function test_Apartar_NoSeRepiteNiDespuesDeTerminar() public {
        CS.Orden memory o = _orden(ID);
        _apartar(ID);
        _rechaza(o, comprador, CS.CompraYaExiste.selector);
        vm.prank(vendedor);
        cs.devolverPago(ID);
        _rechaza(o, comprador, CS.CompraYaExiste.selector);
    }

    function test_Apartar_RechazaTokenQueLlegaIncompleto() public {
        token.setDescuento(1);
        _rechaza(_orden(ID), comprador, CS.MontoRecibidoIncorrecto.selector);
        assertEq(cs.totalApartado(), 0);
    }

    // ───────────── Camino normal ─────────────

    function test_CompraCompleta_ElCompradorConfirma() public {
        _apartar(ID);
        _enviar(ID);
        _entregar(ID);
        vm.expectEmit(address(cs));
        emit CS.VendedorPagado(ID, vendedor, 2_850e6, 150e6);
        vm.prank(comprador);
        cs.confirmarRecepcion(ID);
        _verificarPagada(ID);

        cs.retirarComisiones();
        assertEq(token.balanceOf(tesoreria), 150e6);
        assertEq(token.balanceOf(address(cs)), 0);
        vm.expectRevert(CS.MontoInvalido.selector);
        cs.retirarComisiones();
    }

    function test_CompraCompleta_SinRespuestaSePagaALosTresDias() public {
        _apartar(ID);
        _enviar(ID);
        _entregar(ID);
        vm.warp(block.timestamp + 3 days - 1);
        vm.expectRevert(CS.PlazoVigente.selector);
        cs.liberarPorPlazo(ID);
        vm.warp(block.timestamp + 1);
        vm.prank(cualquiera);
        cs.liberarPorPlazo(ID);
        _verificarPagada(ID);
    }

    function test_Confirmar_SirveAntesDelEnvioYDuranteUnaDisputa() public {
        _apartar(ID);
        vm.prank(comprador);
        cs.confirmarRecepcion(ID);
        _verificarPagada(ID);

        _apartar("dos");
        _enviar("dos");
        _reportar("dos");
        vm.prank(comprador);
        cs.confirmarRecepcion("dos");
        assertEq(uint8(_estado("dos")), uint8(CS.Estado.Pagada));
    }

    // ───────────── Reembolsos ─────────────

    function test_SinEnvio_RegresaAlComprador() public {
        _apartar(ID);
        vm.warp(block.timestamp + 5 days - 1);
        vm.expectRevert(CS.PlazoVigente.selector);
        cs.reembolsarPorPlazo(ID);
        vm.warp(block.timestamp + 1);
        vm.prank(operador);
        vm.expectRevert(CS.PlazoVencido.selector);
        cs.registrarEnvio(ID);
        vm.prank(cualquiera);
        cs.reembolsarPorPlazo(ID);
        _verificarDevuelta(ID);
    }

    function test_ElVendedorPuedeDevolverEnCualquierMomento() public {
        for (uint256 paso; paso < 4; paso++) {
            bytes16 id = bytes16(uint128(paso + 1));
            _apartar(id);
            if (paso > 0) _enviar(id);
            if (paso > 1) _entregar(id);
            if (paso > 2) _reportar(id);
            vm.prank(vendedor);
            cs.devolverPago(id);
            _verificarDevuelta(id);
        }
    }

    function test_EnviadaSinEntrega_RegresaALos45Dias() public {
        uint256 inicio = block.timestamp;
        _apartar(ID);
        _enviar(ID);
        vm.warp(inicio + 45 days - 1);
        vm.expectRevert(CS.PlazoVigente.selector);
        cs.reembolsarPorPlazo(ID);
        vm.warp(inicio + 45 days);
        vm.prank(operador);
        vm.expectRevert(CS.PlazoVencido.selector);
        cs.registrarEntrega(ID);
        cs.reembolsarPorPlazo(ID);
        _verificarDevuelta(ID);
    }

    function test_EntregadaNuncaSeReembolsaPorPlazo() public {
        _apartar(ID);
        _enviar(ID);
        _entregar(ID);
        vm.warp(block.timestamp + 365 days);
        vm.expectRevert(CS.EstadoInvalido.selector);
        cs.reembolsarPorPlazo(ID);
        cs.liberarPorPlazo(ID);
        _verificarPagada(ID);
    }

    // ───────────── Disputas ─────────────

    function test_Disputa_ElArbitroDecide() public {
        _apartar(ID);
        _enviar(ID);
        _entregar(ID);
        _reportar(ID);
        vm.expectRevert(CS.EstadoInvalido.selector);
        cs.liberarPorPlazo(ID);
        vm.prank(arbitro);
        cs.resolverDisputa(ID, true);
        _verificarDevuelta(ID);

        _apartar("dos");
        _enviar("dos");
        _reportar("dos");
        vm.prank(arbitro);
        cs.resolverDisputa("dos", false);
        _verificarPagada("dos");
    }

    function test_Disputa_SinResolverRegresaAlComprador() public {
        uint256 inicio = block.timestamp;
        _apartar(ID);
        _enviar(ID);
        _reportar(ID);
        vm.warp(inicio + 45 days - 1);
        vm.expectRevert(CS.PlazoVigente.selector);
        cs.reembolsarPorPlazo(ID);
        vm.warp(inicio + 45 days);
        cs.reembolsarPorPlazo(ID);
        _verificarDevuelta(ID);
    }

    function test_Disputa_ReportarAlFinalNoDejaSinTiempoAlArbitro() public {
        uint256 inicio = block.timestamp;
        _apartar(ID);
        _enviar(ID);
        vm.warp(inicio + 44 days);
        _entregar(ID);
        vm.warp(inicio + 46 days);
        _reportar(ID);
        vm.expectRevert(CS.PlazoVigente.selector);
        cs.reembolsarPorPlazo(ID);
        assertEq(cs.compras(ID).limite, inicio + 61 days);
        vm.prank(arbitro);
        cs.resolverDisputa(ID, false);
        _verificarPagada(ID);
    }

    function test_Reportar_SoloMientrasSePuede() public {
        _apartar(ID);
        vm.prank(comprador);
        vm.expectRevert(CS.EstadoInvalido.selector); // aún no se envía: el plazo de envío ya lo protege
        cs.reportarProblema(ID);
        _enviar(ID);
        _entregar(ID);
        vm.warp(block.timestamp + 3 days);
        vm.prank(comprador);
        vm.expectRevert(CS.PlazoVencido.selector);
        cs.reportarProblema(ID);
        vm.warp(block.timestamp - 1);
        _reportar(ID);
        vm.prank(comprador);
        vm.expectRevert(CS.EstadoInvalido.selector); // repetir el reporte no alarga el plazo
        cs.reportarProblema(ID);
    }

    // ───────────── Permisos ─────────────

    function test_CadaAccionSoloLaHaceQuienDebe() public {
        _apartar(ID);
        address[6] memory todos = [owner, operador, arbitro, vendedor, comprador, cualquiera];
        for (uint256 i; i < 6; i++) {
            address a = todos[i];
            if (a != operador) _niega(a, abi.encodeCall(cs.registrarEnvio, (ID)));
            if (a != comprador) _niega(a, abi.encodeCall(cs.confirmarRecepcion, (ID)));
            if (a != vendedor) _niega(a, abi.encodeCall(cs.devolverPago, (ID)));
        }
        _enviar(ID);
        for (uint256 i; i < 6; i++) {
            if (todos[i] != operador) _niega(todos[i], abi.encodeCall(cs.registrarEntrega, (ID)));
            if (todos[i] != comprador) _niega(todos[i], abi.encodeCall(cs.reportarProblema, (ID)));
        }
        _reportar(ID);
        for (uint256 i; i < 6; i++) {
            if (todos[i] != arbitro) _niega(todos[i], abi.encodeCall(cs.resolverDisputa, (ID, true)));
        }
    }

    function _niega(address quien, bytes memory datos) internal {
        vm.prank(quien);
        (bool ok, bytes memory r) = address(cs).call(datos);
        assertFalse(ok);
        assertEq(bytes4(r), CS.NoAutorizado.selector);
    }

    function test_NadaFuncionaSinCompraONiDespuesDeTerminar() public {
        _apartar(ID);
        vm.prank(vendedor);
        cs.devolverPago(ID);
        bytes16[2] memory ids = [ID, bytes16("no existe")];
        for (uint256 i; i < 2; i++) {
            _falla(comprador, abi.encodeCall(cs.confirmarRecepcion, (ids[i])));
            _falla(comprador, abi.encodeCall(cs.reportarProblema, (ids[i])));
            _falla(vendedor, abi.encodeCall(cs.devolverPago, (ids[i])));
            _falla(cualquiera, abi.encodeCall(cs.liberarPorPlazo, (ids[i])));
            _falla(cualquiera, abi.encodeCall(cs.reembolsarPorPlazo, (ids[i])));
            _falla(operador, abi.encodeCall(cs.registrarEnvio, (ids[i])));
            _falla(operador, abi.encodeCall(cs.registrarEntrega, (ids[i])));
            _falla(arbitro, abi.encodeCall(cs.resolverDisputa, (ids[i], true)));
        }
    }

    function _falla(address quien, bytes memory datos) internal {
        vm.prank(quien);
        (bool ok, bytes memory r) = address(cs).call(datos);
        assertFalse(ok);
        assertEq(bytes4(r), CS.EstadoInvalido.selector);
    }

    // ───────────── Administración ─────────────

    function test_LaPausaNoCongelaLasComprasEnCurso() public {
        _apartar(ID);
        _apartar("dos");
        vm.prank(owner);
        cs.pausar();
        _rechaza(_orden("tres"), comprador, Pausable.EnforcedPause.selector);
        _enviar(ID);
        _entregar(ID);
        vm.prank(comprador);
        cs.confirmarRecepcion(ID);
        vm.warp(block.timestamp + 5 days);
        cs.reembolsarPorPlazo("dos");
        cs.retirarComisiones();
        assertEq(token.balanceOf(address(cs)), 0);
        vm.prank(owner);
        cs.reanudar();
        _apartar("tres");
    }

    function test_Rescatar_NuncaTocaElDineroApartadoNiLasComisiones() public {
        _apartar(ID);
        _apartar("dos");
        vm.prank(comprador);
        cs.confirmarRecepcion("dos");
        token.mint(address(cs), 7e6); // envío accidental
        vm.startPrank(owner);
        vm.expectRevert(CS.SaldoApartado.selector);
        cs.rescatarTokens(token, owner, 7e6 + 1);
        vm.expectRevert(CS.DireccionInvalida.selector);
        cs.rescatarTokens(token, address(0), 1);
        cs.rescatarTokens(token, owner, 7e6);
        vm.stopPrank();
        assertEq(token.balanceOf(owner), 7e6);
        assertEq(token.balanceOf(address(cs)), MONTO + 150e6);

        TokenPrueba otro = new TokenPrueba();
        otro.mint(address(cs), 5);
        vm.prank(owner);
        cs.rescatarTokens(otro, owner, 5);
        assertEq(otro.balanceOf(owner), 5);
    }

    function test_CambiarLaComisionNoAfectaComprasYaPagadas() public {
        _apartar(ID);
        vm.prank(owner);
        cs.setComisionBps(1_000);
        vm.prank(comprador);
        cs.confirmarRecepcion(ID);
        _verificarPagada(ID);
    }

    function test_Administracion_LimitesYPermisos() public {
        vm.startPrank(owner);
        vm.expectRevert(CS.ComisionInvalida.selector);
        cs.setComisionBps(1_001);
        vm.expectRevert(CS.DireccionInvalida.selector);
        cs.setTesoreria(address(0));
        vm.expectRevert(CS.DireccionInvalida.selector);
        cs.setTesoreria(address(cs));
        vm.expectRevert(CS.DireccionInvalida.selector);
        cs.setOperador(address(0));
        vm.expectRevert(CS.DireccionInvalida.selector);
        cs.setOperador(arbitro);
        vm.expectRevert(CS.DireccionInvalida.selector);
        cs.setArbitro(address(0));
        vm.expectRevert(CS.DireccionInvalida.selector);
        cs.setArbitro(operador);
        vm.expectRevert(CS.RenunciaDeshabilitada.selector);
        cs.renounceOwnership();
        cs.setTesoreria(cualquiera);
        cs.setArbitro(cualquiera);
        cs.setOperador(owner);
        vm.stopPrank();
        assertEq(cs.tesoreria(), cualquiera);
        assertEq(cs.arbitro(), cualquiera);
        assertEq(cs.operador(), owner);

        bytes[7] memory solo = [
            abi.encodeCall(cs.setTesoreria, (owner)),
            abi.encodeCall(cs.setOperador, (vendedor)),
            abi.encodeCall(cs.setArbitro, (vendedor)),
            abi.encodeCall(cs.setComisionBps, (1)),
            abi.encodeCall(cs.pausar, ()),
            abi.encodeCall(cs.reanudar, ()),
            abi.encodeCall(cs.rescatarTokens, (token, owner, 0))
        ];
        for (uint256 i; i < solo.length; i++) {
            vm.prank(cualquiera);
            (bool ok, bytes memory r) = address(cs).call(solo[i]);
            assertFalse(ok);
            assertEq(bytes4(r), Ownable.OwnableUnauthorizedAccount.selector);
        }
    }

    function test_Constructor_RechazaDireccionesInvalidas() public {
        IERC20 t = IERC20(address(token));
        vm.expectRevert(CS.DireccionInvalida.selector);
        new CS(IERC20(address(0)), tesoreria, operador, arbitro, 500, owner);
        vm.expectRevert(CS.DireccionInvalida.selector);
        new CS(t, tesoreria, operador, operador, 500, owner);
        vm.expectRevert(CS.ComisionInvalida.selector);
        new CS(t, tesoreria, operador, arbitro, 1_001, owner);
    }

    // ───────────── Ataques ─────────────

    function test_Ataque_ReentradaAlCobrar() public {
        VendedorReentrante malo = new VendedorReentrante(cs, "dos");
        vendedor = address(malo);
        _apartar(ID);
        _apartar("dos");
        token.setAvisarA(address(malo));
        vm.prank(comprador);
        vm.expectRevert(ReentrancyGuard.ReentrancyGuardReentrantCall.selector);
        cs.confirmarRecepcion(ID);
        assertEq(token.balanceOf(address(cs)), 2 * uint256(MONTO));
    }

    function test_ListaNegra_TesoreriaBloqueadaNoDetieneAlVendedor() public {
        _apartar(ID);
        token.bloquear(tesoreria, true);
        vm.prank(comprador);
        cs.confirmarRecepcion(ID);
        _verificarPagada(ID);
        vm.expectRevert("bloqueado");
        cs.retirarComisiones();
        vm.prank(owner);
        cs.setTesoreria(cualquiera);
        cs.retirarComisiones();
        assertEq(token.balanceOf(cualquiera), 150e6);
    }

    function test_ListaNegra_VendedorBloqueadoNoAfectaOtrasCompras() public {
        _apartar(ID);
        address bueno = makeAddr("bueno");
        address bloqueado = vendedor;
        vendedor = bueno;
        _apartar("dos");
        token.bloquear(bloqueado, true);
        vm.startPrank(comprador);
        vm.expectRevert("bloqueado");
        cs.confirmarRecepcion(ID);
        cs.confirmarRecepcion("dos");
        vm.stopPrank();
        assertEq(token.balanceOf(bueno), 2_850e6);
        // El dinero de la compra bloqueada sigue apartado y el vendedor aún puede devolverlo.
        vm.prank(bloqueado);
        cs.devolverPago(ID);
        assertEq(uint8(_estado(ID)), uint8(CS.Estado.Devuelta));
    }

    function testFuzz_ElRepartoCuadra(uint128 monto, uint16 bps) public {
        monto = uint128(bound(monto, 1, 1e24));
        bps = uint16(bound(bps, 0, 1_000));
        vm.prank(owner);
        cs.setComisionBps(bps);
        CS.Orden memory o = _orden(ID);
        o.monto = monto;
        bytes memory f = _firmar(o);
        vm.startPrank(comprador);
        cs.apartarPago(o, f);
        cs.confirmarRecepcion(ID);
        vm.stopPrank();
        assertEq(token.balanceOf(vendedor) + cs.comisionesPorRetirar(), monto);
        assertGe(token.balanceOf(vendedor) * 10, uint256(monto) * 9);
        assertEq(token.balanceOf(address(cs)), cs.comisionesPorRetirar());
    }

    /// Vector generado con src/firmas-compra.js (ver test/backend/firmas-compra.test.js).
    function test_VectorFirmaBackend() public {
        address contratoVector = address(0xC0FFEE02);
        address compradorVector = address(0xaaaa);
        vm.chainId(42161);
        vm.warp(1_900_000_000);
        deployCodeTo(
            "CompraSeguraMXNB.sol:CompraSeguraMXNB",
            abi.encode(token, tesoreria, 0xf39Fd6e51aad88F6F4ce6aB8827279cffFb92266, arbitro, uint16(500), owner),
            contratoVector
        );
        CS vector = CS(contratoVector);
        CS.Orden memory o = CS.Orden({
            compraId: 0x000102030405060708090a0b0c0d0e0f,
            comprador: compradorVector,
            vendedor: address(0xbbbb),
            monto: 3_000e6,
            comisionBps: 500,
            limiteEnvio: 1_900_300_000,
            expiraEn: 1_900_000_900
        });
        assertEq(vector.hashOrden(o), 0x8399eb53fb6a0151663e85dc4491a953ea1f4a9f354c8d2e2e5d75d6c36912a6);
        token.mint(compradorVector, 3_000e6);
        vm.startPrank(compradorVector);
        token.approve(contratoVector, 3_000e6);
        vector.apartarPago(
            o,
            hex"867659eaf54354935bd9b0ab1b373e406da1cbf3782d607340e95e3469283819747289f364d9a56bb581bf180c8db1c022ae1c8efd3c36d1697a224bb5b2c5471b"
        );
        vm.stopPrank();
        assertEq(vector.totalApartado(), 3_000e6);
    }
}

/// @dev Acciones aleatorias de todos los roles, con el tiempo avanzando.
contract ManejadorCompra is BaseCompra {
    bytes16[] public ids;
    uint256 public ingresado;
    uint256 public pagadoSinDerecho;
    uint256 public reembolsoSinDerecho;
    mapping(bytes16 => uint256) public salidas;

    constructor() {
        _desplegar();
    }

    function _id(uint256 i) internal view returns (bytes16) {
        return ids.length == 0 ? bytes16(0) : ids[i % ids.length];
    }

    function apartar(uint128 monto) external {
        bytes16 id = bytes16(uint128(ids.length + 1));
        CS.Orden memory o = _orden(id);
        o.monto = uint128(bound(monto, 1, 1e12));
        bytes memory f = _firmar(o);
        vm.prank(comprador);
        try cs.apartarPago(o, f) {
            ids.push(id);
            ingresado += o.monto;
        } catch {}
    }

    function avanzar(uint32 s) external {
        vm.warp(block.timestamp + bound(s, 1, 10 days));
    }

    function enviar(uint256 i) external {
        vm.prank(operador);
        try cs.registrarEnvio(_id(i)) {} catch {}
    }

    function entregar(uint256 i) external {
        vm.prank(operador);
        try cs.registrarEntrega(_id(i)) {} catch {}
    }

    function reportar(uint256 i) external {
        vm.prank(comprador);
        try cs.reportarProblema(_id(i)) {} catch {}
    }

    function terminar(uint256 i, uint8 modo, bool favor) external {
        bytes16 id = _id(i);
        CS.Compra memory antes = cs.compras(id);
        modo = modo % 5;
        bool ok;
        if (modo == 0) {
            vm.prank(comprador);
            try cs.confirmarRecepcion(id) {
                ok = true;
            } catch {}
        } else if (modo == 1) {
            vm.prank(vendedor);
            try cs.devolverPago(id) {
                ok = true;
            } catch {}
        } else if (modo == 2) {
            try cs.liberarPorPlazo(id) {
                ok = true;
                if (antes.estado != CS.Estado.Entregada || block.timestamp < antes.limite) pagadoSinDerecho++;
            } catch {}
        } else if (modo == 3) {
            try cs.reembolsarPorPlazo(id) {
                ok = true;
                if (antes.estado == CS.Estado.Entregada || block.timestamp < antes.limite) reembolsoSinDerecho++;
            } catch {}
        } else {
            vm.prank(arbitro);
            try cs.resolverDisputa(id, favor) {
                ok = true;
                if (antes.estado != CS.Estado.EnDisputa) pagadoSinDerecho++;
            } catch {}
        }
        if (ok) salidas[id]++;
    }

    function administrar(uint16 bps, bool pausa, uint256 rescate) external {
        vm.startPrank(owner);
        try cs.setComisionBps(bps % 1_001) {} catch {}
        if (pausa) {
            try cs.pausar() {} catch {}
        } else {
            try cs.reanudar() {} catch {}
        }
        try cs.rescatarTokens(token, owner, bound(rescate, 1, 1e24)) {} catch {}
        vm.stopPrank();
        try cs.retirarComisiones() {} catch {}
    }

    function verificar() external view {
        uint256 enContrato = token.balanceOf(address(cs));
        assertEq(enContrato, cs.totalApartado() + cs.comisionesPorRetirar(), "saldo distinto de lo que se debe");
        assertEq(token.balanceOf(owner), 0, "el owner saco dinero");
        assertEq(
            token.balanceOf(comprador) + token.balanceOf(vendedor) + token.balanceOf(tesoreria) + enContrato,
            1e24,
            "se perdio o se creo dinero"
        );
        uint256 activo;
        for (uint256 i; i < ids.length; i++) {
            CS.Compra memory c = cs.compras(ids[i]);
            bool termino = c.estado == CS.Estado.Pagada || c.estado == CS.Estado.Devuelta;
            if (!termino) activo += c.monto;
            assertEq(salidas[ids[i]], termino ? 1 : 0, "salio mas de una vez");
        }
        assertEq(activo, cs.totalApartado(), "total apartado incorrecto");
        assertEq(pagadoSinDerecho + reembolsoSinDerecho, 0, "salio dinero antes de tiempo");
    }
}

contract CompraSeguraMXNBInvariantesTest is Test {
    ManejadorCompra internal m;

    function setUp() public {
        m = new ManejadorCompra();
        targetContract(address(m));
        bytes4[] memory s = new bytes4[](7);
        s[0] = m.apartar.selector;
        s[1] = m.avanzar.selector;
        s[2] = m.enviar.selector;
        s[3] = m.entregar.selector;
        s[4] = m.reportar.selector;
        s[5] = m.terminar.selector;
        s[6] = m.administrar.selector;
        targetSelector(FuzzSelector(address(m), s));
    }

    function invariant_ElDineroSiempreCuadra() public view {
        m.verificar();
    }
}
