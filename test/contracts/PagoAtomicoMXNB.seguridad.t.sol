// SPDX-License-Identifier: MIT
pragma solidity ^0.8.24;

import {Test} from "forge-std/Test.sol";
import {ERC20} from "@openzeppelin/contracts/token/ERC20/ERC20.sol";
import {IERC20} from "@openzeppelin/contracts/token/ERC20/IERC20.sol";
import {SafeERC20} from "@openzeppelin/contracts/token/ERC20/utils/SafeERC20.sol";
import {ReentrancyGuard} from "@openzeppelin/contracts/utils/ReentrancyGuard.sol";
import {PagoAtomicoMXNB} from "../../contracts/PagoAtomicoMXNB.sol";

/// @dev Token hostil: lista negra (como la de MXNB), aviso al pagador durante el traspaso y fallo silencioso.
contract TokenHostil is ERC20 {
    mapping(address => bool) public bloqueado;
    bool public avisar;
    bool public devolverFalso;

    constructor() ERC20("Hostil", "HOS") {}

    function mint(address a, uint256 m) external {
        _mint(a, m);
    }

    function bloquear(address a, bool si) external {
        bloqueado[a] = si;
    }

    function configurar(bool avisar_, bool falso_) external {
        (avisar, devolverFalso) = (avisar_, falso_);
    }

    function transferFrom(address de, address a, uint256 m) public override returns (bool) {
        require(!bloqueado[de] && !bloqueado[a], "bloqueado");
        if (devolverFalso) return false;
        if (avisar) CompradorReentrante(de).alCobrar();
        return super.transferFrom(de, a, m);
    }
}

/// @dev Wallet que intenta pagar otra orden mientras la primera sigue en curso.
contract CompradorReentrante {
    PagoAtomicoMXNB internal immutable pago;
    PagoAtomicoMXNB.Orden internal segunda;
    bytes internal firma2;

    constructor(PagoAtomicoMXNB pago_, IERC20 token) {
        pago = pago_;
        token.approve(address(pago_), type(uint256).max);
    }

    function atacar(
        PagoAtomicoMXNB.Orden calldata o1,
        bytes calldata f1,
        PagoAtomicoMXNB.Orden calldata o2,
        bytes calldata f2
    ) external {
        segunda = o2;
        firma2 = f2;
        pago.pagarOrden(o1, f1);
    }

    function alCobrar() external {
        pago.pagarOrden(segunda, firma2);
    }
}

abstract contract Base is Test {
    TokenHostil internal token;
    PagoAtomicoMXNB internal pago;
    address internal owner = makeAddr("owner");
    address internal tesoreria = makeAddr("tesoreria");
    address internal comprador = makeAddr("comprador");
    address internal creador = makeAddr("creador");
    address internal operador;
    uint256 internal pk;
    uint128 internal constant MONTO = 100e6;

    function _desplegar() internal {
        vm.warp(1_700_000_000);
        (operador, pk) = makeAddrAndKey("operador");
        token = new TokenHostil();
        pago = new PagoAtomicoMXNB(IERC20(address(token)), tesoreria, operador, 500, owner);
        token.mint(comprador, 1_000e6);
        vm.prank(comprador);
        token.approve(address(pago), type(uint256).max);
    }

    function _orden(bytes16 id, address de, address a) internal view returns (PagoAtomicoMXNB.Orden memory) {
        return PagoAtomicoMXNB.Orden(id, de, a, MONTO, pago.comisionBps(), uint64(block.timestamp + 900));
    }

    function _firmar(PagoAtomicoMXNB.Orden memory o) internal view returns (bytes memory) {
        (uint8 v, bytes32 r, bytes32 s) = vm.sign(pk, pago.hashOrden(o));
        return abi.encodePacked(r, s, v);
    }
}

