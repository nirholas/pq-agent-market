// SPDX-License-Identifier: MIT
pragma solidity 0.8.30;

import {Test} from "forge-std/Test.sol";
import {ERC20} from "@openzeppelin/contracts/token/ERC20/ERC20.sol";
import {IERC20} from "@openzeppelin/contracts/token/ERC20/IERC20.sol";
import {PQPaymentChannel} from "../src/PQPaymentChannel.sol";

contract Token is ERC20 {
    constructor() ERC20("USD Coin", "USDC") {}

    function mint(address to, uint256 amount) external {
        _mint(to, amount);
    }
}

/// Drives random deposits, ECDSA-signed redemptions, closes and withdrawals across a
/// few payers and payees. ECDSA payers exercise exactly the same accounting as
/// PQ accounts (the signature check is the only difference, covered in PQAgent.t.sol).
contract ChannelHandler is Test {
    PQPaymentChannel public ch;
    Token public token;
    uint256[] internal keys;
    address[] public payers;
    address[] public payees;
    mapping(address => uint256) public keyOf;

    uint256 public totalDeposited;
    uint256 public totalRedeemed;
    uint256 public totalWithdrawn;

    constructor(PQPaymentChannel ch_, Token token_) {
        ch = ch_;
        token = token_;
        for (uint256 i = 1; i <= 3; i++) {
            (address a, uint256 k) = makeAddrAndKey(string(abi.encodePacked("payer", vm.toString(i))));
            payers.push(a);
            keyOf[a] = k;
            payees.push(makeAddr(string(abi.encodePacked("payee", vm.toString(i)))));
            vm.prank(a);
            token.approve(address(ch), type(uint256).max);
        }
    }

    function deposit(uint256 p, uint256 q, uint256 amount) external {
        address payer = payers[p % payers.length];
        address payee = payees[q % payees.length];
        amount = bound(amount, 1, 1e24);
        token.mint(payer, amount);
        vm.prank(payer);
        ch.deposit(payee, IERC20(address(token)), amount);
        totalDeposited += amount;
    }

    function redeem(uint256 p, uint256 q, uint256 extra) external {
        address payer = payers[p % payers.length];
        address payee = payees[q % payees.length];
        PQPaymentChannel.Channel memory c = ch.channel(payer, payee, address(token));
        if (c.deposit <= c.claimed) return;
        uint256 cumulative = c.claimed + bound(extra, 1, c.deposit - c.claimed);
        (uint8 v, bytes32 r, bytes32 s) = vm.sign(keyOf[payer], ch.voucherDigest(payer, payee, address(token), cumulative));
        uint256 before = token.balanceOf(payee);
        ch.redeem(payer, payee, IERC20(address(token)), cumulative, abi.encodePacked(r, s, v));
        assertEq(token.balanceOf(payee) - before, cumulative - c.claimed, "payee gets exactly the increment");
        totalRedeemed += cumulative - c.claimed;
    }

    function close(uint256 p, uint256 q) external {
        vm.prank(payers[p % payers.length]);
        ch.startClose(payees[q % payees.length], IERC20(address(token)));
    }

    function withdraw(uint256 p, uint256 q, uint256 wait) external {
        address payer = payers[p % payers.length];
        address payee = payees[q % payees.length];
        PQPaymentChannel.Channel memory c = ch.channel(payer, payee, address(token));
        if (c.closeAt == 0) return;
        vm.warp(block.timestamp + bound(wait, 0, 2 days));
        if (block.timestamp < c.closeAt) return;
        uint256 before = token.balanceOf(payer);
        vm.prank(payer);
        ch.withdraw(payee, IERC20(address(token)));
        totalWithdrawn += token.balanceOf(payer) - before;
    }

    function outstanding() external view returns (uint256 sum) {
        for (uint256 i; i < payers.length; i++) {
            for (uint256 j; j < payees.length; j++) {
                PQPaymentChannel.Channel memory c = ch.channel(payers[i], payees[j], address(token));
                sum += c.deposit - c.claimed;
            }
        }
    }
}

