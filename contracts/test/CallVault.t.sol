// SPDX-License-Identifier: MIT
pragma solidity ^0.8.27;

import {FHE, ebool, euint64, externalEuint64} from "@fhevm/solidity/lib/FHE.sol";
import {ZamaBscConfig} from "@fhevm/solidity/config/ZamaConfig.sol";
import {ERC7984} from "@openzeppelin/confidential-contracts/token/ERC7984/ERC7984.sol";
import {CallVault} from "../src/CallVault.sol";
import {ConfidentialToken} from "../src/ConfidentialToken.sol";
import {ConfidentialTokenFactory} from "../src/ConfidentialTokenFactory.sol";
import {Base, IAcl} from "./Base.sol";

/// A caller that is a contract: it does many things in one transaction, and tries to step back into the vault
/// if it is ever called while tokens arrive.
contract BatchCaller is ZamaBscConfig {
    CallVault internal immutable vault;
    ConfidentialToken internal immutable cx;
    uint256 public callbacks;

    constructor(CallVault v, ConfidentialToken c) { (vault, cx) = (v, c); }

    /// The whole balance, twice, with the same handle.
    function lockTwice() external {
        euint64 all = cx.confidentialBalanceOf(address(this));
        for (uint256 i; i < 2; ++i) {
            cx.confidentialTransferAndCall(address(vault), all, abi.encode(CallVault.Terms(2, 7 days, 6 hours)));
        }
    }

    /// Takes the same 20% three times with the same handle, in one transaction with the exit notice.
    function grab(uint256 id) external {
        externalEuint64 fifth = externalEuint64.wrap(euint64.unwrap(vault.getCall(id).allowance));
        vault.withdraw(id, fifth, "");
        vault.withdraw(id, fifth, "");
        vault.announceExit(id);
        vault.withdraw(id, fifth, "");
    }

    function onConfidentialTransferReceived(address, address, euint64, bytes calldata) external returns (ebool) {
        ++callbacks;
        vault.withdrawAll(1);
        return FHE.asEbool(true);
    }
}

