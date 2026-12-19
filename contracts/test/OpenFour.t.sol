// SPDX-License-Identifier: MIT
pragma solidity ^0.8.27;

import {ConfidentialTokenFactory} from "../src/ConfidentialTokenFactory.sol";
import {OpenFourMarket} from "../src/OpenFourMarket.sol";
import {
    CurveLiquiditySnapshot,
    IOpenFourCoreView,
    IPancakeFactoryV2
} from "../src/interfaces/IOpenFour.sol";
import {Base, Coin} from "./Base.sol";

/// An OpenFour token: it names its own template, and knows the pool it moved to.
contract FakeToken is Coin("Plum", 18) {
    bytes8 internal tag = bytes8(keccak256("token.standard"));
    mapping(address pool => bool) public migratedPools;
    function setTag(string memory t) external { tag = bytes8(keccak256(bytes(t))); }
    function setPool(address pool) external { migratedPools[pool] = true; }
    function descriptor() external view returns (bytes8, string memory, string memory) { return (tag, "", ""); }
}

/// The Core, vault, curve, PancakeSwap factory and pair that OpenFourMarket reads, in one settable contract.
contract FakeOpenFour {
    mapping(address token => uint256[20]) internal _head;
    uint8 public phase = 1;
    uint256 public totalRaised;
    uint256 public remainingForSale;
    address public token0;
    address public getPairResult;
    uint112 internal r0;
    uint112 internal r1;
    CurveLiquiditySnapshot internal snap;

    function set(address token, uint256 word, uint256 value) external { _head[token][word] = value; }
    function tokens(address token) external view returns (uint256[20] memory) { return _head[token]; }
    function setPhase(uint8 p) external { phase = p; }
    function setCurve(bool available, uint256 q, uint256 t) external {
        (snap.available, snap.currentQuoteLiquidity, snap.currentTokenLiquidity) = (available, q, t);
    }
    function getLiquiditySnapshot(address, uint256, uint256) external view returns (CurveLiquiditySnapshot memory) {
        return snap;
    }
    function setPair(address pair, address t0, uint112 a, uint112 b) external {
        (getPairResult, token0, r0, r1) = (pair, t0, a, b);
    }
    function getPair(address, address) external view returns (address) { return getPairResult; }
    function getReserves() external view returns (uint112, uint112, uint32) { return (r0, r1, 0); }
}

contract OpenFourTest is Base {
    FakeOpenFour core;
    FakeToken plum;
    OpenFourMarket reader;
    ConfidentialTokenFactory makes;

    function setUp() public override {
        super.setUp();
        core = new FakeOpenFour();
        plum = new FakeToken();
        reader = new OpenFourMarket(
            IOpenFourCoreView(address(core)), IPancakeFactoryV2(address(core)), address(usdc)
        );
        makes = new ConfidentialTokenFactory(reader);
        core.set(address(plum), 1, uint160(nam));
        core.set(address(plum), 2, reader.BONDING_V1());
        core.set(address(plum), 6, 1e27);
        core.set(address(plum), 9, uint160(address(usdc)));
        core.set(address(plum), 10, uint160(address(core)));
        core.set(address(plum), 11, uint160(address(core)));
        core.set(address(plum), 17, 1);
    }

    function _refused(address token) internal {
        vm.expectRevert(OpenFourMarket.NotStandardToken.selector);
        makes.create(token);
    }

    function test_factory_onlyStandardTokens_once() public {
        _refused(address(new FakeToken())); // says the right tag, but this Core does not know it

        uint256[2] memory words = [uint256(2), 18]; // another preset, paused
        for (uint256 i; i < 2; ++i) {
            uint256 good = core.tokens(address(plum))[words[i]];
            core.set(address(plum), words[i], good + 1);
            _refused(address(plum));
            core.set(address(plum), words[i], good);
        }
        plum.setTag("token.tax");
        _refused(address(plum));
        plum.setTag("token.standard");

        vm.prank(eve); // anyone may create it, and that gives Eve nothing
        address c = makes.create(address(plum));
        assertEq(makes.infoOf(c).creator, nam);
        assertEq(makes.infoOf(c).supplyUnits, SUPPLY);
        vm.expectRevert(abi.encodeWithSelector(ConfidentialTokenFactory.AlreadyCreated.selector, c));
        makes.create(address(plum));
    }

    function test_anotherQuoteCoin_canBeLocked_butHasNoPrice() public {
        core.setCurve(true, 7, 9);
        core.set(address(plum), 9, uint160(eve));
        assertEq(makes.infoOf(makes.create(address(plum))).underlying, address(plum));
        vm.expectRevert(abi.encodeWithSelector(OpenFourMarket.OtherQuote.selector, eve));
        reader.spot(address(plum));
    }

    function _closed(uint8 phase) internal {
        vm.expectRevert(abi.encodeWithSelector(OpenFourMarket.MarketClosed.selector, phase));
        reader.spot(address(plum));
    }

    function test_spot_followsThePhase_andRefusesAPoolNobodyMigratedTo() public {
        _closed(1); // the curve has no price yet
        core.setCurve(true, 7, 9);
        (uint256 num, uint256 den) = reader.spot(address(plum));
        assertEq(num, 7);
        assertEq(den, 9);

        core.setPhase(2);
        _closed(2);
        core.setPhase(3);
        _closed(3);
        core.setPair(address(core), address(plum), 100, 3); // a pair exists, but not the one OpenFour moved to
        _closed(3);
        plum.setPool(address(core));
        (num, den) = reader.spot(address(plum));
        assertEq(num, 3);
        assertEq(den, 100);
        core.setPair(address(core), address(usdc), 3, 100); // the same pool with the tokens the other way round
        (num, den) = reader.spot(address(plum));
        assertEq(num, 3);
        assertEq(den, 100);
        core.setPair(address(core), address(usdc), 0, 100);
        _closed(3);
    }
}
