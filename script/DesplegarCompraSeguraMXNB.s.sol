// SPDX-License-Identifier: MIT
pragma solidity ^0.8.24;

import {Script, console} from "forge-std/Script.sol";
import {IERC20} from "@openzeppelin/contracts/token/ERC20/IERC20.sol";
import {CompraSeguraMXNB} from "../contracts/CompraSeguraMXNB.sol";

/// @notice Despliega CompraSeguraMXNB leyendo los parámetros de variables de entorno (ver docs/compra-segura.md).
contract DesplegarCompraSeguraMXNB is Script {
    function run() external returns (CompraSeguraMXNB compra) {
        address mxnb = vm.envAddress("MXNB_ADDRESS");
        address tesoreria = vm.envAddress("TESORERIA_ADDRESS");
        address operador = vm.envAddress("OPERADOR_ADDRESS");
        address arbitro = vm.envAddress("ARBITRO_ADDRESS");
        address owner = vm.envAddress("OWNER_ADDRESS");
        uint256 comision = vm.envUint("COMISION_BPS");
        require(comision <= type(uint16).max, "COMISION_BPS fuera de rango");
        // El contrato retiene dinero de usuarios: sin auditoría externa solo se despliega en redes de prueba.
        require(block.chainid == 421614 || block.chainid == 31337, "Solo Arbitrum Sepolia o red local");
        require(mxnb.code.length > 0, "MXNB_ADDRESS no es un contrato en esta red");

        vm.startBroadcast();
        compra = new CompraSeguraMXNB(IERC20(mxnb), tesoreria, operador, arbitro, uint16(comision), owner);
        vm.stopBroadcast();

        console.log("CompraSeguraMXNB desplegado en:", address(compra));
    }
}