/// @notice Intentos de ataque. Resultados comentados en docs/revision-seguridad.md.
contract PagoAtomicoMXNBSeguridadTest is Base {
    function setUp() public {
        _desplegar();
    }

    function test_Ataque_NadieUsaElPermisoSobranteDelComprador() public {
        // El comprador dejó un approve ilimitado: ni el owner ni el operador ni un tercero pueden aprovecharlo.
        PagoAtomicoMXNB.Orden memory o = _orden("a", comprador, owner);
        bytes memory f = _firmar(o);
        address[3] memory otros = [owner, operador, makeAddr("tercero")];
        for (uint256 i; i < otros.length; i++) {
            vm.prank(otros[i]);
            vm.expectRevert(PagoAtomicoMXNB.CompradorInvalido.selector);
            pago.pagarOrden(o, f);
        }
        assertEq(token.balanceOf(comprador), 1_000e6);
    }

    function test_Ataque_ReentradaConOtraOrden() public {
        CompradorReentrante malo = new CompradorReentrante(pago, token);
        token.mint(address(malo), 1_000e6);
        token.configurar(true, false);
        PagoAtomicoMXNB.Orden memory o1 = _orden("r1", address(malo), creador);
        PagoAtomicoMXNB.Orden memory o2 = _orden("r2", address(malo), creador);
        bytes memory f1 = _firmar(o1);
        bytes memory f2 = _firmar(o2);
        vm.expectRevert(ReentrancyGuard.ReentrancyGuardReentrantCall.selector);
        malo.atacar(o1, f1, o2, f2);
        assertEq(token.balanceOf(address(malo)), 1_000e6);
    }

    function test_Ataque_FirmaMaleable() public {
        PagoAtomicoMXNB.Orden memory o = _orden("m", comprador, creador);
        (uint8 v, bytes32 r, bytes32 s) = vm.sign(pk, pago.hashOrden(o));
        uint256 n = 0xFFFFFFFFFFFFFFFFFFFFFFFFFFFFFFFEBAAEDCE6AF48A03BBFD25E8CD0364141;
        bytes memory gemela = abi.encodePacked(r, bytes32(n - uint256(s)), v == 27 ? uint8(28) : uint8(27));
        vm.prank(comprador);
        vm.expectRevert(PagoAtomicoMXNB.FirmaInvalida.selector);
        pago.pagarOrden(o, gemela);
    }

    function test_Ataque_FirmaDeOtraRed() public {
        PagoAtomicoMXNB.Orden memory o = _orden("c", comprador, creador);
        bytes memory f = _firmar(o);
        vm.chainId(42161);
        vm.prank(comprador);
        vm.expectRevert(PagoAtomicoMXNB.FirmaInvalida.selector);
        pago.pagarOrden(o, f);
    }

    function test_Token_QueDevuelveFalsoNoCuentaComoPago() public {
        token.configurar(false, true);
        PagoAtomicoMXNB.Orden memory o = _orden("f", comprador, creador);
        bytes memory f = _firmar(o);
        vm.prank(comprador);
        vm.expectRevert(abi.encodeWithSelector(SafeERC20.SafeERC20FailedOperation.selector, address(token)));
        pago.pagarOrden(o, f);
        assertEq(uint8(pago.estados("f")), 0);
    }

    function test_ListaNegra_TesoreriaBloqueadaDetieneLosPagosHastaCambiarla() public {
        token.bloquear(tesoreria, true);
        PagoAtomicoMXNB.Orden memory o = _orden("t", comprador, creador);
        bytes memory f = _firmar(o);
        vm.prank(comprador);
        vm.expectRevert("bloqueado");
        pago.pagarOrden(o, f);
        assertEq(token.balanceOf(creador), 0); // el traspaso al creador también se deshizo

        address nueva = makeAddr("tesoreria nueva");
        vm.prank(owner);
        pago.setTesoreria(nueva);
        vm.prank(comprador);
        pago.pagarOrden(o, f);
        assertEq(token.balanceOf(creador), 95e6);
        assertEq(token.balanceOf(nueva), 5e6);
    }

    function test_CreadorIgualAlContrato_ElDineroQuedaDentroYSeRescata() public {
        PagoAtomicoMXNB.Orden memory o = _orden("x", comprador, address(pago));
        bytes memory f = _firmar(o);
        vm.prank(comprador);
        pago.pagarOrden(o, f);
        assertEq(token.balanceOf(address(pago)), 95e6);
        vm.prank(owner);
        pago.rescatarTokens(token, creador, 95e6);
        assertEq(token.balanceOf(creador), 95e6);
    }
}

