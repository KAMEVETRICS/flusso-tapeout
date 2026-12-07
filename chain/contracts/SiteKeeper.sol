// SPDX-License-Identifier: MIT
pragma solidity 0.8.24;

import {Initializable} from "@openzeppelin/contracts/proxy/utils/Initializable.sol";
import {IERC721Receiver} from "@openzeppelin/contracts/token/ERC721/IERC721Receiver.sol";
import {Nonces} from "@openzeppelin/contracts/utils/Nonces.sol";
import {EIP712} from "@openzeppelin/contracts/utils/cryptography/EIP712.sol";
import {SignatureChecker} from "@openzeppelin/contracts/utils/cryptography/SignatureChecker.sol";
import {IDomainBinding, IOpener, ISiteRegistry, ITapeOutCircuits} from "./interfaces/ITapeOut.sol";

/// @title SiteKeeper
/// @notice Holds one publisher's home circuit NFT (and with it, its DeWEB site) and runs the
/// publisher's rule circuit once per check, per campaign. The rule's latches carry each campaign's
/// loop state (REPAIR, REPAIR, STRIP, HOLD), so the keeper, not Flusso, decides when a campaign is
/// approved or held. Spec: docs/superpowers/specs/2026-11-25-tapeout-receipts-design.md §6.7.
/// @dev Deployed as minimal clones by SiteKeeperFactory; the implementation is never initialized.
/// Authority-only actions also accept a relayed EIP-712 signature from the authority (an EOA or an
/// EIP-1271 contract wallet), so a publisher never needs OKB for gas. OpenZeppelin's EIP712 rebuilds
/// the domain separator with the clone's own address.
contract SiteKeeper is Initializable, IERC721Receiver, EIP712, Nonces {
    enum Status {
        None,
        Checking,
        Approved,
        Held,
        Published
    }

    struct Campaign {
        uint8 attempts;
        Status status;
        uint256 rule;
        bytes state;
    }

    /// @dev Check input version 1: 9 inputs, 7 outputs, 4 latches (docs/check-inputs-v1.md).
    uint32 internal constant RULE_INPUTS = 9;
    uint32 internal constant RULE_OUTPUTS = 7;
    uint32 internal constant RULE_LATCHES = 4;
    uint8 internal constant OUT_PUBLISH = 0x01;
    uint8 internal constant OUT_HOLD = 0x08;

    /// @dev X Layer's TapeOut site contracts (spec §4). Constants, so a clone cannot be misconfigured.
    IOpener internal constant OPENER = IOpener(0x536adD8F30f03b69f6fbF29d425A816A0dC50106);
    ISiteRegistry internal constant REGISTRY = ISiteRegistry(0xd6EFb7adCc9c83dC4924Ad56f6a8E4e969b9ADB6);
    IDomainBinding internal constant BINDING = IDomainBinding(0x68809Fd2fb343aA57D0aeB7f33Defe477c9666f9);
    string internal constant INDEX_PATH = "index.html";

    bytes32 internal constant SET_RULE_TYPEHASH = keccak256("SetRule(uint256 circuitId,uint256 nonce,uint256 deadline)");
    bytes32 internal constant SET_OPERATOR_TYPEHASH = keccak256("SetOperator(address operator,uint256 nonce,uint256 deadline)");
    bytes32 internal constant WITHDRAW_TYPEHASH = keccak256("WithdrawCircuit(uint256 nonce,uint256 deadline)");

    address public processor;
    uint256 public homeCircuitId;
    address public authority;
    address public operator;
    uint256 public rule;
    /// @notice True once the authority has taken its circuit (and site) out of the keeper.
    bool public withdrawn;

    mapping(bytes16 => Campaign) internal _campaigns;

    event RuleChanged(uint256 circuitId);
    event OperatorChanged(address operator);
    event Checked(bytes16 indexed campaignId, uint8 attempt, uint256 rule, bytes data, bytes output);
    event Receipt(bytes16 indexed campaignId, string[] files, bytes32[] sha256s);
    event CircuitWithdrawn(address to);

    error NotOperator();
    error NotAuthority();
    error BadRuleShape();
    error BadInput();
    error BadOutput();
    error CampaignClosed();
    error UnexpectedToken();
    error ZeroAddress();
    error NotApproved();
    error BadFileName();
    error ReceiptMismatch();
    error ExpiredSignature();
    error BadSignature();
    error Withdrawn();

    modifier onlyAuthority() {
        if (msg.sender != authority) revert NotAuthority();
        _;
    }

    modifier onlyOperatorOrAuthority() {
        if (msg.sender != operator && msg.sender != authority) revert NotOperator();
        _;
    }

    /// @dev After withdrawal the keeper no longer holds the circuit, so it refuses every check and write.
    modifier notWithdrawn() {
        if (withdrawn) revert Withdrawn();
        _;
    }

    constructor() EIP712("FlussoSiteKeeper", "1") {
        _disableInitializers();
    }

    function initialize(address processor_, uint256 homeCircuitId_, address authority_, address operator_) external initializer {
        if (processor_ == address(0) || authority_ == address(0)) revert ZeroAddress();
        processor = processor_;
        homeCircuitId = homeCircuitId_;
        authority = authority_;
        operator = operator_;
        _setRule(homeCircuitId_);
        emit OperatorChanged(operator_);
    }

    // ---------------------------------------------------------------------------------------------
    // Authority
    // ---------------------------------------------------------------------------------------------

    function setRule(uint256 circuitId) external onlyAuthority {
        _setRule(circuitId);
    }

    /// @notice Change or revoke (address(0)) the operator allowed to run checks and publish.
    function setOperator(address newOperator) external onlyAuthority {
        _setOperator(newOperator);
    }

    /// @notice Take the home circuit NFT, and with it the site, out of the keeper to the authority.
    function withdrawCircuit() external onlyAuthority {
        _withdraw();
    }

    // Relayed versions: anyone may submit the authority's signature (Flusso pays the gas).

    function setRuleBySig(uint256 circuitId, uint256 deadline, bytes calldata sig) external {
        _useAuthoritySignature(keccak256(abi.encode(SET_RULE_TYPEHASH, circuitId, nonces(authority), deadline)), deadline, sig);
        _setRule(circuitId);
    }

    function setOperatorBySig(address newOperator, uint256 deadline, bytes calldata sig) external {
        _useAuthoritySignature(keccak256(abi.encode(SET_OPERATOR_TYPEHASH, newOperator, nonces(authority), deadline)), deadline, sig);
        _setOperator(newOperator);
    }

    function withdrawCircuitBySig(uint256 deadline, bytes calldata sig) external {
        _useAuthoritySignature(keccak256(abi.encode(WITHDRAW_TYPEHASH, nonces(authority), deadline)), deadline, sig);
        _withdraw();
    }

    // ---------------------------------------------------------------------------------------------
    // Checks
    // ---------------------------------------------------------------------------------------------

    /// @notice Run the campaign's rule once on the measured inputs (9 bits in 2 bytes).
    /// The rule in force at a campaign's first check stays pinned to that campaign.
    function check(bytes16 campaignId, bytes calldata data) external onlyOperatorOrAuthority notWithdrawn returns (bytes memory output) {
        if (data.length != 2 || (uint8(data[1]) & 0xFE) != 0) revert BadInput();
        Campaign storage c = _campaigns[campaignId];
        if (c.status == Status.Approved || c.status == Status.Held || c.status == Status.Published) revert CampaignClosed();
        if (c.attempts == 0) {
            c.rule = rule;
            c.status = Status.Checking;
            c.state = hex"00";
        }

        bytes memory newState;
        (newState, output) = ITapeOutCircuits(processor).step(c.rule, c.state, data);
        if (output.length == 0) revert BadOutput();

        c.state = newState;
        c.attempts += 1;
        uint8 decision = uint8(output[0]);
        if (decision & OUT_PUBLISH != 0) c.status = Status.Approved;
        else if (decision & OUT_HOLD != 0) c.status = Status.Held;

        emit Checked(campaignId, c.attempts, c.rule, data, output);
    }

    function campaign(bytes16 campaignId) external view returns (uint8 attempts, Status status, uint256 pinnedRule, bytes memory state) {
        Campaign storage c = _campaigns[campaignId];
        return (c.attempts, c.status, c.rule, c.state);
    }

    // ---------------------------------------------------------------------------------------------
    // Receipts: written once per approved campaign, only under c/<campaignId>/
    // ---------------------------------------------------------------------------------------------

    /// @notice "c/<32 lowercase hex of campaignId>/<fileName>". Reverts on an unsafe file name.
    function receiptPath(bytes16 campaignId, string calldata fileName) public pure returns (string memory) {
        _checkFileName(fileName);
        return string.concat("c/", _hex32(campaignId), "/", fileName);
    }

    /// @notice Start (or restart) one receipt file. Replaces the whole file if it already exists.
    function beginReceipt(bytes16 campaignId, string calldata fileName, string calldata contentType, bytes32 sha256Hash, bytes calldata firstChunk)
        external
        onlyOperatorOrAuthority
        notWithdrawn
    {
        _requireApproved(campaignId);
        REGISTRY.putFile(container(), receiptPath(campaignId, fileName), contentType, sha256Hash, firstChunk);
    }

    function appendReceipt(bytes16 campaignId, string calldata fileName, uint256 expectIndex, bytes calldata chunk) external onlyOperatorOrAuthority notWithdrawn {
        _requireApproved(campaignId);
        REGISTRY.appendChunk(container(), receiptPath(campaignId, fileName), expectIndex, chunk);
    }

    /// @notice Seal the receipt: every listed file must be stored with the listed SHA-256. After this,
    /// the campaign is Published and its files can never be written again.
    function finishReceipt(bytes16 campaignId, string[] calldata fileNames, bytes32[] calldata sha256s) external onlyOperatorOrAuthority notWithdrawn {
        _requireApproved(campaignId);
        if (fileNames.length == 0 || fileNames.length != sha256s.length) revert ReceiptMismatch();
        address site = container();
        for (uint256 i = 0; i < fileNames.length; i++) {
            (uint32 size,, bytes32 stored,,) = REGISTRY.fileInfo(site, receiptPath(campaignId, fileNames[i]));
            if (size == 0 || stored != sha256s[i]) revert ReceiptMismatch();
        }
        _campaigns[campaignId].status = Status.Published;
        emit Receipt(campaignId, fileNames, sha256s);
    }

    /// @notice The site's index page: the one path outside c/<id>/ the keeper may write, and rewrite.
    function writeIndex(string calldata contentType, bytes32 sha256Hash, bytes calldata firstChunk) external onlyOperatorOrAuthority notWithdrawn {
        REGISTRY.putFile(container(), INDEX_PATH, contentType, sha256Hash, firstChunk);
    }

    function appendIndex(uint256 expectIndex, bytes calldata chunk) external onlyOperatorOrAuthority notWithdrawn {
        REGISTRY.appendChunk(container(), INDEX_PATH, expectIndex, chunk);
    }

    // ---------------------------------------------------------------------------------------------
    // Site
    // ---------------------------------------------------------------------------------------------

    /// @notice Open the home circuit's container (the opener's fee is forwarded from msg.value).
    function openSite() external payable onlyOperatorOrAuthority notWithdrawn {
        OPENER.open{value: msg.value}(processor, homeCircuitId);
    }

    /// @notice Bind or renew the site's name for the home container.
    function bindName(string calldata name, uint256 months) external payable onlyOperatorOrAuthority notWithdrawn {
        BINDING.bind{value: msg.value}(name, container(), months);
    }

    function container() public view returns (address) {
        return OPENER.accountOf(processor, homeCircuitId);
    }

    // ---------------------------------------------------------------------------------------------
    // Home circuit NFT
    // ---------------------------------------------------------------------------------------------

    /// @dev Accept only this keeper's own home circuit, from its processor.
    function onERC721Received(address, address, uint256 tokenId, bytes calldata) external view returns (bytes4) {
        if (msg.sender != processor || tokenId != homeCircuitId) revert UnexpectedToken();
        return IERC721Receiver.onERC721Received.selector;
    }

    // ---------------------------------------------------------------------------------------------
    // Internal
    // ---------------------------------------------------------------------------------------------

    function _setRule(uint256 circuitId) internal {
        (uint32 nIn, uint32 nOut, uint32 nState,) = ITapeOutCircuits(processor).circuitInfo(circuitId);
        if (nIn != RULE_INPUTS || nOut != RULE_OUTPUTS || nState != RULE_LATCHES) revert BadRuleShape();
        rule = circuitId;
        emit RuleChanged(circuitId);
    }

    function _setOperator(address newOperator) internal {
        operator = newOperator;
        emit OperatorChanged(newOperator);
    }

    /// @dev Checks the deadline and the authority's signature over `structHash` (which embeds the
    /// authority's current nonce), then consumes that nonce so the signature cannot be replayed.
    function _useAuthoritySignature(bytes32 structHash, uint256 deadline, bytes calldata sig) internal {
        if (block.timestamp > deadline) revert ExpiredSignature();
        if (!SignatureChecker.isValidSignatureNow(authority, _hashTypedDataV4(structHash), sig)) revert BadSignature();
        _useNonce(authority);
    }

    function _withdraw() internal {
        withdrawn = true;
        ITapeOutCircuits(processor).safeTransferFrom(address(this), authority, homeCircuitId);
        emit CircuitWithdrawn(authority);
    }

    function _requireApproved(bytes16 campaignId) internal view {
        if (_campaigns[campaignId].status != Status.Approved) revert NotApproved();
    }

    /// @dev 1–64 characters from [a-z0-9.-], and never "..".
    function _checkFileName(string calldata fileName) internal pure {
        bytes calldata b = bytes(fileName);
        if (b.length == 0 || b.length > 64) revert BadFileName();
        for (uint256 i = 0; i < b.length; i++) {
            bytes1 ch = b[i];
            bool ok = (ch >= "a" && ch <= "z") || (ch >= "0" && ch <= "9") || ch == "-" || ch == ".";
            if (!ok) revert BadFileName();
            if (ch == "." && i + 1 < b.length && b[i + 1] == ".") revert BadFileName();
        }
    }

    function _hex32(bytes16 value) internal pure returns (string memory) {
        bytes16 digits = "0123456789abcdef";
        bytes memory out = new bytes(32);
        for (uint256 i = 0; i < 16; i++) {
            uint8 v = uint8(value[i]);
            out[2 * i] = digits[v >> 4];
            out[2 * i + 1] = digits[v & 0x0f];
        }
        return string(out);
    }
}
