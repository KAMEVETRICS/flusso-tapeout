// SPDX-License-Identifier: MIT
pragma solidity 0.8.24;

import {ERC721} from "@openzeppelin/contracts/token/ERC721/ERC721.sol";

/// @notice Test-only stand-in for a TapeOut processor: an ERC-721 of circuits with a settable
/// circuitInfo and a scripted step() (results keyed by input; unscripted inputs return REPAIR).
contract MockCircuits is ERC721 {
    struct Info {
        uint32 nIn;
        uint32 nOut;
        uint32 nState;
        uint32 gateCount;
    }

    struct Result {
        bool set;
        bytes newState;
        bytes output;
    }

    mapping(uint256 => Info) public info;
    mapping(bytes32 => Result) internal results;

    constructor() ERC721("Mock Circuits", "MOCK") {}

    function setInfo(uint256 id, uint32 nIn, uint32 nOut, uint32 nState, uint32 gateCount) external {
        info[id] = Info(nIn, nOut, nState, gateCount);
    }

    function setResult(bytes calldata input, bytes calldata newState, bytes calldata output) external {
        results[keccak256(input)] = Result(true, newState, output);
    }

    function mint(address to, uint256 id) external {
        _mint(to, id);
    }

    function circuitInfo(uint256 id) external view returns (uint32, uint32, uint32, uint32) {
        Info memory i = info[id];
        return (i.nIn, i.nOut, i.nState, i.gateCount);
    }

    function step(uint256, bytes calldata state, bytes calldata input) external view returns (bytes memory, bytes memory) {
        Result memory r = results[keccak256(input)];
        if (!r.set) return (state, hex"12");
        return (r.newState, r.output);
    }

    function netlist(uint256) external pure returns (bytes memory) {
        return "";
    }
}