contract CallVaultTest is Base {
    uint64 constant M3 = 3_000_000e6;
    uint8 constant L01 = 2; // 0.1% = 1,000,000 tokens

    function _opened() internal returns (uint256 id) {
        id = _lock(M3, L01, 7 days, 6 hours);
        assertTrue(_open(id));
    }

    function _is(uint256 id, CallVault.Status s) internal view {
        assertEq(uint8(vault.statusOf(id)), uint8(s));
    }

    function test_openAndHold_kept() public {
        uint256 id = _opened();
        _is(id, CallVault.Status.Holding);
        assertEq(vault.getCall(id).minUnits, 1_000_000e6);
        assertEq(_bal(cx, nam), 7_000_000e6);
        vm.warp(vault.getCall(id).deadline);
        _is(id, CallVault.Status.Kept);
        vm.prank(nam);
        vault.withdrawAll(id);
        assertEq(_bal(cx, nam), 10_000_000e6);
        assertEq(_bal(cx, address(vault)), 0);
        vm.prank(nam); // again: moves 0
        vault.withdrawAll(id);
        assertEq(_bal(cx, nam), 10_000_000e6);
    }

    function test_exactBoundaryOfMinimum() public {
        uint256 id = _lock(1_250_000e6, L01, 7 days, 6 hours);
        assertTrue(_open(id));
        id = _lock(1_250_000e6 - 1, L01, 7 days, 6 hours);
        assertFalse(_open(id));
    }

    function test_belowMinimum_tokensComeBackAtOnce_notOpened() public {
        uint256 id = _lock(1_000_000e6, L01, 7 days, 6 hours); // 80% is below 1,000,000
        assertEq(_bal(cx, nam), 10_000_000e6);
        assertEq(plaintextOf(vault.getCall(id).locked), 0);
        assertFalse(_open(id));
        _is(id, CallVault.Status.NotOpened);
        (externalEuint64 h, bytes memory p) = encryptUint64(1, address(vault), nam);
        vm.prank(nam);
        vm.expectRevert(CallVault.WrongState.selector);
        vault.withdraw(id, h, p);
    }

    function test_moreThanBalance_isNotOpened_andTouchesNoOtherCall() public {
        uint256 good = _opened();
        uint256 bad = _lock(50_000_000e6, 0, 7 days, 6 hours);
        assertFalse(_open(bad));
        assertEq(_bal(cx, address(vault)), M3);
        assertEq(plaintextOf(vault.getCall(good).locked), M3);
    }

    function test_takeProfit_overLimitMovesZero() public {
        uint256 id = _opened();
        assertEq(_withdraw(id, 400_000e6), 400_000e6);
        assertEq(_withdraw(id, 200_000e6 + 1), 0);
        assertEq(_withdraw(id, type(uint64).max), 0);
        assertEq(_withdraw(id, 200_000e6), 200_000e6);
        assertEq(_withdraw(id, 1), 0);
        assertEq(plaintextOf(vault.getCall(id).locked), 2_400_000e6);
        vm.prank(nam);
        vm.expectRevert(CallVault.NotFree.selector);
        vault.withdrawAll(id);
    }

    function test_exit_isBrokenForever_andWaits() public {
        uint256 id = _opened();
        vm.prank(nam);
        vault.announceExit(id);
        _is(id, CallVault.Status.ExitAnnounced);
        vm.prank(nam);
        vm.expectRevert(CallVault.ExitAlreadyAnnounced.selector);
        vault.announceExit(id);
        assertEq(_withdraw(id, 600_000e6 + 1), 0); // notice still running: 20% rule still holds
        vm.warp(block.timestamp + 6 hours - 1);
        vm.prank(nam);
        vm.expectRevert(CallVault.NotFree.selector);
        vault.withdrawAll(id);
        vm.warp(block.timestamp + 1);
        _is(id, CallVault.Status.Broken);
        vm.prank(nam);
        vault.withdrawAll(id);
        assertEq(_bal(cx, nam), 10_000_000e6);
        vm.warp(block.timestamp + 90 days);
        _is(id, CallVault.Status.Broken); // the deadline does not wash it
    }

    function test_exitRefusedNearTheEnd() public {
        uint256 id = _opened();
        uint48 end = vault.getCall(id).deadline;
        vm.warp(end - 6 hours);
        vm.prank(nam);
        vm.expectRevert(CallVault.TooLateToExit.selector);
        vault.announceExit(id);
        vm.warp(end - 6 hours - 1);
        vm.prank(nam);
        vault.announceExit(id);
        vm.warp(end);
        _is(id, CallVault.Status.Broken);
    }

    function test_checkWindow_finalizeAndTakeBackNeverOverlap() public {
        uint256 id = _lock(M3, L01, 24 hours, 1 hours);
        (bool ok, bytes memory proof) = decryptPublicWithSignatures(vault.getCall(id).meets);
        vm.warp(block.timestamp + 24 hours - 1);
        vm.prank(nam);
        vm.expectRevert(CallVault.CheckWindowOpen.selector);
        vault.takeBack(id);
        vm.warp(block.timestamp + 1);
        vm.expectRevert(CallVault.CheckWindowOver.selector);
        vault.finalize(id, ok, proof);
        vm.prank(nam);
        vault.takeBack(id);
        _is(id, CallVault.Status.TakenBack);
        assertEq(_bal(cx, nam), 10_000_000e6);
        vm.prank(nam);
        vm.expectRevert(CallVault.WrongState.selector);
        vault.takeBack(id);
    }

    function test_proofs_forgedOtherCallAndReplay() public {
        uint256 good = _lock(M3, L01, 7 days, 6 hours);
        uint256 bad = _lock(1e6, L01, 7 days, 6 hours);
        (, bytes memory goodProof) = decryptPublicWithSignatures(vault.getCall(good).meets);
        (, bytes memory badProof) = decryptPublicWithSignatures(vault.getCall(bad).meets);
        vm.expectRevert();
        vault.finalize(bad, true, goodProof);
        vm.expectRevert();
        vault.finalize(bad, true, badProof);
        vault.finalize(bad, false, badProof);
        vault.finalize(good, true, goodProof);
        vm.expectRevert(CallVault.WrongState.selector);
        vault.finalize(good, true, goodProof);
    }

    function test_onlyOurTokens_onlyTheHolder_onlyGoodTerms() public {
        vm.prank(eve);
        vm.expectRevert(abi.encodeWithSelector(ConfidentialTokenFactory.UnknownToken.selector, eve));
        vault.onConfidentialTransferReceived(
            nam, nam, euint64.wrap(bytes32(uint256(1))), abi.encode(CallVault.Terms(L01, 7 days, 6 hours))
        );
        // an operator may move Nam's tokens but may not open a call in his name
        vm.prank(nam);
        cx.setOperator(eve, uint48(block.timestamp + 1 days));
        (externalEuint64 h, bytes memory p) = encryptUint64(M3, address(cx), eve);
        vm.prank(eve);
        vm.expectRevert(CallVault.OperatorNotAllowed.selector);
        cx.confidentialTransferFromAndCall(
            nam, address(vault), h, p, abi.encode(CallVault.Terms(L01, 7 days, 6 hours))
        );
        (h, p) = encryptUint64(M3, address(cx), nam);
        CallVault.Terms[5] memory bad = [
            CallVault.Terms(5, 7 days, 6 hours),
            CallVault.Terms(L01, 24 hours - 1, 6 hours),
            CallVault.Terms(L01, 90 days + 1, 6 hours),
            CallVault.Terms(L01, 7 days, 2 hours),
            CallVault.Terms(L01, 24 hours, 24 hours)
        ];
        for (uint256 i; i < 5; ++i) {
            vm.prank(nam);
            vm.expectRevert(CallVault.BadTerms.selector);
            cx.confidentialTransferAndCall(address(vault), h, p, abi.encode(bad[i]));
        }
    }

    function test_emptySpamCallNeverOpens() public {
        vm.prank(eve);
        cx.confidentialTransferAndCall(
            address(vault), externalEuint64.wrap(0), "", abi.encode(CallVault.Terms(0, 1 days, 1 hours))
        );
        assertFalse(_open(vault.callCount()));
    }

    function test_strangerCannotTouchACall() public {
        uint256 id = _opened();
        (externalEuint64 h, bytes memory p) = encryptUint64(1, address(vault), eve);
        vm.startPrank(eve);
        vm.expectRevert(CallVault.NotCaller.selector);
        vault.withdraw(id, h, p);
        vm.expectRevert(CallVault.NotCaller.selector);
        vault.announceExit(id);
        vm.expectRevert(CallVault.NotCaller.selector);
        vault.allowViewer(id, eve);
        vm.stopPrank();
    }

    function externalPublic(euint64 v) external returns (uint64) {
        return decryptPublic(v);
    }

    /// What a viewer can do: read it, and also publish it for everyone with Zama's proof. The site must warn.
    function test_viewer_readsOnce_andCanPublishForever() public {
        uint256 id = _opened();
        euint64 locked = vault.getCall(id).locked;
        vm.expectRevert();
        this.externalPublic(locked);
        vm.prank(nam);
        vault.allowViewer(id, eve);
        assertEq(decrypt(locked, address(vault), eveKey), M3);
        vm.prank(nam);
        vm.expectRevert(CallVault.BadViewer.selector);
        vault.allowViewer(id, makeAddr("second"));
        bytes32[] memory hs = new bytes32[](1);
        hs[0] = euint64.unwrap(locked);
        IAcl acl = _acl();
        vm.prank(eve);
        acl.allowForDecryption(hs);
        assertEq(decryptPublic(locked), M3); // now public for anybody
        // a later withdrawal makes a new handle the viewer cannot read
        _withdraw(id, 1e6);
        euint64 next = vault.getCall(id).locked;
        vm.expectRevert();
        this.externalPublic(next);
    }

    /// The withdrawal cap still works with no relayer: an empty proof accepts a handle the caller already holds.
    function test_emptyProofWithOwnHandle() public {
        uint256 id = _opened();
        euint64 a = vault.getCall(id).allowance;
        vm.prank(nam);
        vault.withdraw(id, externalEuint64.wrap(euint64.unwrap(a)), "");
        assertEq(plaintextOf(vault.getCall(id).locked), 2_400_000e6);
    }

    function testFuzz_openMeansMinimumStays(uint64 amount, uint8 level, uint64 w1, uint64 w2) public {
        amount = uint64(bound(amount, 0, 10_000_000e6));
        level = uint8(bound(level, 0, 4));
        uint256 id = _lock(amount, level, 7 days, 6 hours);
        bool ok = _open(id);
        uint64 min = vault.getCall(id).minUnits;
        assertEq(ok, uint256(amount) * 4 >= uint256(min) * 5);
        if (!ok) {
            assertEq(_bal(cx, nam), 10_000_000e6);
            return;
        }
        _withdraw(id, uint64(bound(w1, 0, amount)));
        _withdraw(id, uint64(bound(w2, 0, amount)));
        _withdraw(id, plaintextOf(vault.getCall(id).allowance));
        assertGe(plaintextOf(vault.getCall(id).locked), min);
        vm.warp(vault.getCall(id).deadline);
        vm.prank(nam);
        vault.withdrawAll(id);
        assertEq(_bal(cx, nam), 10_000_000e6);
    }

    function test_twoCallers_oneExits_theOtherDoesNotMove() public {
        _give(eve, 5_000_000e6);
        uint256 hers = _lockAs(eve, 2_000_000e6, L01, 7 days, 6 hours);
        _open(hers);
        uint256 his = _opened();
        CallVault.Call memory before = vault.getCall(hers);
        euint64 herBalance = cx.confidentialBalanceOf(eve);

        _withdraw(his, 600_000e6);
        vm.prank(nam);
        vault.announceExit(his);
        vm.warp(block.timestamp + 6 hours);
        vm.prank(nam);
        vault.withdrawAll(his);

        _is(his, CallVault.Status.Broken);
        _is(hers, CallVault.Status.Holding);
        assertEq(keccak256(abi.encode(vault.getCall(hers))), keccak256(abi.encode(before)));
        assertEq(euint64.unwrap(cx.confidentialBalanceOf(eve)), euint64.unwrap(herBalance));
        assertEq(_bal(cx, address(vault)), 2_000_000e6);
    }

    function test_takeBack_afterANoThatNobodyPosted_movesZero() public {
        uint256 good = _opened();
        uint256 id = _lock(1e6, L01, 7 days, 6 hours);
        assertEq(_bal(cx, nam), 7_000_000e6); // came back at once
        vm.warp(block.timestamp + 24 hours);
        vm.prank(nam);
        assertEq(plaintextOf(vault.takeBack(id)), 0);
        _is(id, CallVault.Status.TakenBack);
        assertEq(_bal(cx, nam), 7_000_000e6);
        assertEq(_bal(cx, address(vault)), plaintextOf(vault.getCall(good).locked));
    }

    /// Every handle is public. Nobody may feed Nam's into anything that would answer a question about it.
    function test_aStrangerCannotUseNamsHandlesOrProofs() public {
        _give(eve, 5_000_000e6);
        uint256 hers = _lockAs(eve, 2_000_000e6, L01, 7 days, 6 hours);
        _open(hers);
        euint64 secret = vault.getCall(_opened()).locked;
        bytes memory terms = abi.encode(CallVault.Terms(0, 1 days, 1 hours));
        bytes memory notHers =
            abi.encodeWithSelector(ERC7984.ERC7984UnauthorizedUseOfEncryptedAmount.selector, secret, eve);

        vm.startPrank(eve);
        vm.expectRevert(abi.encodeWithSelector(FHE.SenderNotAllowedToUseHandle.selector, secret, eve));
        vault.withdraw(hers, externalEuint64.wrap(euint64.unwrap(secret)), "");
        vm.expectRevert(notHers);
        cx.confidentialTransferAndCall(address(vault), secret, terms);
        vm.expectRevert(notHers);
        cx.requestDiscloseEncryptedAmount(secret);
        vm.expectRevert(notHers);
        cx.unwrap(eve, eve, secret);
        vm.stopPrank();

        // the input and proof of a transaction of his that is still waiting
        (externalEuint64 h, bytes memory p) = encryptUint64(M3, address(vault), nam);
        vm.prank(eve);
        vm.expectRevert();
        vault.withdraw(hers, h, p);
        vm.prank(nam); // and his own proof for one contract is worth nothing in another
        vm.expectRevert();
        cx.confidentialTransferAndCall(address(vault), h, p, terms);
    }

    /// Let in after a withdrawal, a viewer sees what is left, and nothing that leads back to the first amount.
    function test_viewerSeesOneSnapshot_notThePast() public {
        uint256 id = _opened();
        euint64 first = vault.getCall(id).locked;
        (externalEuint64 h, bytes memory p) = encryptUint64(400_000e6, address(vault), nam);
        vm.prank(nam);
        euint64 sent = vault.withdraw(id, h, p);
        vm.prank(nam);
        vault.allowViewer(id, eve);
        CallVault.Call memory c = vault.getCall(id);
        assertTrue(_acl().isAllowed(euint64.unwrap(c.locked), eve));
        euint64[3] memory closed = [first, sent, c.allowance];
        for (uint256 i; i < 3; ++i) {
            assertFalse(_acl().isAllowed(euint64.unwrap(closed[i]), eve));
        }
    }

    function test_contractCaller_manyStepsInOneTransaction_sameRules() public {
        BatchCaller bot = new BatchCaller(vault, cx);
        _give(address(bot), M3);
        bot.lockTwice();
        assertTrue(_open(1));
        assertFalse(_open(2)); // the second time there was nothing left to lock
        bot.grab(1);
        assertEq(plaintextOf(vault.getCall(1).locked), 2_400_000e6);
        assertEq(_bal(cx, address(bot)), 600_000e6);
        vm.warp(block.timestamp + 6 hours);
        vm.prank(address(bot));
        vault.withdrawAll(1);
        assertEq(_bal(cx, address(bot)), M3);
        assertEq(bot.callbacks(), 0); // tokens leave without a callback, so there is no moment to step back in
    }

    function test_hcuAndGas() public {
        _opened(); // warm vault balance
        (externalEuint64 h, bytes memory p) = encryptUint64(M3, address(cx), nam);
        bytes memory terms = abi.encode(CallVault.Terms(L01, 7 days, 6 hours));
        resetHCU();
        vm.prank(nam);
        cx.confidentialTransferAndCall(address(vault), h, p, terms);
        _report("lock (hcu, depth, gas)");
        uint256 id = vault.callCount();
        (bool ok, bytes memory proof) = decryptPublicWithSignatures(vault.getCall(id).meets);
        resetHCU();
        vault.finalize(id, ok, proof);
        _report("finalize");
        (h, p) = encryptUint64(100e6, address(vault), nam);
        resetHCU();
        vm.prank(nam);
        vault.withdraw(id, h, p);
        _report("withdraw before end");
        resetHCU();
        vm.prank(nam);
        vault.allowViewer(id, eve);
        _report("allowViewer");
        resetHCU();
        vm.prank(nam);
        vault.announceExit(id);
        _report("announceExit");
        vm.warp(block.timestamp + 6 hours);
        resetHCU();
        vm.prank(nam);
        vault.withdrawAll(id);
        _report("withdrawAll");
        x.mint(nam, 1e18);
        resetHCU();
        vm.prank(nam);
        cx.wrap(nam, 1e18);
        _report("wrap");
    }
}
