// SPDX-License-Identifier: MIT
pragma solidity ^0.8.27;

import {externalEuint64} from "@fhevm/solidity/lib/FHE.sol";
import {CallVault} from "../src/CallVault.sol";
import {Base} from "./Base.sol";

/// Random histories of two callers in one vault. A loop and not a Foundry invariant test, because here every
/// step stays its own transaction, so a permission that only lived for one transaction would be found.
contract VaultAccountingTest is Base {
    uint64 constant EACH = 10_000_000e6;
    uint256 constant STEPS = 24;
    mapping(uint256 id => uint64) start; // what each call began with
    uint64 stray; // sent to the vault without a call: lost, and never counted as anybody's

    /// forge-config: default.fuzz.runs = 32
    function testFuzz_theVaultAlwaysHoldsWhatItOwes(uint256 seed) public {
        _give(eve, EACH);
        for (uint256 i; i < STEPS; ++i) {
            _step(uint256(keccak256(abi.encode(seed, i))));
            _check();
        }
        _everybodyLeaves();
    }

    function _step(uint256 r) internal {
        uint256 what = r % 8;
        uint256 count = vault.callCount();
        uint64 amount = uint64((r >> 64) % (EACH / 2));
        if (what < 2 || count == 0) {
            uint32 duration = uint32(1 days + (r >> 16) % 3 days);
            uint256 made = _lockAs(r & 256 == 0 ? nam : eve, amount, uint8((r >> 9) % 4), duration, 6 hours);
            start[made] = plaintextOf(vault.getCall(made).locked);
            return;
        }
        uint256 id = 1 + (r >> 32) % count;
        CallVault.Call memory c = vault.getCall(id);
        if (what == 2) {
            vm.warp(block.timestamp + (r >> 40) % 1 days);
        } else if (what == 3) {
            (externalEuint64 h, bytes memory p) = encryptUint64(amount / 1000, address(cx), c.caller);
            vm.prank(c.caller);
            stray += plaintextOf(cx.confidentialTransfer(address(vault), h, p));
        } else if (c.state == CallVault.State.Checking) {
            if (block.timestamp < c.lockedAt + 1 days) _open(id);
            else _as(c.caller, abi.encodeCall(vault.takeBack, (id)));
        } else if (what < 6) {
            if (c.state == CallVault.State.Open) _withdraw(id, uint64((r >> 64) % (start[id] / 5 + 2)));
        } else if (what == 6) {
            _as(c.caller, abi.encodeCall(vault.announceExit, (id))); // refused when it is too late: fine
        } else {
            _as(c.caller, abi.encodeCall(vault.withdrawAll, (id))); // refused before the end: fine
        }
    }

    function _as(address who, bytes memory data) internal returns (bool ok) {
        vm.prank(who);
        (ok,) = address(vault).call(data);
    }

    function _check() internal {
        uint256 owed;
        for (uint256 id = 1; id <= vault.callCount(); ++id) {
            uint64 locked = plaintextOf(vault.getCall(id).locked);
            owed += locked;
            CallVault.Status s = vault.statusOf(id);
            if (s == CallVault.Status.Holding || s == CallVault.Status.ExitAnnounced) {
                assertGe(locked, vault.getCall(id).minUnits);
                assertGe(locked, start[id] - start[id] / 5);
            }
        }
        assertEq(owed + stray, _bal(cx, address(vault)));
        assertEq(owed + stray + _bal(cx, nam) + _bal(cx, eve), 2 * uint256(EACH));
    }

    /// Nothing can be stuck: whatever happened before, each caller gets every unit out alone.
    function _everybodyLeaves() internal {
        vm.warp(block.timestamp + 90 days);
        for (uint256 id = 1; id <= vault.callCount(); ++id) {
            CallVault.Call memory c = vault.getCall(id);
            if (c.state == CallVault.State.Checking) assertTrue(_as(c.caller, abi.encodeCall(vault.takeBack, (id))));
            if (c.state == CallVault.State.Open) assertTrue(_as(c.caller, abi.encodeCall(vault.withdrawAll, (id))));
        }
        assertEq(_bal(cx, address(vault)), stray);
        assertEq(stray + _bal(cx, nam) + _bal(cx, eve), 2 * uint256(EACH));
    }
}
