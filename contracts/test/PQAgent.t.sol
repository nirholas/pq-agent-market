// SPDX-License-Identifier: MIT
pragma solidity 0.8.30;

import {Test, console} from "forge-std/Test.sol";
import {EntryPoint} from "account-abstraction/core/EntryPoint.sol";
import {IEntryPoint} from "account-abstraction/interfaces/IEntryPoint.sol";
import {PackedUserOperation} from "account-abstraction/interfaces/PackedUserOperation.sol";
import {ERC20} from "@openzeppelin/contracts/token/ERC20/ERC20.sol";
import {IERC20} from "@openzeppelin/contracts/token/ERC20/IERC20.sol";
import {MLDSA44Verifier} from "../vendor/fireblocks-mldsa/MLDSA44Verifier.sol";
import {IMLDSAVerifier} from "../vendor/fireblocks-mldsa/IMLDSAVerifier.sol";
import {PQAgentAccount} from "../src/PQAgentAccount.sol";
import {PQAgentFactory} from "../src/PQAgentFactory.sol";
import {PQPaymentChannel} from "../src/PQPaymentChannel.sol";

contract MockUSDC is ERC20 {
    constructor() ERC20("USD Coin", "USDC") {}

    function mint(address to, uint256 amount) external {
        _mint(to, amount);
    }
}

