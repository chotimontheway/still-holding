// SPDX-License-Identifier: MIT
pragma solidity ^0.8.27;

import {externalEuint64} from "@fhevm/solidity/lib/FHE.sol";
import {IERC20} from "@openzeppelin/contracts/interfaces/IERC20.sol";
import {ConfidentialToken} from "../src/ConfidentialToken.sol";
import {PriceFeed} from "../src/PriceFeed.sol";
import {PrivateDesk} from "../src/PrivateDesk.sol";
import {IMarket} from "../src/interfaces/IMarket.sol";
import {Base} from "./Base.sol";

abstract contract DeskBase is Base {
    uint256 constant FEE = 0.0002 ether;
    uint64 constant CAP = 5_000_000e6; // 0.5% of 1e9
    ConfidentialToken cusdc;
    PriceFeed feed;
    PrivateDesk desk;
    address keeper = makeAddr("keeper");
    address payable feeTo = payable(makeAddr("feeTo"));

    function setUp() public override {
        super.setUp();
        cusdc = new ConfidentialToken(IERC20(address(usdc)), "cUSDC", "cUSDC");
        _openDesk(market, 100_000_000e6, 10_000e6); // 10% of supply, so 20 buys
        _usdc(nam, 1_000e6);
        vm.deal(nam, 1 ether);
    }

    /// A funded desk for the current token X, with 30 minutes of prices behind it.
    function _openDesk(IMarket m, uint256 tokenUnits, uint256 usdcUnits) internal {
        feed = new PriceFeed(m);
        desk = new PrivateDesk(factory, address(cx), address(cusdc), feed, FEE, feeTo);
        x.mint(address(this), tokenUnits * 1e12);
        usdc.mint(address(this), usdcUnits);
        x.approve(address(desk), type(uint256).max);
        usdc.approve(address(desk), type(uint256).max);
        desk.fund(tokenUnits, usdcUnits);
        _pokes(6);
    }

    /// One poke in each of the next n slots.
    function _pokes(uint256 n) internal {
        for (uint256 i; i < n; ++i) {
            vm.warp(block.timestamp + 5 minutes);
            _poke();
        }
    }

    function _poke() internal {
        vm.prank(keeper, keeper);
        feed.poke(address(x));
    }

    function _usdc(address to, uint64 a) internal {
        usdc.mint(to, a);
        vm.startPrank(to);
        usdc.approve(address(cusdc), a);
        cusdc.wrap(to, a);
        cusdc.setOperator(address(desk), uint48(block.timestamp + 1 hours));
        cx.setOperator(address(desk), uint48(block.timestamp + 1 hours));
        vm.stopPrank();
    }

    function _buy(address who, uint64 pay) internal returns (uint64) {
        (externalEuint64 h, bytes memory p) = encryptUint64(pay, address(desk), who);
        vm.prank(who);
        return plaintextOf(desk.buy{value: FEE}(h, p, type(uint64).max));
    }

    function _sell(address who, uint64 amt) internal returns (uint64) {
        (externalEuint64 h, bytes memory p) = encryptUint64(amt, address(desk), who);
        vm.prank(who);
        return plaintextOf(desk.sell{value: FEE}(h, p, 0));
    }
}
