// SPDX-License-Identifier: MIT
pragma solidity ^0.8.27;

import {FHE, euint64, externalEuint64} from "@fhevm/solidity/lib/FHE.sol";
import {ZamaBscConfig} from "@fhevm/solidity/config/ZamaConfig.sol";
import {ReentrancyGuardTransient} from "@openzeppelin/contracts/utils/ReentrancyGuardTransient.sol";
import {SafeCast} from "@openzeppelin/contracts/utils/math/SafeCast.sol";
import {console2} from "forge-std/console2.sol";
import {PriceFeed} from "../src/PriceFeed.sol";
import {PrivateDesk} from "../src/PrivateDesk.sol";
import {IMarket} from "../src/interfaces/IMarket.sol";
import {Coin, MockMarket} from "./Base.sol";
import {DeskBase} from "./DeskBase.sol";

contract PokeHelper {
    function run(MockMarket m, PriceFeed f, address t) external {
        m.setPrice(5e7, 1e24);
        f.poke(t);
        m.setPrice(1e8, 1e24);
    }
}

/// Plays the desk's USDC and its fee wallet, and steps back into the desk whenever the desk calls it.
contract ReentrantSide {
    PrivateDesk internal desk;
    uint256 public stopped;

    function aim(PrivateDesk d) external { desk = d; }

    function _reenter() internal {
        bytes[3] memory tries = [
            abi.encodeCall(desk.fund, (0, 0)),
            abi.encodeCall(desk.buy, (externalEuint64.wrap(0), "", type(uint64).max)),
            abi.encodeCall(desk.sell, (externalEuint64.wrap(0), "", 0))
        ];
        for (uint256 i; i < 3; ++i) {
            (bool ok, bytes memory why) = address(desk).call(tries[i]);
            if (!ok && bytes4(why) == ReentrancyGuardTransient.ReentrancyGuardReentrantCall.selector) ++stopped;
        }
    }

    receive() external payable { _reenter(); }

    function confidentialTransferFrom(address, address, euint64 amount) external returns (euint64) {
        _reenter();
        return amount; // says it was paid
    }
}

/// A constant product pool with a 1% fee on the USDC side, the same as the OpenFour curve.
contract Pool is IMarket {
    Coin internal immutable x;
    Coin internal immutable usdc;

    constructor(Coin x_, Coin usdc_) { (x, usdc) = (x_, usdc_); }

    function requireStandard(address) external pure returns (Info memory i) { return i; }

    function spot(address) public view returns (uint256, uint256) {
        return (usdc.balanceOf(address(this)), x.balanceOf(address(this)));
    }

    function buy(uint256 pay) external {
        (uint256 q, uint256 t) = spot(address(0));
        uint256 net = pay * 99 / 100;
        usdc.transferFrom(msg.sender, address(this), net);
        usdc.transferFrom(msg.sender, address(1), pay - net);
        x.transfer(msg.sender, t * net / (q + net));
    }

    function sell(uint256 give) external {
        (uint256 q, uint256 t) = spot(address(0));
        uint256 out = q * give / (t + give);
        x.transferFrom(msg.sender, address(this), give);
        usdc.transfer(address(1), out / 100);
        usdc.transfer(msg.sender, out - out / 100);
    }
}

/// Pushes the pool price back to what the desk remembers, buys from the desk, and undoes the push. One transaction.
contract PushBuyUndo is ZamaBscConfig {
    function run(Pool pool, Coin x, Coin usdc, PrivateDesk desk, uint256 push, uint64 pay) external payable {
        x.approve(address(pool), push);
        usdc.approve(address(pool), type(uint256).max);
        pool.sell(push);
        uint256 fee = desk.orderFee();
        for (uint256 i; i < 5; ++i) {
            euint64 amount = FHE.asEuint64(pay);
            FHE.allowTransient(amount, address(desk));
            desk.buy{value: fee}(externalEuint64.wrap(euint64.unwrap(amount)), "", type(uint64).max);
        }
        (uint256 q, uint256 t) = pool.spot(address(x));
        pool.buy((q * push / (t - push)) * 100 / 99 + 1);
    }
}

