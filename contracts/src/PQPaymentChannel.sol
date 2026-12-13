// SPDX-License-Identifier: MIT
pragma solidity 0.8.30;

import {IERC20} from "@openzeppelin/contracts/token/ERC20/IERC20.sol";
import {SafeERC20} from "@openzeppelin/contracts/token/ERC20/utils/SafeERC20.sol";
import {SignatureChecker} from "@openzeppelin/contracts/utils/cryptography/SignatureChecker.sol";
import {EIP712} from "@openzeppelin/contracts/utils/cryptography/EIP712.sol";

/// @title  PQPaymentChannel: unidirectional ERC-20 payment channels for the x402
///         `pq-channel` scheme.
/// @notice A payer deposits once; every paid HTTP call is then authorised by an
///         off-chain voucher for the payer's new cumulative total, and the payee
///         redeems the latest voucher on-chain whenever it chooses. Vouchers are
///         checked with ERC-1271, so a PQAgentAccount signs them with its ML-DSA-44
///         key; plain EOAs (ECDSA) work too.
/// @dev    A payer can reclaim unredeemed funds only `closeDelay` after announcing it,
///         which gives the payee that long to redeem its latest voucher.
///         Fee-on-transfer tokens are not supported.
contract PQPaymentChannel is EIP712 {
    using SafeERC20 for IERC20;

    bytes32 public constant VOUCHER_TYPEHASH =
        keccak256("Voucher(address payer,address payee,address token,uint256 cumulative)");

    struct Channel {
        uint256 deposit; // total ever deposited
        uint256 claimed; // total ever redeemed by the payee or withdrawn by the payer
        uint64 closeAt; // 0 = open; otherwise the earliest withdraw time
    }

    uint64 public immutable closeDelay;
    mapping(bytes32 => Channel) internal _channels;

    event Deposited(address indexed payer, address indexed payee, address indexed token, uint256 amount, uint256 deposit);
    event Redeemed(address indexed payer, address indexed payee, address indexed token, uint256 amount, uint256 cumulative);
    event CloseStarted(address indexed payer, address indexed payee, address indexed token, uint64 closeAt);
    event Withdrawn(address indexed payer, address indexed payee, address indexed token, uint256 amount);

    error ZeroAmount();
    error NothingToRedeem();
    error ExceedsDeposit();
    error BadVoucher();
    error NotClosing();
    error TooEarly();

    constructor(uint64 closeDelay_) EIP712("three.ws PQ x402 channel", "1") {
        closeDelay = closeDelay_;
    }

    function channelId(address payer, address payee, address token) public pure returns (bytes32) {
        return keccak256(abi.encode(payer, payee, token));
    }

    function channel(address payer, address payee, address token) external view returns (Channel memory) {
        return _channels[channelId(payer, payee, token)];
    }

    /// @notice The EIP-712 digest a payer signs to authorise `cumulative` in total.
    function voucherDigest(address payer, address payee, address token, uint256 cumulative)
        public
        view
        returns (bytes32)
    {
        return _hashTypedDataV4(keccak256(abi.encode(VOUCHER_TYPEHASH, payer, payee, token, cumulative)));
    }

    function deposit(address payee, IERC20 token, uint256 amount) external {
        if (amount == 0) revert ZeroAmount();
        Channel storage c = _channels[channelId(msg.sender, payee, address(token))];
        token.safeTransferFrom(msg.sender, address(this), amount);
        c.deposit += amount;
        c.closeAt = 0; // topping up cancels a pending close
        emit Deposited(msg.sender, payee, address(token), amount, c.deposit);
    }

    /// @notice Redeem the payer's voucher for `cumulative`. Anyone may submit it; the
    ///         funds always go to the payee.
    function redeem(address payer, address payee, IERC20 token, uint256 cumulative, bytes calldata signature)
        external
    {
        Channel storage c = _channels[channelId(payer, payee, address(token))];
        if (cumulative <= c.claimed) revert NothingToRedeem();
        if (cumulative > c.deposit) revert ExceedsDeposit();
        if (!SignatureChecker.isValidSignatureNow(payer, voucherDigest(payer, payee, address(token), cumulative), signature)) {
            revert BadVoucher();
        }
        uint256 amount = cumulative - c.claimed;
        c.claimed = cumulative;
        token.safeTransfer(payee, amount);
        emit Redeemed(payer, payee, address(token), amount, cumulative);
    }

    function startClose(address payee, IERC20 token) external {
        Channel storage c = _channels[channelId(msg.sender, payee, address(token))];
        uint64 closeAt = uint64(block.timestamp) + closeDelay;
        c.closeAt = closeAt;
        emit CloseStarted(msg.sender, payee, address(token), closeAt);
    }

    function withdraw(address payee, IERC20 token) external {
        Channel storage c = _channels[channelId(msg.sender, payee, address(token))];
        if (c.closeAt == 0) revert NotClosing();
        if (block.timestamp < c.closeAt) revert TooEarly();
        uint256 amount = c.deposit - c.claimed;
        c.claimed = c.deposit;
        c.closeAt = 0;
        if (amount != 0) token.safeTransfer(msg.sender, amount);
        emit Withdrawn(msg.sender, payee, address(token), amount);
    }
}
