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
///         The verifier is UNAUDITED research code: hold small balances only.
contract PQAgentAccount is IAccount, IERC1271 {
    uint256 internal constant SIG_VALIDATION_FAILED = 1;
    uint256 internal constant SIG_BYTES = 2420;
    bytes4 internal constant ERC1271_MAGIC = 0x1626ba7e;

    IEntryPoint public immutable entryPoint;
    IMLDSAVerifier public immutable verifier;
    address public immutable pkBlob;

    struct Call {
        address target;
        uint256 value;
        bytes data;
    }

    error OnlyEntryPoint();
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
        validationData = _isValid(userOpHash, userOp.signature) ? 0 : SIG_VALIDATION_FAILED;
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

    /// @notice ERC-1271: lets contracts (the x402 payment channel) accept vouchers
    ///         this account signed with its ML-DSA-44 key.
    function isValidSignature(bytes32 hash, bytes calldata signature) external view returns (bytes4) {
        return _isValid(hash, signature) ? ERC1271_MAGIC : bytes4(0xffffffff);
    }

    /// @dev The ERC-8004 identity registry mints an ERC-721 to this account.
    function onERC721Received(address, address, uint256, bytes calldata) external pure returns (bytes4) {
        return this.onERC721Received.selector;
    }

    function _isValid(bytes32 hash, bytes calldata signature) internal view returns (bool) {
        if (signature.length != SIG_BYTES) return false;
        try verifier.verify(pkBlob, abi.encodePacked(hash), signature) returns (bool ok) {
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
