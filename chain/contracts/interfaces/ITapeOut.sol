// SPDX-License-Identifier: MIT
pragma solidity 0.8.24;

/// @notice A TapeOut processor (the circuits contract): an ERC-721 whose tokens are taped-out circuits.
/// Checked on a fork of X Layer on 26 Nov 2026 (docs/tapeout-step-notes.md).
interface ITapeOutCircuits {
    /// @dev Runs one clock step of a circuit with latches. State comes BEFORE input. Bits are packed
    /// little-endian; the k-th LATCH element is state bit k. eval() refuses circuits with latches.
    function step(uint256 circuitId, bytes calldata state, bytes calldata input)
        external
        view
        returns (bytes memory newState, bytes memory output);

    function circuitInfo(uint256 circuitId) external view returns (uint32 nIn, uint32 nOut, uint32 nState, uint32 gateCount);

    function netlist(uint256 circuitId) external view returns (bytes memory);

    function ownerOf(uint256 circuitId) external view returns (address);

    function safeTransferFrom(address from, address to, uint256 circuitId) external;
}

/// @notice Opens a circuit's container: an ERC-6551 account owned by whoever holds the circuit NFT.
interface IOpener {
    function FEE() external view returns (uint256);

    function open(address circuits, uint256 tokenId) external payable;

    function accountOf(address circuits, uint256 tokenId) external view returns (address);

    function isOpened(address circuits, uint256 tokenId) external view returns (bool);
}

/// @notice DeWEB file storage. Only the circuit NFT's owner (or the container itself) may write.
interface ISiteRegistry {
    function putFile(address container, string calldata path, string calldata contentType, bytes32 sha256Hash, bytes calldata data) external;

    function appendChunk(address container, string calldata path, uint256 expectIndex, bytes calldata data) external;

    function fileInfo(address container, string calldata path)
        external
        view
        returns (uint32 size, string memory contentType, bytes32 sha256Hash, uint40 updatedAt, uint256 chunkCount);
}

/// @notice Binds a `<circuit>.2.<processor>.tape` name to a container.
interface IDomainBinding {
    function monthlyFee() external view returns (uint256);

    function bind(string calldata name, address container, uint256 months) external payable;

    function isLive(string calldata name, address container) external view returns (bool);
}
