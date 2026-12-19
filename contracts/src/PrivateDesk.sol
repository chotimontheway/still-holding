// SPDX-License-Identifier: MIT
pragma solidity ^0.8.27;

import {FHE, euint64, externalEuint64} from "@fhevm/solidity/lib/FHE.sol";
import {ZamaBscConfig} from "@fhevm/solidity/config/ZamaConfig.sol";
import {IERC7984ERC20Wrapper} from "@openzeppelin/confidential-contracts/interfaces/IERC7984ERC20Wrapper.sol";
import {IERC20} from "@openzeppelin/contracts/interfaces/IERC20.sol";
import {SafeERC20} from "@openzeppelin/contracts/token/ERC20/utils/SafeERC20.sol";
import {SafeCast} from "@openzeppelin/contracts/utils/math/SafeCast.sol";
import {ReentrancyGuardTransient} from "@openzeppelin/contracts/utils/ReentrancyGuardTransient.sol";
import {ConfidentialTokenFactory} from "./ConfidentialTokenFactory.sol";
import {PriceFeed} from "./PriceFeed.sol";

/// One token, one desk. Sells and buys the confidential token for confidential USDC from its own stock.
/// No owner and no function that shows or returns the stock: deposited minus remaining is what callers bought.
contract PrivateDesk is ZamaBscConfig, ReentrancyGuardTransient {
    using SafeERC20 for IERC20;

    uint256 public constant CAP_BPS = 50; // 0.5% of supply an order
    uint256 public constant SPREAD_BPS = 100; // 1%
    uint256 public constant ORDERS_PER_WALLET = 5; // a UTC day, buys and sells together
    uint64 internal constant ONE = 1e12;

    IERC7984ERC20Wrapper public immutable cToken;
    IERC7984ERC20Wrapper public immutable cUsdc;
    address public immutable token;
    PriceFeed public immutable feed;
    uint64 public immutable capUnits;
    uint256 public immutable orderFee; // native coin: burning order slots must cost something
    address payable public immutable feeTo;

    /// Public worst-case counters: every order is assumed to take the most it could. Never the real stock.
    uint256 public tokenBudget;
    uint256 public usdcBudget;
    mapping(address wallet => mapping(uint256 day => uint256)) public ordersOn;

    event Funded(address indexed from, uint256 tokenUnits, uint256 usdcUnits);
    event Bought(address indexed buyer, uint64 priceE12, euint64 paid, euint64 received);
    event Sold(address indexed seller, uint64 priceE12, euint64 sold, euint64 received);

    error PricePassedLimit(uint64 priceE12);
    error NoOrdersLeft();
    error WalletLimit();
    error WrongFee();
    error FeeNotSent();

    constructor(
        ConfidentialTokenFactory factory,
        address cToken_,
        address cUsdc_,
        PriceFeed feed_,
        uint256 orderFee_,
        address payable feeTo_
    ) {
        ConfidentialTokenFactory.TokenInfo memory i = factory.infoOf(cToken_);
        cToken = IERC7984ERC20Wrapper(cToken_);
        cUsdc = IERC7984ERC20Wrapper(cUsdc_);
        token = i.underlying;
        feed = feed_;
        capUnits = uint64(uint256(i.supplyUnits) * CAP_BPS / 10_000);
        orderFee = orderFee_;
        feeTo = feeTo_;
    }

    /// Pulls PUBLIC tokens and wraps them here, so the counters are proven and not declared. One way.
    function fund(uint256 tokenUnits, uint256 usdcUnits) external nonReentrant {
        _pull(cToken, tokenUnits);
        _pull(cUsdc, usdcUnits);
        tokenBudget += tokenUnits;
        usdcBudget += usdcUnits;
        emit Funded(msg.sender, tokenUnits, usdcUnits);
    }

    /// Needs cUsdc.setOperator(desk, until). An amount above the cap moves 0 both ways and only the buyer can tell.
    function buy(externalEuint64 encUsdc, bytes calldata proof, uint64 maxPriceE12)
        external
        payable
        nonReentrant
        returns (euint64 received)
    {
        uint64 price = buyPriceE12();
        if (price > maxPriceE12) revert PricePassedLimit(price);
        if (tokenBudget < capUnits) revert NoOrdersLeft();
        tokenBudget -= capUnits;
        _countOrder();

        euint64 want = FHE.fromExternal(encUsdc, proof);
        // Capped before the multiplication: paid * 1e12 / price <= capUnits, so nothing can wrap.
        euint64 pay = FHE.select(FHE.le(want, maxUsdcPerOrder(price)), want, FHE.asEuint64(0));
        FHE.allowTransient(pay, address(cUsdc));
        euint64 paid = cUsdc.confidentialTransferFrom(msg.sender, address(this), pay);
        euint64 out = FHE.mulDiv(paid, ONE, price);
        FHE.allowTransient(out, address(cToken));
        received = cToken.confidentialTransfer(msg.sender, out);
        emit Bought(msg.sender, price, paid, received);
    }

    /// Needs cToken.setOperator(desk, until).
    function sell(externalEuint64 encAmount, bytes calldata proof, uint64 minPriceE12)
        external
        payable
        nonReentrant
        returns (euint64 received)
    {
        uint64 price = sellPriceE12();
        if (price < minPriceE12) revert PricePassedLimit(price);
        uint256 most = maxUsdcPerOrder(price);
        if (usdcBudget < most) revert NoOrdersLeft();
        usdcBudget -= most;
        _countOrder();

        euint64 want = FHE.fromExternal(encAmount, proof);
        euint64 give = FHE.select(FHE.le(want, capUnits), want, FHE.asEuint64(0));
        FHE.allowTransient(give, address(cToken));
        euint64 sold = cToken.confidentialTransferFrom(msg.sender, address(this), give);
        euint64 out = FHE.mulDiv(sold, price, ONE);
        FHE.allowTransient(out, address(cUsdc));
        received = cUsdc.confidentialTransfer(msg.sender, out);
        emit Sold(msg.sender, price, sold, received);
    }

    function buyPriceE12() public view returns (uint64) {
        return uint64((uint256(feed.buySideE12(token)) * (10_000 + SPREAD_BPS) + 9_999) / 10_000);
    }

    function sellPriceE12() public view returns (uint64) {
        return uint64(uint256(feed.sellSideE12(token)) * (10_000 - SPREAD_BPS) / 10_000);
    }

    /// Most raw cUSDC one order can pay or receive at this price. Reverts if it would not fit 64 bits.
    function maxUsdcPerOrder(uint64 priceE12) public view returns (uint64) {
        return SafeCast.toUint64(uint256(capUnits) * priceE12 / ONE);
    }

    function buyOrdersLeft() external view returns (uint256) {
        return tokenBudget / capUnits;
    }

    function sellOrdersLeft() external view returns (uint256) {
        return usdcBudget / maxUsdcPerOrder(sellPriceE12());
    }

    function _countOrder() internal {
        if (msg.value != orderFee) revert WrongFee();
        if (ordersOn[msg.sender][block.timestamp / 1 days]++ >= ORDERS_PER_WALLET) revert WalletLimit();
        (bool ok,) = feeTo.call{value: msg.value}("");
        if (!ok) revert FeeNotSent();
    }

    function _pull(IERC7984ERC20Wrapper c, uint256 units) internal {
        if (units == 0) return;
        uint256 amount = units * c.rate();
        IERC20 t = IERC20(c.underlying());
        t.safeTransferFrom(msg.sender, address(this), amount);
        t.forceApprove(address(c), amount);
        c.wrap(address(this), amount);
    }
}