/// @dev Acciones aleatorias de todos los roles para comprobar los invariantes.
contract Manejador is Base {
    uint256 public pagos;
    uint256 public volumen;
    uint256 public repetidos;
    bytes16[] internal pagadas;

    constructor() {
        _desplegar();
        token.mint(comprador, 1e24);
    }

    function pagar(uint256 id, uint128 monto) external {
        bytes16 orderId = bytes16(uint128(bound(id, 1, 200)));
        PagoAtomicoMXNB.Orden memory o = _orden(orderId, comprador, creador);
        o.monto = uint128(bound(monto, 1, 1e15));
        bytes memory f = _firmar(o);
        bool libre = uint8(pago.estados(orderId)) == 0;
        vm.prank(comprador);
        try pago.pagarOrden(o, f) {
            if (!libre) repetidos++;
            pagos++;
            volumen += o.monto;
            pagadas.push(orderId);
        } catch {}
    }

    function repetir(uint256 i) external {
        if (pagadas.length == 0) return;
        PagoAtomicoMXNB.Orden memory o = _orden(pagadas[i % pagadas.length], comprador, creador);
        bytes memory f = _firmar(o);
        vm.prank(comprador);
        try pago.pagarOrden(o, f) {
            repetidos++;
        } catch {}
    }

    function cancelar(uint256 id) external {
        vm.prank(operador);
        try pago.cancelarOrden(bytes16(uint128(bound(id, 1, 200)))) {} catch {}
    }

    function comision(uint16 bps) external {
        vm.prank(owner);
        try pago.setComisionBps(bps) {} catch {}
    }

    function pausa(bool si) external {
        vm.startPrank(owner);
        if (si) {
            try pago.pausar() {} catch {}
        } else {
            try pago.reanudar() {} catch {}
        }
        vm.stopPrank();
    }

    function saldos() external view returns (uint256 contrato, uint256 recibidoCreador, uint256 recibidoTesoreria) {
        return (token.balanceOf(address(pago)), token.balanceOf(creador), token.balanceOf(tesoreria));
    }

    function contratoPago() external view returns (PagoAtomicoMXNB) {
        return pago;
    }
}

contract PagoAtomicoMXNBInvariantesTest is Test {
    Manejador internal m;

    function setUp() public {
        m = new Manejador();
        targetContract(address(m));
        bytes4[] memory s = new bytes4[](5);
        (s[0], s[1], s[2], s[3], s[4]) =
        (m.pagar.selector, m.repetir.selector, m.cancelar.selector, m.comision.selector, m.pausa.selector);
        targetSelector(FuzzSelector(address(m), s));
    }

    function invariant_ElContratoNoRetieneYElRepartoCuadra() public view {
        (uint256 contrato, uint256 aCreador, uint256 aTesoreria) = m.saldos();
        assertEq(contrato, 0, "retiene fondos");
        assertEq(aCreador + aTesoreria, m.volumen(), "falta o sobra dinero");
        assertGe(aCreador * 10, m.volumen() * 7, "el creador recibe menos del 70 %");
    }

    function invariant_NingunaOrdenSePagaDosVeces() public view {
        assertEq(m.repetidos(), 0);
        assertLe(m.contratoPago().comisionBps(), 3_000);
    }
}