contract PrivateDeskTest is DeskBase {
    function test_prices() public view {
        assertEq(feed.spotE12(address(x)), 1e8); // 0.0001 raw USDC for one raw token unit
        assertEq(desk.buyPriceE12(), 1.01e8);
        assertEq(desk.sellPriceE12(), 0.99e8);
        assertEq(desk.maxUsdcPerOrder(1.01e8), 505e6);
        assertEq(desk.buyOrdersLeft(), 20);
        assertEq(desk.sellOrdersLeft(), 20);
    }

    function test_buy_normal_overCap_noFunds() public {
        uint64 got = _buy(nam, 303e6);
        assertEq(got, 3_000_000e6);
        assertEq(_bal(cusdc, nam), 697e6);
        assertEq(_bal(cx, nam), 13_000_000e6);
        assertEq(_buy(nam, 505e6 + 1), 0); // over the cap: nothing moves either way
        assertEq(_bal(cusdc, nam), 697e6);
        assertEq(_buy(nam, 505e6), CAP); // exactly the cap
        assertEq(_buy(nam, 500e6), 0); // not enough money left: nothing moves
        assertEq(desk.buyOrdersLeft(), 16);
        assertEq(feeTo.balance, 4 * FEE);
    }

    function test_sell_normal_overCap() public {
        assertEq(_sell(nam, 1_000_000e6), 99e6);
        assertEq(_sell(nam, CAP + 1), 0);
        assertEq(_bal(cx, nam), 9_000_000e6);
        assertEq(_bal(cusdc, nam), 1_099e6);
    }

    function test_stockNeverRunsOut_whenEveryOrderIsFull() public {
        for (uint256 i; i < 20; ++i) {
            address w = makeAddr(string(abi.encodePacked("w", vm.toString(i))));
            vm.deal(w, 1 ether);
            _usdc(w, 505e6);
            assertEq(_buy(w, 505e6), CAP);
        }
        assertEq(_bal(cx, address(desk)), 0);
        (externalEuint64 h, bytes memory p) = encryptUint64(1e6, address(desk), nam);
        vm.prank(nam);
        vm.expectRevert(PrivateDesk.NoOrdersLeft.selector);
        desk.buy{value: FEE}(h, p, type(uint64).max);
    }

    function test_limits_walletFeePrice() public {
        (externalEuint64 h, bytes memory p) = encryptUint64(1e6, address(desk), nam);
        vm.startPrank(nam);
        vm.expectRevert(PrivateDesk.WrongFee.selector);
        desk.buy(h, p, type(uint64).max);
        vm.expectRevert(abi.encodeWithSelector(PrivateDesk.PricePassedLimit.selector, uint64(1.01e8)));
        desk.buy{value: FEE}(h, p, 1.01e8 - 1);
        for (uint256 i; i < 5; ++i) desk.buy{value: FEE}(h, p, 1.01e8);
        vm.expectRevert(PrivateDesk.WalletLimit.selector);
        desk.buy{value: FEE}(h, p, 1.01e8);
        vm.stopPrank();
    }

    function test_pokeInsideAContractIsRefused() public {
        PokeHelper helper = new PokeHelper();
        vm.prank(eve, eve);
        vm.expectRevert(PriceFeed.DirectCallsOnly.selector);
        helper.run(market, feed, address(x));
    }

    /// Eve pokes a price pushed down by half in EVERY slot. One honest poke a slot keeps the buy price honest.
    function test_pushDownAttack_buyPriceDoesNotMove() public {
        for (uint256 i; i < 8; ++i) {
            vm.warp(block.timestamp + 5 minutes);
            market.setPrice(5e7, 1e24);
            vm.prank(eve, eve);
            feed.poke(address(x));
            market.setPrice(1e8, 1e24);
            _poke();
        }
        assertEq(desk.buyPriceE12(), 1.01e8);
        // pushing the spot down in the same block as the buy pauses the desk
        market.setPrice(5e7, 1e24);
        vm.expectRevert(PriceFeed.PriceMovingTooFast.selector);
        desk.buyPriceE12();
        // a push inside the 5% band still charges the higher remembered price
        market.setPrice(0.96e8, 1e24);
        assertEq(desk.buyPriceE12(), 1.01e8);
        // and the sell side is only ever pushed against the seller
        market.setPrice(1e8, 1e24);
        vm.expectRevert(PriceFeed.PriceMovingTooFast.selector);
        desk.sellPriceE12();
    }

    function test_pushUpAttack_sellPriceDoesNotMove() public {
        for (uint256 i; i < 8; ++i) {
            vm.warp(block.timestamp + 5 minutes);
            market.setPrice(2e8, 1e24);
            vm.prank(eve, eve);
            feed.poke(address(x));
            market.setPrice(1e8, 1e24);
            _poke();
        }
        assertEq(desk.sellPriceE12(), 0.99e8);
    }

    function test_staleAndColdStartPause() public {
        vm.warp(block.timestamp + 15 minutes + 1);
        vm.expectRevert(PriceFeed.PriceStale.selector);
        desk.buyPriceE12();
        vm.warp(block.timestamp + 1 hours);
        for (uint256 i; i < 3; ++i) {
            vm.warp(block.timestamp + 5 minutes);
            _poke();
            vm.expectRevert(PriceFeed.NotEnoughSamples.selector);
            desk.buyPriceE12();
        }
        vm.warp(block.timestamp + 5 minutes);
        _poke();
        assertEq(desk.buyPriceE12(), 1.01e8);
    }

    function test_realLaunchPriceKeepsPrecision() public {
        // 3.826 USDC for 1,000,000 X, the measured start of a 12,000 USDC raise
        market.setPrice(3_826_000, 1e24);
        assertEq(feed.spotE12(address(x)), 3_826_000);
    }

    function testFuzz_tradeNeverPaysTheDeskTooLittle(uint64 pay, uint64 priceE12) public {
        priceE12 = uint64(bound(priceE12, 1_000, 1e12));
        market.setPrice(priceE12, 1e24);
        _pokes(6);
        uint64 most = desk.maxUsdcPerOrder(desk.buyPriceE12());
        pay = uint64(bound(pay, 0, most > 1_000e6 ? 1_000e6 : most));
        vm.prank(nam);
        cusdc.setOperator(address(desk), type(uint48).max);
        uint64 got = _buy(nam, pay);
        assertLe(got, CAP);
        assertLe(uint256(got) * priceE12, uint256(pay) * 1e12); // never better than the market
    }

    function test_topOfThePriceRange_revertsInsteadOfWrapping() public {
        market.setPrice(1e18, 1e24); // one raw X unit costs 1 USDC: the most the feed accepts
        _pokes(6);
        assertEq(desk.maxUsdcPerOrder(desk.buyPriceE12()), 5.05e18); // this supply still fits 64 bits
        assertEq(_buy(nam, 1_000e6), 990); // rounded down, for the desk
        market.setPrice(1e18 + 1, 1e24);
        vm.expectRevert(PriceFeed.PriceOutOfRange.selector);
        desk.buyPriceE12();

        _deploy(1e17); // 100 times the supply: one full order no longer fits
        market.setPrice(1e18, 1e24);
        _openDesk(market, 5e14, 1e6);
        (externalEuint64 h, bytes memory p) = encryptUint64(1, address(desk), nam);
        bytes memory tooBig =
            abi.encodeWithSelector(SafeCast.SafeCastOverflowedUintDowncast.selector, 64, uint256(5.05e20));
        vm.prank(nam);
        vm.expectRevert(tooBig);
        desk.buy{value: FEE}(h, p, type(uint64).max);
        vm.prank(nam);
        vm.expectRevert(); // the same on the way back, at the sell price
        desk.sell{value: FEE}(h, p, 0);
    }

    function testFuzz_buyAndSellBackNeverEarns(uint64 pay, uint64 priceE12) public {
        market.setPrice(bound(priceE12, 1_000, 2e9), 1e24); // above this the USDC stock is too small for one order
        _pokes(6);
        uint64 had = _bal(cusdc, nam);
        uint64 most = desk.maxUsdcPerOrder(desk.buyPriceE12());
        _sell(nam, _buy(nam, uint64(bound(pay, 0, most < had ? most : had))));
        assertLe(_bal(cusdc, nam), had);
        assertLe(_bal(cx, nam), 10_000_000e6);
    }

    /// Random orders at random prices: the public counters never promise more than the desk really has.
    /// forge-config: default.fuzz.runs = 32
    function testFuzz_stockAlwaysCoversTheBudget(uint256 seed) public {
        address[4] memory who = [nam, eve, keeper, makeAddr("fourth")];
        for (uint256 i; i < 4; ++i) {
            vm.deal(who[i], 1 ether);
            _usdc(who[i], 3_000e6);
            if (i > 0) _give(who[i], 20_000_000e6);
        }
        for (uint256 i; i < 16; ++i) {
            uint256 r = uint256(keccak256(abi.encode(seed, i)));
            market.setPrice(bound(r >> 128, 0.99e8, 1.01e8), 1e24);
            _poke();
            if (r & 1 == 0) _buy(who[i % 4], uint64((r >> 8) % 700e6));
            else _sell(who[i % 4], uint64((r >> 8) % 7_000_000e6));
            assertGe(_bal(cx, address(desk)), desk.tokenBudget());
            assertGe(_bal(cusdc, address(desk)), desk.usdcBudget());
        }
    }

    /// Anyone can build a desk with a fake USDC. It can give away its own stock, but it cannot step back in, and the
    /// real desk does not notice. The site must therefore only show the desk from its own list.
    function test_hostilePair_cannotReenter_norTouchTheRealDesk() public {
        ReentrantSide bad = new ReentrantSide();
        PrivateDesk real = desk;
        euint64 realStock = cx.confidentialBalanceOf(address(real));
        desk = new PrivateDesk(factory, address(cx), address(bad), feed, FEE, payable(address(bad)));
        bad.aim(desk);
        x.mint(address(this), 10_000_000e18);
        x.approve(address(desk), type(uint256).max);
        desk.fund(10_000_000e6, 0);
        assertEq(_buy(nam, 505e6), CAP);
        assertEq(bad.stopped(), 6); // three doors, tried from the fee payment and from the token
        assertEq(euint64.unwrap(cx.confidentialBalanceOf(address(real))), euint64.unwrap(realStock));
    }

    /// After a real rise of 50% somebody pushes the spot back to the old price, buys there and undoes the push, all in
    /// one transaction. The young samples must stop it. Without them this earned five times the pool fees.
    function test_pushBackToTheOldPrice_cannotBuyCheap() public {
        Pool pool = new Pool(x, usdc);
        x.mint(address(pool), 200_000_000e18);
        usdc.mint(address(pool), 20_000e6); // 0.0001 USDC a token, as everywhere here
        _openDesk(pool, 100_000_000e6, 10_000e6);

        usdc.mint(address(this), 5_000e6);
        usdc.approve(address(pool), type(uint256).max);
        pool.buy(4_540e6); // an honest buyer moves the price by half, and the keeper saw it
        _poke();
        uint64 risen = feed.spotE12(address(x));
        assertGt(risen, 1.49e8);
        assertGe(desk.buyPriceE12(), risen); // open for buyers, but only at the new price

        PushBuyUndo thief = new PushBuyUndo();
        uint256 push = 200_000_000e18 - x.balanceOf(address(pool));
        x.mint(address(thief), push);
        _usdc(address(thief), 2_500e6);
        usdc.mint(address(thief), 10_000e6);
        vm.deal(address(this), 1 ether);
        vm.expectRevert(PriceFeed.PriceMovingTooFast.selector);
        thief.run{value: 5 * FEE}(pool, x, usdc, desk, push, 500e6);
    }

    /// The same downwards: after a crash of 50% the spot goes back up for a moment to sell at the old price.
    function test_pushBackToTheOldPrice_cannotSellDear() public {
        market.setPrice(0.5e8, 1e24);
        _poke();
        assertLe(desk.sellPriceE12(), 0.5e8);
        market.setPrice(1e8, 1e24);
        vm.expectRevert(PriceFeed.PriceMovingTooFast.selector);
        desk.sellPriceE12();
    }

    /// The same in single transactions, so that Eve can also poke her pushed price, first in every new slot. The honest
    /// sample of an earlier slot still counts, also when the keeper missed one slot.
    function test_pushBackAndPokeFirstInANewSlot_doesNotReopenTheOldPrice() public {
        for (uint256 side; side < 2; ++side) {
            bool isBuy = side == 0;
            _openDesk(market, 100_000_000e6, 10_000e6);
            uint256 moved = isBuy ? 1.5e8 : 0.5e8;
            market.setPrice(moved, 1e24);
            _poke();
            for (uint256 i; i < 6; ++i) {
                vm.warp((block.timestamp / 5 minutes + 1) * 5 minutes + 1);
                market.setPrice(1e8, 1e24);
                vm.prank(eve, eve);
                feed.poke(address(x));
                vm.expectRevert(PriceFeed.PriceMovingTooFast.selector);
                isBuy ? desk.buyPriceE12() : desk.sellPriceE12();
                market.setPrice(moved, 1e24);
                if (i != 0) _poke();
            }
            market.setPrice(1e8, 1e24);
        }
    }

    /// The price of that rule: one odd sample pauses one side, and only for as long as it is young.
    function test_oneOddSample_pausesOneSide_for15Minutes() public {
        market.setPrice(1.06e8, 1e24);
        vm.prank(eve, eve);
        feed.poke(address(x));
        market.setPrice(1e8, 1e24);
        vm.warp(block.timestamp + 5 minutes);
        _poke();
        vm.expectRevert(PriceFeed.PriceMovingTooFast.selector);
        desk.buyPriceE12();
        assertEq(desk.sellPriceE12(), 0.99e8);
        vm.warp(block.timestamp + 10 minutes + 1);
        _poke();
        assertEq(desk.buyPriceE12(), 1.01e8);
    }

    function test_hcuAndGas() public {
        _buy(nam, 1e6);
        (externalEuint64 h, bytes memory p) = encryptUint64(303e6, address(desk), nam);
        resetHCU();
        vm.prank(nam);
        desk.buy{value: FEE}(h, p, type(uint64).max);
        _report("buy (hcu, depth, gas)");
        (h, p) = encryptUint64(1_000_000e6, address(desk), nam);
        resetHCU();
        vm.prank(nam);
        desk.sell{value: FEE}(h, p, 0);
        _report("sell");
        usdc.mint(address(this), 1e6);
        resetHCU();
        desk.fund(0, 1e6);
        _report("fund");
        vm.warp(block.timestamp + 5 minutes);
        _poke();
        _report("poke (mock market)");
    }
}
