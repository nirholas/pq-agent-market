// SPDX-License-Identifier: MIT
pragma solidity 0.8.30;

import {IAccount} from "account-abstraction/interfaces/IAccount.sol";
import {IEntryPoint} from "account-abstraction/interfaces/IEntryPoint.sol";
import {PackedUserOperation} from "account-abstraction/interfaces/PackedUserOperation.sol";
import {IERC1271} from "@openzeppelin/contracts/interfaces/IERC1271.sol";
import {IMLDSAVerifier} from "../vendor/fireblocks-mldsa/IMLDSAVerifier.sol";

/// @title  PQAgentAccount: an ERC-4337 (EntryPoint v0.8) wallet controlled only by
///         an ML-DSA-44 (FIPS 204) key, for three.ws agents on BNB Smart Chain.
/// @notice Adapted from bnb-chain/erc4337-pqc-wallet-demo's PQAccount. That account
///         verifies through the PtolemyPQ precompile at 0x71, which is not active on
///         BSC mainnet yet (bnb-chain/bsc#3917). This one verifies in ordinary EVM
///         code through the vendored Fireblocks MLDSA44Verifier, so it works on
///         mainnet today, at ~1.23M gas per signature.
/// @dev    The key is bound at construction to `pkBlob`, a data contract holding the
///         verifier's expanded form of the public key. The blob is derived client-side
///         from a key generated from a fresh seed (vendor docs/SAFETY.md 3.1 shape b);
///         its CREATE2 address commits to its exact bytes.
///         ERC-1271 signatures are over `replaySafeHash(hash)`, an EIP-712 wrapper bound
///         to this account and chain, so one key's signature can never be replayed on
///         another account that shares the key.
///         The key can be rotated by the account itself. For ERC-1271 only, the previous
///         key stays valid for `ROTATION_GRACE`, so vouchers the account already handed
///         out can still be redeemed; UserOperations need the current key at once.
///         The verifier is UNAUDITED research code: hold small balances only.
contract PQAgentAccount is IAccount, IERC1271 {
    uint256 internal constant SIG_VALIDATION_FAILED = 1;
    uint256 internal constant SIG_BYTES = 2420;
    uint256 internal constant BLOB_BYTES = 20545;
    bytes4 internal constant ERC1271_MAGIC = 0x1626ba7e;
    /// @notice How long the previous key still signs ERC-1271 messages after a rotation:
    ///         as long as PQPaymentChannel's close delay, so no seller loses a voucher.
    uint256 public constant ROTATION_GRACE = 1 days;

    bytes32 internal constant DOMAIN_TYPEHASH =
        keccak256("EIP712Domain(string name,string version,uint256 chainId,address verifyingContract)");
    bytes32 internal constant MESSAGE_TYPEHASH = keccak256("PQAgentAccountMessage(bytes32 hash)");
    bytes32 internal constant NAME_HASH = keccak256("PQAgentAccount");
    bytes32 internal constant VERSION_HASH = keccak256("1");

    IEntryPoint public immutable entryPoint;
    IMLDSAVerifier public immutable verifier;

    /// @notice The current key blob.
    address public pkBlob;
    /// @notice The key blob before the last rotation, and until when it still signs ERC-1271.
    address public previousPkBlob;
    uint64 public previousValidUntil;

    struct Call {
        address target;
        uint256 value;
        bytes data;
    }

    event KeyRotated(address indexed previousBlob, address indexed newBlob, uint64 previousValidUntil);

    error OnlyEntryPoint();
    error OnlySelf();
    error BadBlob();
    error PrefundFailed();
    error CallFailed(uint256 index, bytes reason);

    modifier onlyEntryPoint() {
        if (msg.sender != address(entryPoint)) revert OnlyEntryPoint();
        _;
    }

    constructor(IEntryPoint entryPoint_, IMLDSAVerifier verifier_, address pkBlob_) {
        entryPoint = entryPoint_;
        verifier = verifier_;
        pkBlob = pkBlob_;
    }

    receive() external payable {}

    /// @inheritdoc IAccount
    function validateUserOp(PackedUserOperation calldata userOp, bytes32 userOpHash, uint256 missingAccountFunds)
        external
        onlyEntryPoint
        returns (uint256 validationData)
    {
        // userOpHash already commits to this account, the EntryPoint and the chain.
        validationData = _verifyWith(pkBlob, userOpHash, userOp.signature) ? 0 : SIG_VALIDATION_FAILED;
        if (missingAccountFunds != 0) {
            (bool paid,) = payable(msg.sender).call{value: missingAccountFunds}("");
            if (!paid) revert PrefundFailed();
        }
    }

    function execute(address target, uint256 value, bytes calldata data) external onlyEntryPoint {
        _call(0, target, value, data);
    }

    function executeBatch(Call[] calldata calls) external onlyEntryPoint {
        for (uint256 i; i < calls.length; ++i) {
            _call(i, calls[i].target, calls[i].value, calls[i].data);
        }
    }

    /// @notice Switch to a new key. Call it through `execute`/`executeBatch` on this
    ///         account (deploy the new blob with PQAgentFactory.deployBlob first, in the
    ///         same batch). The new blob must have been derived by the owner from a key
    ///         it generated (vendor docs/SAFETY.md 3.1 shape b).
    function rotateKey(address newPkBlob) external {
        if (msg.sender != address(this)) revert OnlySelf();
        if (newPkBlob.code.length != BLOB_BYTES || newPkBlob == pkBlob) revert BadBlob();
        uint64 until = uint64(block.timestamp + ROTATION_GRACE);
        previousPkBlob = pkBlob;
        previousValidUntil = until;
        pkBlob = newPkBlob;
        emit KeyRotated(previousPkBlob, newPkBlob, until);
    }

    /// @notice The hash this account's key actually signs for ERC-1271: `hash` wrapped in
    ///         EIP-712 with this account's address and chain id.
    function replaySafeHash(bytes32 hash) public view returns (bytes32) {
        bytes32 domainSeparator = keccak256(abi.encode(DOMAIN_TYPEHASH, NAME_HASH, VERSION_HASH, block.chainid, address(this)));
        return keccak256(abi.encodePacked("\x19\x01", domainSeparator, keccak256(abi.encode(MESSAGE_TYPEHASH, hash))));
    }

    /// @notice ERC-1271: lets contracts (the x402 payment channel) accept messages this
    ///         account signed with its ML-DSA-44 key over `replaySafeHash(hash)`.
    function isValidSignature(bytes32 hash, bytes calldata signature) external view returns (bytes4) {
        bytes32 h = replaySafeHash(hash);
        if (_verifyWith(pkBlob, h, signature)) return ERC1271_MAGIC;
        if (block.timestamp <= previousValidUntil && _verifyWith(previousPkBlob, h, signature)) return ERC1271_MAGIC;
        return bytes4(0xffffffff);
    }

    /// @dev The ERC-8004 identity registry mints an ERC-721 to this account.
    function onERC721Received(address, address, uint256, bytes calldata) external pure returns (bytes4) {
        return this.onERC721Received.selector;
    }

    function _verifyWith(address blob, bytes32 hash, bytes calldata signature) internal view returns (bool) {
        if (signature.length != SIG_BYTES || blob == address(0)) return false;
        try verifier.verify(blob, abi.encodePacked(hash), signature) returns (bool ok) {
            return ok;
        } catch {
            return false;
        }
    }

    function _call(uint256 index, address target, uint256 value, bytes calldata data) internal {
        (bool ok, bytes memory reason) = target.call{value: value}(data);
        if (!ok) revert CallFailed(index, reason);
    }
}