contract PQAgentTest is Test {
    EntryPoint ep;
    MLDSA44Verifier verifier;
    PQAgentFactory factory;
    PQPaymentChannel ch;
    MockUSDC usdc;

    bytes32 constant SEED = keccak256("agent-ada");
    bytes32 constant OTHER_SEED = keccak256("agent-bo");
    address constant HELPER = address(0xF1600);
    address payable bundler = payable(address(0xB0B));
    address payee = address(0xCAFE);

    function setUp() public {
        ep = new EntryPoint();
        string memory hexFile = vm.trim(vm.readFile("vendor/fireblocks-mldsa/f1600_170.hex"));
        vm.etch(HELPER, vm.parseBytes(string.concat("0x", hexFile)));
        verifier = new MLDSA44Verifier(HELPER);
        factory = new PQAgentFactory(IEntryPoint(address(ep)), IMLDSAVerifier(address(verifier)));
        ch = new PQPaymentChannel(1 days);
        usdc = new MockUSDC();
    }

    // ---------------------------------------------------------------- helpers

    function _key(bytes32 seed) internal returns (bytes memory pk, bytes memory blob) {
        string[] memory cmd = new string[](4);
        cmd[0] = "node";
        cmd[1] = "../scripts/ffi.mjs";
        cmd[2] = "key";
        cmd[3] = vm.toString(seed);
        (pk, blob) = abi.decode(vm.ffi(cmd), (bytes, bytes));
    }

    function _sign(bytes32 seed, bytes32 digest) internal returns (bytes memory sig) {
        string[] memory cmd = new string[](5);
        cmd[0] = "node";
        cmd[1] = "../scripts/ffi.mjs";
        cmd[2] = "sign";
        cmd[3] = vm.toString(seed);
        cmd[4] = vm.toString(digest);
        sig = abi.decode(vm.ffi(cmd), (bytes));
    }

    function _op(address sender, uint256 nonce, bytes memory initCode, bytes memory callData, uint256 vgl)
        internal
        pure
        returns (PackedUserOperation memory op)
    {
        op.sender = sender;
        op.nonce = nonce;
        op.initCode = initCode;
        op.callData = callData;
        op.accountGasLimits = bytes32((vgl << 128) | 400_000);
        op.preVerificationGas = 100_000;
        op.gasFees = bytes32((uint256(1 gwei) << 128) | 1 gwei);
    }

    function _submit(PackedUserOperation memory op, bytes32 seed) internal returns (uint256 gasUsed) {
        op.signature = _sign(seed, ep.getUserOpHash(op));
        PackedUserOperation[] memory ops = new PackedUserOperation[](1);
        ops[0] = op;
        vm.prank(bundler, bundler);
        uint256 g = gasleft();
        ep.handleOps(ops, bundler);
        gasUsed = g - gasleft();
    }

    function _deploy(bytes32 seed) internal returns (PQAgentAccount acct) {
        return _deploySalted(seed, bytes32(0));
    }

    function _deploySalted(bytes32 seed, bytes32 salt) internal returns (PQAgentAccount acct) {
        (, bytes memory blob) = _key(seed);
        address predicted = factory.getAddress(factory.blobAddress(blob), salt);
        vm.deal(predicted, 1 ether);
        bytes memory initCode = abi.encodePacked(address(factory), abi.encodeCall(factory.createAccount, (blob, salt)));
        bytes memory callData = abi.encodeCall(PQAgentAccount.execute, (predicted, 0, ""));
        uint256 gasUsed = _submit(_op(predicted, 0, initCode, callData, 9_000_000), seed);
        console.log("deploy UserOp (blob + account + PQ validation) gas:", gasUsed);
        acct = PQAgentAccount(payable(predicted));
        assertGt(address(acct).code.length, 0);
    }

    // ------------------------------------------------------------------ tests

    function test_blobMatchesFfiAndIsBound() public {
        (, bytes memory blob) = _key(SEED);
        PQAgentAccount acct = _deploy(SEED);
        assertEq(acct.pkBlob().code, blob);
        assertEq(address(acct.verifier()), address(verifier));
    }

    function test_deployThenTransferWithPQSignature() public {
        PQAgentAccount acct = _deploy(SEED);
        address recipient = address(0xBEEF);
        bytes memory callData = abi.encodeCall(PQAgentAccount.execute, (recipient, 0.01 ether, ""));
        uint256 gasUsed = _submit(_op(address(acct), 1, "", callData, 2_000_000), SEED);
        console.log("transfer UserOp gas:", gasUsed);
        assertEq(recipient.balance, 0.01 ether);
    }

    function test_wrongKeyIsRejected() public {
        PQAgentAccount acct = _deploy(SEED);
        PackedUserOperation memory op =
            _op(address(acct), 1, "", abi.encodeCall(PQAgentAccount.execute, (address(0xBEEF), 1, "")), 2_000_000);
        op.signature = _sign(OTHER_SEED, ep.getUserOpHash(op));
        PackedUserOperation[] memory ops = new PackedUserOperation[](1);
        ops[0] = op;
        vm.prank(bundler, bundler);
        vm.expectRevert(abi.encodeWithSelector(IEntryPoint.FailedOp.selector, 0, "AA24 signature error"));
        ep.handleOps(ops, bundler);
    }

    function test_onlyEntryPointCanExecute() public {
        PQAgentAccount acct = _deploy(SEED);
        vm.expectRevert(PQAgentAccount.OnlyEntryPoint.selector);
        acct.execute(address(this), 1, "");
    }

    function test_erc1271() public {
        PQAgentAccount acct = _deploy(SEED);
        bytes32 h = keccak256("hello");
        assertEq(acct.isValidSignature(h, _sign(SEED, acct.replaySafeHash(h))), bytes4(0x1626ba7e));
        assertEq(acct.isValidSignature(h, _sign(OTHER_SEED, acct.replaySafeHash(h))), bytes4(0xffffffff));
        // a signature over the raw hash is not accepted: it must be bound to this account
        assertEq(acct.isValidSignature(h, _sign(SEED, h)), bytes4(0xffffffff));
        assertEq(acct.isValidSignature(h, hex"00"), bytes4(0xffffffff));
    }

    function test_channelDepositRedeemWithPQVoucher() public {
        PQAgentAccount acct = _deploy(SEED);
        usdc.mint(address(acct), 10e18);

        // approve + deposit in one batched UserOperation
        PQAgentAccount.Call[] memory calls = new PQAgentAccount.Call[](2);
        calls[0] = PQAgentAccount.Call(address(usdc), 0, abi.encodeCall(IERC20.approve, (address(ch), type(uint256).max)));
        calls[1] = PQAgentAccount.Call(address(ch), 0, abi.encodeCall(PQPaymentChannel.deposit, (payee, IERC20(address(usdc)), 1e18)));
        uint256 gasUsed = _submit(_op(address(acct), 1, "", abi.encodeCall(PQAgentAccount.executeBatch, (calls)), 2_000_000), SEED);
        console.log("approve+deposit UserOp gas:", gasUsed);
        assertEq(ch.channel(address(acct), payee, address(usdc)).deposit, 1e18);

        // three vouchers off-chain; only the latest is redeemed
        uint256 cumulative = 0.003e18;
        bytes memory sig = _sign(SEED, acct.replaySafeHash(ch.voucherDigest(address(acct), payee, address(usdc), cumulative)));
        uint256 g = gasleft();
        ch.redeem(address(acct), payee, IERC20(address(usdc)), cumulative, sig);
        console.log("redeem (ERC-1271 ML-DSA check) gas:", g - gasleft());
        assertEq(usdc.balanceOf(payee), cumulative);

        vm.expectRevert(PQPaymentChannel.NothingToRedeem.selector);
        ch.redeem(address(acct), payee, IERC20(address(usdc)), cumulative, sig);

        bytes memory tooMuch = _sign(SEED, acct.replaySafeHash(ch.voucherDigest(address(acct), payee, address(usdc), 2e18)));
        vm.expectRevert(PQPaymentChannel.ExceedsDeposit.selector);
        ch.redeem(address(acct), payee, IERC20(address(usdc)), 2e18, tooMuch);

        bytes memory forged = _sign(OTHER_SEED, acct.replaySafeHash(ch.voucherDigest(address(acct), payee, address(usdc), 0.004e18)));
        vm.expectRevert(PQPaymentChannel.BadVoucher.selector);
        ch.redeem(address(acct), payee, IERC20(address(usdc)), 0.004e18, forged);

        // a voucher for another payee cannot be moved onto this channel
        bytes memory otherPayee = _sign(SEED, acct.replaySafeHash(ch.voucherDigest(address(acct), address(0xD00D), address(usdc), 0.004e18)));
        vm.expectRevert(PQPaymentChannel.BadVoucher.selector);
        ch.redeem(address(acct), payee, IERC20(address(usdc)), 0.004e18, otherPayee);
    }

    function test_channelCloseAndWithdraw() public {
        address payer = address(0xA11CE);
        usdc.mint(payer, 5e18);
        vm.startPrank(payer);
        usdc.approve(address(ch), type(uint256).max);
        ch.deposit(payee, IERC20(address(usdc)), 2e18);
        ch.startClose(payee, IERC20(address(usdc)));
        vm.expectRevert(PQPaymentChannel.TooEarly.selector);
        ch.withdraw(payee, IERC20(address(usdc)));
        vm.warp(block.timestamp + 1 days);
        ch.withdraw(payee, IERC20(address(usdc)));
        vm.stopPrank();
        assertEq(usdc.balanceOf(payer), 5e18);
    }

    function test_ecdsaPayerVoucher() public {
        (address payer, uint256 pkey) = makeAddrAndKey("eoa-payer");
        usdc.mint(payer, 1e18);
        vm.startPrank(payer);
        usdc.approve(address(ch), type(uint256).max);
        ch.deposit(payee, IERC20(address(usdc)), 1e18);
        vm.stopPrank();
        (uint8 v, bytes32 r, bytes32 s) = vm.sign(pkey, ch.voucherDigest(payer, payee, address(usdc), 0.5e18));
        ch.redeem(payer, payee, IERC20(address(usdc)), 0.5e18, abi.encodePacked(r, s, v));
        assertEq(usdc.balanceOf(payee), 0.5e18);
    }

    function test_erc1271SignatureCannotBeReplayedOnAnotherAccountWithTheSameKey() public {
        PQAgentAccount a = _deploySalted(SEED, bytes32(0));
        PQAgentAccount b = _deploySalted(SEED, bytes32(uint256(1)));
        assertEq(a.pkBlob(), b.pkBlob(), "same key");
        bytes32 h = keccak256("permit");
        bytes memory sigForA = _sign(SEED, a.replaySafeHash(h));
        assertEq(a.isValidSignature(h, sigForA), bytes4(0x1626ba7e));
        assertEq(b.isValidSignature(h, sigForA), bytes4(0xffffffff));
    }

    function test_rotateKeyOnlyBySelf() public {
        PQAgentAccount acct = _deploy(SEED);
        vm.expectRevert(PQAgentAccount.OnlySelf.selector);
        acct.rotateKey(address(0x1234));
    }

    function _rotate(PQAgentAccount acct, uint256 nonce, bytes32 newSeed) internal returns (address newBlob) {
        (, bytes memory blob) = _key(newSeed);
        newBlob = factory.blobAddress(blob);
        PQAgentAccount.Call[] memory calls = new PQAgentAccount.Call[](2);
        calls[0] = PQAgentAccount.Call(address(factory), 0, abi.encodeCall(PQAgentFactory.deployBlob, (blob)));
        calls[1] = PQAgentAccount.Call(address(acct), 0, abi.encodeCall(PQAgentAccount.rotateKey, (newBlob)));
        PackedUserOperation memory op = _op(address(acct), nonce, "", abi.encodeCall(PQAgentAccount.executeBatch, (calls)), 2_000_000);
        op.accountGasLimits = bytes32((uint256(2_000_000) << 128) | 6_000_000); // the 20 KB blob deploy needs ~4.4M
        uint256 gasUsed = _submit(op, SEED);
        console.log("rotate key UserOp (new blob + rotate) gas:", gasUsed);
        assertEq(acct.pkBlob(), newBlob, "rotation took effect");
    }

    function test_rotateKey_newKeyControlsUserOps_oldKeyKeepsErc1271ForTheGracePeriod() public {
        PQAgentAccount acct = _deploy(SEED);
        address oldBlob = acct.pkBlob();
        address newBlob = _rotate(acct, 1, OTHER_SEED);
        assertEq(acct.pkBlob(), newBlob);
        assertEq(acct.previousPkBlob(), oldBlob);

        PackedUserOperation memory op =
            _op(address(acct), 2, "", abi.encodeCall(PQAgentAccount.execute, (address(0xBEEF), 1, "")), 2_000_000);
        op.signature = _sign(SEED, ep.getUserOpHash(op));
        PackedUserOperation[] memory ops = new PackedUserOperation[](1);
        ops[0] = op;
        vm.prank(bundler, bundler);
        vm.expectRevert(abi.encodeWithSelector(IEntryPoint.FailedOp.selector, 0, "AA24 signature error"));
        ep.handleOps(ops, bundler);
        _submit(_op(address(acct), 2, "", abi.encodeCall(PQAgentAccount.execute, (address(0xBEEF), 1, "")), 2_000_000), OTHER_SEED);
        assertEq(address(0xBEEF).balance, 1);

        bytes32 h = keccak256("voucher");
        bytes memory oldSig = _sign(SEED, acct.replaySafeHash(h));
        bytes memory newSig = _sign(OTHER_SEED, acct.replaySafeHash(h));
        assertEq(acct.isValidSignature(h, oldSig), bytes4(0x1626ba7e));
        assertEq(acct.isValidSignature(h, newSig), bytes4(0x1626ba7e));
        vm.warp(block.timestamp + acct.ROTATION_GRACE() + 1);
        assertEq(acct.isValidSignature(h, oldSig), bytes4(0xffffffff));
        assertEq(acct.isValidSignature(h, newSig), bytes4(0x1626ba7e));
    }

    function test_sellerRedeemsAnOldKeyVoucherAfterTheRotation() public {
        PQAgentAccount acct = _deploy(SEED);
        usdc.mint(address(acct), 1e18);
        PQAgentAccount.Call[] memory calls = new PQAgentAccount.Call[](2);
        calls[0] = PQAgentAccount.Call(address(usdc), 0, abi.encodeCall(IERC20.approve, (address(ch), type(uint256).max)));
        calls[1] = PQAgentAccount.Call(address(ch), 0, abi.encodeCall(PQPaymentChannel.deposit, (payee, IERC20(address(usdc)), 1e18)));
        _submit(_op(address(acct), 1, "", abi.encodeCall(PQAgentAccount.executeBatch, (calls)), 2_000_000), SEED);
        bytes memory sig = _sign(SEED, acct.replaySafeHash(ch.voucherDigest(address(acct), payee, address(usdc), 0.3e18)));
        _rotate(acct, 2, OTHER_SEED); // the payer rotates right after paying
        ch.redeem(address(acct), payee, IERC20(address(usdc)), 0.3e18, sig);
        assertEq(usdc.balanceOf(payee), 0.3e18);
    }

    function test_rotateKeyRejectsNonBlobs() public {
        PQAgentAccount acct = _deploy(SEED);
        address current = acct.pkBlob();
        PQAgentAccount.Call[] memory calls = new PQAgentAccount.Call[](1);
        calls[0] = PQAgentAccount.Call(address(acct), 0, abi.encodeCall(PQAgentAccount.rotateKey, (current)));
        PackedUserOperation memory op = _op(address(acct), 1, "", abi.encodeCall(PQAgentAccount.executeBatch, (calls)), 2_000_000);
        op.signature = _sign(SEED, ep.getUserOpHash(op));
        PackedUserOperation[] memory ops = new PackedUserOperation[](1);
        ops[0] = op;
        vm.prank(bundler, bundler);
        ep.handleOps(ops, bundler); // the inner call reverts with BadBlob; the key is unchanged
        assertEq(acct.pkBlob(), current);
    }

    // ---------------------------------------------------------------- recovery

    function _selfCall(PQAgentAccount acct, uint256 nonce, bytes memory data, bytes32 signer) internal {
        _submit(_op(address(acct), nonce, "", abi.encodeCall(PQAgentAccount.execute, (address(acct), 0, data)), 2_000_000), signer);
    }

    function _deployedBlob(bytes32 seed) internal returns (address blobAddr) {
        (, bytes memory blob) = _key(seed);
        blobAddr = factory.deployBlob(blob);
    }

    function test_guardianRecoversALostKeyAfterTheDelay() public {
        PQAgentAccount acct = _deploy(SEED);
        address guardian = makeAddr("guardian");
        _selfCall(acct, 1, abi.encodeCall(PQAgentAccount.setGuardian, (guardian, 2 days)), SEED);
        assertEq(acct.guardian(), guardian);

        // SEED is "lost": the guardian proposes OTHER_SEED's blob
        address newBlob = _deployedBlob(OTHER_SEED);
        vm.prank(makeAddr("stranger"));
        vm.expectRevert(PQAgentAccount.OnlyGuardian.selector);
        acct.startRecovery(newBlob);
        vm.prank(guardian);
        acct.startRecovery(newBlob);

        vm.expectRevert(PQAgentAccount.RecoveryNotReady.selector);
        acct.completeRecovery();
        vm.warp(block.timestamp + 2 days);
        acct.completeRecovery(); // anyone may finish it
        assertEq(acct.pkBlob(), newBlob);

        // the recovered key controls the wallet
        _submit(_op(address(acct), 2, "", abi.encodeCall(PQAgentAccount.execute, (address(0xBEEF), 1, "")), 2_000_000), OTHER_SEED);
        assertEq(address(0xBEEF).balance, 1);
    }

    function test_ownerCancelsAHostileRecovery() public {
        PQAgentAccount acct = _deploy(SEED);
        address guardian = makeAddr("guardian");
        _selfCall(acct, 1, abi.encodeCall(PQAgentAccount.setGuardian, (guardian, 3 days)), SEED);
        address attackerBlob = _deployedBlob(OTHER_SEED);
        vm.prank(guardian);
        acct.startRecovery(attackerBlob);
        _selfCall(acct, 2, abi.encodeCall(PQAgentAccount.cancelRecovery, ()), SEED);
        assertEq(acct.pendingRecoveryBlob(), address(0));
        vm.warp(block.timestamp + 3 days);
        vm.expectRevert(PQAgentAccount.NoRecovery.selector);
        acct.completeRecovery();
        assertTrue(acct.pkBlob() != attackerBlob);
    }

    function test_guardianRulesAndLimits() public {
        PQAgentAccount acct = _deploy(SEED);
        address guardian = makeAddr("guardian");
        vm.expectRevert(PQAgentAccount.OnlySelf.selector);
        acct.setGuardian(guardian, 2 days); // not a self-call
        vm.prank(guardian);
        vm.expectRevert(PQAgentAccount.OnlyGuardian.selector);
        acct.startRecovery(address(0x1234)); // no guardian set yet

        // a delay under MIN_RECOVERY_DELAY is refused (the inner call reverts; nothing changes)
        _selfCall(acct, 1, abi.encodeCall(PQAgentAccount.setGuardian, (guardian, 1 days)), SEED);
        assertEq(acct.guardian(), address(0));

        _selfCall(acct, 2, abi.encodeCall(PQAgentAccount.setGuardian, (guardian, 2 days)), SEED);
        vm.prank(guardian);
        vm.expectRevert(PQAgentAccount.BadBlob.selector);
        acct.startRecovery(address(0x1234)); // not a key blob

        // removing the guardian cancels a pending recovery
        address newBlob = _deployedBlob(OTHER_SEED);
        vm.prank(guardian);
        acct.startRecovery(newBlob);
        _selfCall(acct, 3, abi.encodeCall(PQAgentAccount.setGuardian, (address(0), 0)), SEED);
        assertEq(acct.pendingRecoveryBlob(), address(0));
        assertEq(acct.guardian(), address(0));
    }
}
