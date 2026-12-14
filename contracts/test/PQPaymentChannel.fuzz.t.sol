// SPDX-License-Identifier: MIT
pragma solidity 0.8.30;

// Fuzz and invariant tests for the money-holding contract. Payers here are EOAs (ECDSA),
// which keeps thousands of runs fast; the ML-DSA-44 path through ERC-1271 is covered
// end to end in PQAgent.t.sol and checks the same `isValidSignatureNow` call.

import {Test} from "forge-std/Test.sol";
import {ERC20} from "@openzeppelin/contracts/token/ERC20/ERC20.sol";
import {IERC20} from "@openzeppelin/contracts/token/ERC20/IERC20.sol";
import {PQPaymentChannel} from "../src/PQPaymentChannel.sol";

contract FuzzUSDC is ERC20 {
    constructor() ERC20("USD Coin", "USDC") {}

    function mint(address to, uint256 amount) external {
        _mint(to, amount);
    }
}

abstract contract ChannelBase is Test {
    PQPaymentChannel ch;
    FuzzUSDC usdc;
    IERC20 token;
    uint64 constant DELAY = 1 days;

    function _setUpChannel() internal {
        ch = new PQPaymentChannel(DELAY);
        usdc = new FuzzUSDC();
        token = IERC20(address(usdc));
    }

    function _sign(uint256 key, address payer, address payee, uint256 cumulative) internal view returns (bytes memory) {
        (uint8 v, bytes32 r, bytes32 s) = vm.sign(key, ch.voucherDigest(payer, payee, address(token), cumulative));
        return abi.encodePacked(r, s, v);
    }

    function _deposit(address payer, address payee, uint256 amount) internal {
        usdc.mint(payer, amount);
        vm.startPrank(payer);
        usdc.approve(address(ch), amount);
        ch.deposit(payee, token, amount);
        vm.stopPrank();
    }
}