contract PQPaymentChannelInvariantTest is Test {
    PQPaymentChannel ch;
    Token token;
    ChannelHandler handler;

    function setUp() public {
        ch = new PQPaymentChannel(1 days);
        token = new Token();
        handler = new ChannelHandler(ch, token);
        targetContract(address(handler));
    }

    /// Solvency: the contract holds exactly what payees can still redeem or payers withdraw.
    /// forge-config: default.invariant.runs = 64
    /// forge-config: default.invariant.depth = 40
    function invariant_balanceEqualsOutstanding() public view {
        assertEq(token.balanceOf(address(ch)), handler.outstanding());
    }

    /// Conservation: nothing is created or lost.
    /// forge-config: default.invariant.runs = 64
    /// forge-config: default.invariant.depth = 40
    function invariant_conservation() public view {
        assertEq(handler.totalDeposited(), handler.totalRedeemed() + handler.totalWithdrawn() + token.balanceOf(address(ch)));
    }

    /// claimed never exceeds deposit on any channel.
    /// forge-config: default.invariant.runs = 64
    /// forge-config: default.invariant.depth = 40
    function invariant_claimedWithinDeposit() public view {
        for (uint256 i; i < 3; i++) {
            for (uint256 j; j < 3; j++) {
                PQPaymentChannel.Channel memory c = ch.channel(handler.payers(i), handler.payees(j), address(token));
                assertLe(c.claimed, c.deposit);
            }
        }
    }
}

contract PQPaymentChannelFuzzTest is Test {
    PQPaymentChannel ch;
    Token token;

    function setUp() public {
        ch = new PQPaymentChannel(1 days);
        token = new Token();
    }

    function _sign(uint256 key, address payer, address payee, uint256 cumulative) internal view returns (bytes memory) {
        (uint8 v, bytes32 r, bytes32 s) = vm.sign(key, ch.voucherDigest(payer, payee, address(token), cumulative));
        return abi.encodePacked(r, s, v);
    }

    /// A voucher can never move more than was deposited, whatever total it names.
    function testFuzz_redeemNeverExceedsDeposit(uint256 dep, uint256 cumulative) public {
        dep = bound(dep, 1, 1e30);
        (address payer, uint256 key) = makeAddrAndKey("payer");
        address payee = makeAddr("payee");
        token.mint(payer, dep);
        vm.startPrank(payer);
        token.approve(address(ch), dep);
        ch.deposit(payee, IERC20(address(token)), dep);
        vm.stopPrank();
        bytes memory sig = _sign(key, payer, payee, cumulative);
        if (cumulative == 0) {
            vm.expectRevert(PQPaymentChannel.NothingToRedeem.selector);
        } else if (cumulative > dep) {
            vm.expectRevert(PQPaymentChannel.ExceedsDeposit.selector);
        }
        ch.redeem(payer, payee, IERC20(address(token)), cumulative, sig);
        assertLe(token.balanceOf(payee), dep);
    }

    /// Signatures by anyone other than the payer are refused, for any total.
    function testFuzz_onlyPayerSignatureCounts(uint256 wrongKey, uint256 cumulative) public {
        (address payer,) = makeAddrAndKey("payer");
        address payee = makeAddr("payee");
        wrongKey = bound(wrongKey, 1, 0xFFFFFFFFFFFFFFFFFFFFFFFFFFFFFFFEBAAEDCE6AF48A03BBFD25E8CD0364140);
        vm.assume(vm.addr(wrongKey) != payer);
        cumulative = bound(cumulative, 1, 1e18);
        token.mint(payer, 1e18);
        vm.startPrank(payer);
        token.approve(address(ch), 1e18);
        ch.deposit(payee, IERC20(address(token)), 1e18);
        vm.stopPrank();
        bytes memory sig = _sign(wrongKey, payer, payee, cumulative);
        vm.expectRevert(PQPaymentChannel.BadVoucher.selector);
        ch.redeem(payer, payee, IERC20(address(token)), cumulative, sig);
    }

    /// A voucher signed for one payee cannot be redeemed to another.
    function testFuzz_voucherBoundToPayee(address other) public {
        (address payer, uint256 key) = makeAddrAndKey("payer");
        address payee = makeAddr("payee");
        vm.assume(other != payee && other != address(0));
        token.mint(payer, 1e18);
        vm.startPrank(payer);
        token.approve(address(ch), 1e18);
        ch.deposit(other, IERC20(address(token)), 1e18);
        vm.stopPrank();
        bytes memory sig = _sign(key, payer, payee, 5e17);
        vm.expectRevert(PQPaymentChannel.BadVoucher.selector);
        ch.redeem(payer, other, IERC20(address(token)), 5e17, sig);
    }

    /// The payer cannot pull funds before the close delay has fully passed.
    function testFuzz_noEarlyWithdraw(uint256 wait) public {
        wait = bound(wait, 0, 1 days - 1);
        address payee = makeAddr("payee");
        token.mint(address(this), 1e18);
        token.approve(address(ch), 1e18);
        ch.deposit(payee, IERC20(address(token)), 1e18);
        ch.startClose(payee, IERC20(address(token)));
        vm.warp(block.timestamp + wait);
        vm.expectRevert(PQPaymentChannel.TooEarly.selector);
        ch.withdraw(payee, IERC20(address(token)));
    }
}
