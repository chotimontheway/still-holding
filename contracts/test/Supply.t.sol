// SPDX-License-Identifier: MIT
pragma solidity ^0.8.27;

import {ConfidentialTokenFactory} from "../src/ConfidentialTokenFactory.sol";
import {Base, Coin, MockMarket} from "./Base.sol";

/// The promise must hold for every supply the factory accepts, not only for one billion tokens.
contract SupplyTest is Base {
    uint64 constant LEAST = 10_000; // 0.01 token
    uint64 constant MOST = type(uint64).max / 2;

    function test_everyLevel_atEverySupply() public {
        uint64[4] memory supplies = [LEAST, 1e5 * 1e6, 1e11 * 1e6, MOST];
        uint16[5] memory bps = [uint16(1), 5, 10, 50, 100];
        for (uint256 i; i < 4; ++i) {
            _deploy(supplies[i]);
            _give(nam, supplies[i]);
            for (uint8 level; level < 5; ++level) {
                uint64 min = vault.minimumUnits(supplies[i], level);
                assertGe(uint256(min) * 10_000, uint256(supplies[i]) * bps[level]);
                assertLt(uint256(min - 1) * 10_000, uint256(supplies[i]) * bps[level]); // and not one unit more

                uint64 needed = uint64((uint256(min) * 5 + 3) / 4);
                assertFalse(_open(_lock(needed - 1, level, 1 days, 1 hours)));
                uint256 id = _lock(needed, level, 1 days, 1 hours);
                assertTrue(_open(id));
                _withdraw(id, plaintextOf(vault.getCall(id).allowance));
                assertGe(plaintextOf(vault.getCall(id).locked), min);
            }
        }
    }

    function test_theWholeSupplyInOneCall() public {
        _deploy(MOST);
        _give(nam, MOST);
        uint256 id = _lock(MOST, 4, 1 days, 1 hours);
        assertTrue(_open(id));
        vm.warp(vault.getCall(id).deadline);
        vm.prank(nam);
        vault.withdrawAll(id);
        assertEq(_bal(cx, nam), MOST);
    }

    function test_supplyOutsideTheLimitsIsRefused() public {
        uint256[2] memory bad = [uint256(LEAST) - 1, uint256(MOST) + 1];
        for (uint256 i; i < 2; ++i) {
            Coin t = new Coin("T", 18);
            MockMarket m = new MockMarket(nam, bad[i] * 1e12);
            m.setGood(address(t));
            ConfidentialTokenFactory f = new ConfidentialTokenFactory(m);
            vm.expectRevert(abi.encodeWithSelector(ConfidentialTokenFactory.SupplyOutOfRange.selector, bad[i]));
            f.create(address(t));
        }
    }
}