contract PQPaymentChannelEdgeFuzzTest is ChannelBase {
    address payer;
    uint256 payerKey;
    address payee = makeAddr("payee");

    function setUp() public {
        _setUpChannel();
        (payer, payerKey) = makeAddrAndKey("payer");
    }

    /// Two vouchers in a row pay exactly their increments, never more than the deposit.
    function testFuzz_redeemPaysExactIncrements(uint128 dep, uint128 c1, uint128 c2) public {
        dep = uint128(bound(dep, 2, type(uint128).max));
        c1 = uint128(bound(c1, 1, dep - 1));
        c2 = uint128(bound(c2, uint256(c1) + 1, dep));
        _deposit(payer, payee, dep);

        ch.redeem(payer, payee, token, c1, _sign(payerKey, payer, payee, c1));
        assertEq(usdc.balanceOf(payee), c1);
        ch.redeem(payer, payee, token, c2, _sign(payerKey, payer, payee, c2));
        assertEq(usdc.balanceOf(payee), c2);
        assertEq(usdc.balanceOf(address(ch)), uint256(dep) - c2);
    }

    /// A voucher can't be replayed, and an older (lower) one can't be redeemed after a newer one.
    function testFuzz_noReplayNoRollback(uint128 dep, uint128 lo, uint128 hi) public {
        dep = uint128(bound(dep, 2, type(uint128).max));
        hi = uint128(bound(hi, 2, dep));
        lo = uint128(bound(lo, 1, hi - 1));
        _deposit(payer, payee, dep);
        bytes memory sigHi = _sign(payerKey, payer, payee, hi);
        ch.redeem(payer, payee, token, hi, sigHi);

        vm.expectRevert(PQPaymentChannel.NothingToRedeem.selector);
        ch.redeem(payer, payee, token, hi, sigHi);
        bytes memory sigLo = _sign(payerKey, payer, payee, lo);
        vm.expectRevert(PQPaymentChannel.NothingToRedeem.selector);
        ch.redeem(payer, payee, token, lo, sigLo);
    }

    function testFuzz_cannotExceedDeposit(uint128 dep, uint128 extra) public {
        dep = uint128(bound(dep, 1, type(uint128).max - 1));
        extra = uint128(bound(extra, 1, type(uint128).max - dep));
        _deposit(payer, payee, dep);
        uint256 c = uint256(dep) + extra;
        bytes memory sig = _sign(payerKey, payer, payee, c);
        vm.expectRevert(PQPaymentChannel.ExceedsDeposit.selector);
        ch.redeem(payer, payee, token, c, sig);
    }

    /// A voucher is bound to its payee, its signer, its chain and its channel contract.
    function testFuzz_voucherBinding(uint128 amount, uint256 otherChain) public {
        amount = uint128(bound(amount, 1, type(uint128).max));
        otherChain = bound(otherChain, 1, type(uint64).max);
        vm.assume(otherChain != block.chainid);
        address other = makeAddr("other-payee");
        _deposit(payer, payee, amount);
        _deposit(payer, other, amount);

        // Signed for `payee`, submitted for `other`.
        bytes memory sig = _sign(payerKey, payer, payee, amount);
        vm.expectRevert(PQPaymentChannel.BadVoucher.selector);
        ch.redeem(payer, other, token, amount, sig);

        // Signed by someone who isn't the payer.
        (, uint256 strangerKey) = makeAddrAndKey("stranger");
        bytes memory forged = _sign(strangerKey, payer, payee, amount);
        vm.expectRevert(PQPaymentChannel.BadVoucher.selector);
        ch.redeem(payer, payee, token, amount, forged);

        // Signed for the same channel on another chain.
        uint256 here = vm.getChainId(); // not block.chainid: via-IR re-reads it after vm.chainId()
        vm.chainId(otherChain);
        bytes memory otherChainSig = _sign(payerKey, payer, payee, amount);
        vm.chainId(here);
        vm.expectRevert(PQPaymentChannel.BadVoucher.selector);
        ch.redeem(payer, payee, token, amount, otherChainSig);

        // Signed for a second deployment of the channel.
        PQPaymentChannel twin = new PQPaymentChannel(DELAY);
        (uint8 v, bytes32 r, bytes32 s) = vm.sign(payerKey, twin.voucherDigest(payer, payee, address(token), amount));
        vm.expectRevert(PQPaymentChannel.BadVoucher.selector);
        ch.redeem(payer, payee, token, amount, abi.encodePacked(r, s, v));

        // The genuine voucher still works.
        ch.redeem(payer, payee, token, amount, sig);
        assertEq(usdc.balanceOf(payee), amount);
    }

    /// The payee can redeem during the close window, so a close can't take what was already spent.
    function testFuzz_payeeRedeemsDuringClose(uint128 dep, uint128 spent, uint64 wait) public {
        dep = uint128(bound(dep, 1, type(uint128).max));
        spent = uint128(bound(spent, 1, dep));
        wait = uint64(bound(wait, 0, DELAY - 1));
        _deposit(payer, payee, dep);
        bytes memory sig = _sign(payerKey, payer, payee, spent);

        vm.prank(payer);
        ch.startClose(payee, token);
        vm.warp(block.timestamp + wait);
        vm.prank(payer);
        vm.expectRevert(PQPaymentChannel.TooEarly.selector);
        ch.withdraw(payee, token);

        ch.redeem(payer, payee, token, spent, sig);
        vm.warp(block.timestamp + DELAY);
        vm.prank(payer);
        ch.withdraw(payee, token);
        assertEq(usdc.balanceOf(payee), spent);
        assertEq(usdc.balanceOf(payer), uint256(dep) - spent);
        assertEq(usdc.balanceOf(address(ch)), 0);
    }

    /// After a withdraw, vouchers from before it are dead, even once the payer deposits again.
    function test_withdrawRetiresOldVouchers() public {
        _deposit(payer, payee, 1e18);
        bytes memory old = _sign(payerKey, payer, payee, 0.5e18);
        vm.startPrank(payer);
        ch.startClose(payee, token);
        vm.warp(block.timestamp + DELAY);
        ch.withdraw(payee, token);
        vm.stopPrank();
        _deposit(payer, payee, 1e18);

        vm.expectRevert(PQPaymentChannel.NothingToRedeem.selector);
        ch.redeem(payer, payee, token, 0.5e18, old);
        // New vouchers count from the withdrawn total (1e18).
        ch.redeem(payer, payee, token, 1.25e18, _sign(payerKey, payer, payee, 1.25e18));
        assertEq(usdc.balanceOf(payee), 0.25e18);
    }

    function test_withdrawNeedsCloseAndTopUpCancelsIt() public {
        _deposit(payer, payee, 1e18);
        vm.prank(payer);
        vm.expectRevert(PQPaymentChannel.NotClosing.selector);
        ch.withdraw(payee, token);

        vm.prank(payer);
        ch.startClose(payee, token);
        _deposit(payer, payee, 1);
        vm.warp(block.timestamp + DELAY);
        vm.prank(payer);
        vm.expectRevert(PQPaymentChannel.NotClosing.selector);
        ch.withdraw(payee, token);
    }

    function test_zeroDepositReverts() public {
        vm.prank(payer);
        vm.expectRevert(PQPaymentChannel.ZeroAmount.selector);
        ch.deposit(payee, token, 0);
    }
}

/// Drives random deposits, redeems, closes and withdraws across several channels.
