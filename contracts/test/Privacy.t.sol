// SPDX-License-Identifier: MIT
pragma solidity ^0.8.27;

import {euint64, externalEuint64} from "@fhevm/solidity/lib/FHE.sol";
import {Vm} from "forge-std/Vm.sol";
import {CallVault} from "../src/CallVault.sol";
import {IAcl} from "./Base.sol";
import {DeskBase} from "./DeskBase.sol";

/// The same public story is played twice with different secret amounts. Everything an outsider can see (every event of
/// every contract, Zama's included, every return value, every revert and every getter) must come out the same.
contract PrivacyTest is DeskBase {
    struct Secrets {
        uint64 pay;
        uint64 lock;
        uint64 take;
        uint64 takeMore;
        uint64 sell;
    }

    bytes32 constant VERIFY_INPUT = keccak256("VerifyInput(address,bytes32,address,bytes,uint8,bytes32)");
    uint64 constant MADE_PUBLIC = 1_000e6; // converting back to the public token shows its amount, by design

    bytes32[] seen; // all that an outsider saw, word by word, each handle replaced by the number of its first use
    bytes32[] handles;
    mapping(bytes32 handle => uint256) number;
    uint256 refused;
    IAcl acl;

    function test_twoDifferentSecretsLookTheSame() public {
        acl = _acl();
        uint256 snapshot = vm.snapshotState();
        bytes32[] memory modest = _story(Secrets(303e6, 3_000_000e6, 400_000e6, 100_000e6, 1_000_000e6));
        vm.revertToState(snapshot);
        // Over the order cap, over the 20%, and more than the balance: each of them moves 0 and must not show.
        bytes32[] memory greedy = _story(Secrets(600e6, 9_999_999e6, 5_000_000e6, type(uint64).max, 77_000_000e6));
        assertGt(modest.length, 1_000);
        assertEq(refused, 1); // only the early withdrawAll, so the secrets did flow through every other step
        assertEq(modest, greedy);
    }

    /// The recorder must be able to see a difference, or the test above would prove nothing.
    function test_theRecorderSeesADifferentPublicAnswer() public {
        acl = _acl();
        uint256 snapshot = vm.snapshotState();
        bytes32[] memory yes = _story(Secrets(1e6, 3_000_000e6, 1e6, 1e6, 1e6));
        vm.revertToState(snapshot);
        bytes32[] memory no = _story(Secrets(1e6, 1_249_999e6, 1e6, 1e6, 1e6));
        assertNotEq(keccak256(abi.encode(yes)), keccak256(abi.encode(no)));
    }

    function _story(Secrets memory s) internal returns (bytes32[] memory) {
        _tx(nam, address(desk), FEE, _desk(desk.buy.selector, s.pay, type(uint64).max));
        (externalEuint64 h, bytes memory p) = encryptUint64(s.lock, address(cx), nam);
        _tx(
            nam,
            address(cx),
            0,
            abi.encodeWithSignature(
                "confidentialTransferAndCall(address,bytes32,bytes,bytes)",
                address(vault), h, p, abi.encode(CallVault.Terms(2, 7 days, 6 hours))
            )
        );
        (bool ok, bytes memory proof) = decryptPublicWithSignatures(vault.getCall(1).meets);
        _tx(eve, address(vault), 0, abi.encodeCall(vault.finalize, (1, ok, proof)));
        _tx(nam, address(vault), 0, abi.encodeCall(vault.withdrawAll, (1))); // too early
        _tx(nam, address(vault), 0, _take(s.take));
        _tx(nam, address(vault), 0, abi.encodeCall(vault.allowViewer, (1, eve)));
        euint64 shown;
        if (ok) shown = vault.getCall(1).locked; // a call that did not open has no viewer
        _tx(nam, address(vault), 0, _take(s.takeMore));
        _tx(nam, address(desk), FEE, _desk(desk.sell.selector, s.sell, 0));
        _tx(nam, address(vault), 0, abi.encodeCall(vault.announceExit, (1)));
        vm.warp(block.timestamp + 6 hours);
        _tx(nam, address(vault), 0, abi.encodeCall(vault.withdrawAll, (1)));
        _tx(nam, address(vault), 0, _take(s.take)); // after everything left
        (h, p) = encryptUint64(MADE_PUBLIC, address(cx), nam);
        bytes memory id = _tx(
            nam, address(cx), 0, abi.encodeWithSignature("unwrap(address,address,bytes32,bytes)", nam, nam, h, p)
        );
        _onlyTheAnswerAndTheConversionArePublic(abi.decode(id, (bytes32)), shown);
        return seen;
    }

    function _desk(bytes4 order, uint64 amount, uint64 limit) internal returns (bytes memory) {
        (externalEuint64 h, bytes memory p) = encryptUint64(amount, address(desk), nam);
        return abi.encodeWithSelector(order, h, p, limit);
    }

    function _take(uint64 amount) internal returns (bytes memory) {
        (externalEuint64 h, bytes memory p) = encryptUint64(amount, address(vault), nam);
        return abi.encodeCall(vault.withdraw, (1, h, p));
    }

    function _onlyTheAnswerAndTheConversionArePublic(bytes32 converted, euint64 shown) internal view {
        bytes32 answer = bytes32(abi.encode(vault.getCall(1).meets));
        for (uint256 i; i < handles.length; ++i) {
            bytes32 h = handles[i];
            assertEq(acl.isAllowedForDecryption(h), h == answer || h == converted);
            assertEq(acl.isAllowed(h, eve), h == euint64.unwrap(shown)); // the viewer: that one snapshot
            assertFalse(acl.isAllowed(h, keeper));
        }
    }

    // ---- the recorder ----

    function _tx(address from, address to, uint256 value, bytes memory data) internal returns (bytes memory ret) {
        vm.recordLogs();
        vm.prank(from);
        bool ok;
        (ok, ret) = to.call{value: value}(data);
        Vm.Log[] memory logs = vm.getRecordedLogs();
        if (!ok) ++refused;
        seen.push(bytes32(uint256(ok ? 1 : 0)));
        _words(ret, ok ? 0 : 4, ret.length); // a revert starts with 4 bytes of error name
        for (uint256 i; i < logs.length; ++i) {
            seen.push(bytes32(bytes20(logs[i].emitter)));
            for (uint256 j; j < logs[i].topics.length; ++j) _word(logs[i].topics[j]);
            // An encrypted input: the last field is the ciphertext proof itself, random by nature.
            _words(logs[i].data, 0, logs[i].topics[0] == VERIFY_INPUT ? 160 : logs[i].data.length);
        }
        _getters();
    }

    function _getters() internal {
        _view(address(vault), abi.encodeCall(vault.getCall, (1)));
        _view(address(vault), abi.encodeCall(vault.statusOf, (1)));
        _view(address(vault), abi.encodeCall(vault.callCount, ()));
        _view(address(desk), abi.encodeCall(desk.tokenBudget, ()));
        _view(address(desk), abi.encodeCall(desk.usdcBudget, ()));
        _view(address(desk), abi.encodeCall(desk.ordersOn, (nam, block.timestamp / 1 days)));
        _view(address(desk), abi.encodeCall(desk.buyPriceE12, ()));
        address[3] memory who = [nam, address(vault), address(desk)];
        for (uint256 i; i < 3; ++i) {
            _view(address(cx), abi.encodeCall(cx.confidentialBalanceOf, (who[i])));
            _view(address(cusdc), abi.encodeCall(cx.confidentialBalanceOf, (who[i])));
        }
        _view(address(cx), abi.encodeCall(cx.confidentialTotalSupply, ()));
        _view(address(cx), abi.encodeCall(cx.inferredTotalSupply, ()));
        seen.push(bytes32(nam.balance));
        seen.push(bytes32(feeTo.balance));
    }

    function _view(address to, bytes memory data) internal {
        (bool ok, bytes memory ret) = to.staticcall(data);
        _words(ret, ok ? 0 : 4, ret.length);
    }

    function _words(bytes memory data, uint256 from, uint256 to) internal {
        if (from > 0) _word(bytes32(bytes4(data)));
        for (uint256 i = from; i < to; i += 32) {
            bytes32 w;
            assembly ("memory-safe") {
                w := mload(add(add(data, 32), i))
            }
            _word(w);
        }
    }

    function _word(bytes32 w) internal {
        if (_isHandle(w)) {
            if (number[w] == 0) {
                handles.push(w);
                number[w] = handles.length;
            }
            w = bytes32(number[w]);
        }
        seen.push(w);
    }

    /// Zama's handle layout: 21 bytes of hash, 1 byte index, 8 bytes chain id, 1 byte type, 1 byte version.
    function _isHandle(bytes32 w) internal view returns (bool) {
        return uint64(uint256(w) >> 16) == block.chainid && uint256(w) >> 88 != 0 && uint8(uint256(w)) == 0;
    }
}
