// SPDX-License-Identifier: MIT
pragma solidity 0.8.30;

import {IEntryPoint} from "account-abstraction/interfaces/IEntryPoint.sol";
import {Create2} from "@openzeppelin/contracts/utils/Create2.sol";
import {IMLDSAVerifier} from "../vendor/fireblocks-mldsa/IMLDSAVerifier.sol";
import {PQAgentAccount} from "./PQAgentAccount.sol";

/// @title  PQAgentFactory: deploys an agent's public-key blob and its PQAgentAccount
///         at CREATE2 addresses, so the wallet address is known before it exists.
/// @notice Both deployments are idempotent and open to anyone: the blob's address
///         commits to its exact bytes, and the account's address commits to the blob,
///         so a front-runner can only deploy exactly what the owner would have.
contract PQAgentFactory {
    uint256 public constant BLOB_BYTES = 20545;

    IEntryPoint public immutable entryPoint;
    IMLDSAVerifier public immutable verifier;

    event BlobDeployed(address indexed blob);
    event AccountCreated(address indexed account, address indexed blob, bytes32 salt);

    error BadBlob();

    constructor(IEntryPoint entryPoint_, IMLDSAVerifier verifier_) {
        entryPoint = entryPoint_;
        verifier = verifier_;
    }

    /// @notice Data-contract init code for a blob: a 12-byte loader that returns the
    ///         bytes that follow it as the deployed code.
    function blobInitCode(bytes calldata blob) public pure returns (bytes memory) {
        if (blob.length != BLOB_BYTES || blob[0] != 0x00) revert BadBlob();
        return abi.encodePacked(hex"61", uint16(blob.length), hex"80600c6000396000f3", blob);
    }

    function blobAddress(bytes calldata blob) public view returns (address) {
        return Create2.computeAddress(bytes32(0), keccak256(blobInitCode(blob)));
    }

    function deployBlob(bytes calldata blob) public returns (address blobAddr) {
        bytes memory init = blobInitCode(blob);
        blobAddr = Create2.computeAddress(bytes32(0), keccak256(init));
        if (blobAddr.code.length == 0) {
            Create2.deploy(0, bytes32(0), init);
            emit BlobDeployed(blobAddr);
        }
    }

    function getAddress(address pkBlob, bytes32 salt) public view returns (address) {
        bytes32 initHash = keccak256(
            abi.encodePacked(type(PQAgentAccount).creationCode, abi.encode(entryPoint, verifier, pkBlob))
        );
        return Create2.computeAddress(salt, initHash);
    }

    /// @notice Deploy the blob (if needed) and the account (if needed). Used as the
    ///         ERC-4337 initCode of an agent's first UserOperation, so the account
    ///         pays for its own setup out of its prefund.
    function createAccount(bytes calldata blob, bytes32 salt) external returns (PQAgentAccount account) {
        address pkBlob = deployBlob(blob);
        address predicted = getAddress(pkBlob, salt);
        if (predicted.code.length != 0) return PQAgentAccount(payable(predicted));
        account = new PQAgentAccount{salt: salt}(entryPoint, verifier, pkBlob);
        emit AccountCreated(address(account), pkBlob, salt);
    }
}
