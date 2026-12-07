// SPDX-License-Identifier: MIT
pragma solidity 0.8.24;

import {Clones} from "@openzeppelin/contracts/proxy/Clones.sol";
import {SiteKeeper} from "./SiteKeeper.sol";

/// @title SiteKeeperFactory
/// @notice Deploys one SiteKeeper clone per publisher at a deterministic address.
/// @dev The salt covers the processor, home circuit, authority AND operator. If it covered only the
/// processor and home circuit, anyone could deploy a keeper at the address Flusso's onboarding
/// predicts, with themselves as authority, and receive the publisher's circuit NFT.
contract SiteKeeperFactory {
    address public immutable implementation;

    event KeeperDeployed(address keeper, address processor, uint256 homeCircuitId, address authority);

    constructor(address implementation_) {
        implementation = implementation_;
    }

    function deploy(address processor, uint256 homeCircuitId, address authority, address operator) external returns (address keeper) {
        keeper = Clones.cloneDeterministic(implementation, _salt(processor, homeCircuitId, authority, operator));
        SiteKeeper(keeper).initialize(processor, homeCircuitId, authority, operator);
        emit KeeperDeployed(keeper, processor, homeCircuitId, authority);
    }

    function predict(address processor, uint256 homeCircuitId, address authority, address operator) external view returns (address) {
        return Clones.predictDeterministicAddress(implementation, _salt(processor, homeCircuitId, authority, operator), address(this));
    }

    function _salt(address processor, uint256 homeCircuitId, address authority, address operator) internal pure returns (bytes32) {
        return keccak256(abi.encode(processor, homeCircuitId, authority, operator));
    }
}
