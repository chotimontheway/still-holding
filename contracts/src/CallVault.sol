// SPDX-License-Identifier: MIT
pragma solidity ^0.8.27;

import {FHE, ebool, euint64, externalEuint64} from "@fhevm/solidity/lib/FHE.sol";
import {ZamaBscConfig} from "@fhevm/solidity/config/ZamaConfig.sol";
import {IERC7984} from "@openzeppelin/confidential-contracts/interfaces/IERC7984.sol";
import {IERC7984Receiver} from "@openzeppelin/confidential-contracts/interfaces/IERC7984Receiver.sol";
import {ReentrancyGuardTransient} from "@openzeppelin/contracts/utils/ReentrancyGuardTransient.sol";
import {ConfidentialTokenFactory} from "./ConfidentialTokenFactory.sol";

/// @title CallVault: a caller locks encrypted tokens and proves in public that at least a minimum stays locked.
/// No owner, no upgrade, no pause. Amounts are never made public by this contract; one boolean per call is.
contract CallVault is IERC7984Receiver, ZamaBscConfig, ReentrancyGuardTransient {
    /// Stored state. ExitAnnounced, Broken and Kept come from the clock in statusOf: no transaction needed.
    enum State { None, Checking, Open, NotOpened, TakenBack }
    enum Status { None, Checking, NotOpened, TakenBack, Holding, ExitAnnounced, Broken, Kept }

    struct Terms {
        uint8 level; // 0..4, see minimumBps
        uint32 duration; // seconds, 24 hours to 90 days
        uint32 notice; // 1, 6 or 24 hours, and shorter than duration
    }

    struct Call {
        address caller;
        uint48 lockedAt;
        uint48 deadline;
        address token; // ConfidentialToken
        uint48 exitAt; // 0 until announceExit, then the time the exit opens
        uint32 notice;
        State state;
        uint8 level;
        address viewer; // at most one, ever
        uint48 answeredAt; // when the yes or no was posted
        uint64 minUnits; // public minimum, fixed at lock time
        euint64 locked; // still in the vault
        euint64 allowance; // may still leave before the end, starts at floor(locked / 5)
        ebool meets; // the only value this contract ever makes public
    }

    uint256 public constant MIN_DURATION = 24 hours;
    uint256 public constant MAX_DURATION = 90 days;
    uint256 public constant CHECK_WINDOW = 24 hours;

    ConfidentialTokenFactory public immutable factory;
    uint256 public callCount; // ids start at 1
    mapping(uint256 id => Call) internal _calls;

    event CallLocked(
        uint256 indexed id,
        address indexed caller,
        address indexed token,
        uint8 level,
        uint64 minUnits,
        uint48 lockedAt,
        uint48 deadline,
        uint32 notice,
        ebool meets
    );
    event CallOpened(uint256 indexed id);
    event CallNotOpened(uint256 indexed id);
    event CallTakenBack(uint256 indexed id);
    event ExitAnnounced(uint256 indexed id, uint48 exitAt);
    /// A withdrawal transaction happened. It does NOT prove that anything left: an oversized one moves 0.
    event WithdrawalMade(uint256 indexed id, bool beforeEnd, euint64 amount);
    event ViewerAllowed(uint256 indexed id, address indexed viewer, euint64 amount);

    error OperatorNotAllowed();
    error BadTerms();
    error NotCaller();
    error WrongState();
    error CheckWindowOver();
    error CheckWindowOpen();
    error TooLateToExit();
    error ExitAlreadyAnnounced();
    error NotFree();
    error BadViewer();

    constructor(ConfidentialTokenFactory factory_) {
        factory = factory_;
    }

    modifier onlyCaller(uint256 id) {
        if (msg.sender != _calls[id].caller) revert NotCaller();
        _;
    }

    // ---- lock: token.confidentialTransferAndCall(vault, encAmount, proof, abi.encode(Terms)) ----

    /// Returning false makes the token send the same amount back in the same transaction.
    function onConfidentialTransferReceived(address operator, address from, euint64 amount, bytes calldata data)
        external
        nonReentrant
        returns (ebool meets)
    {
        uint64 supply = factory.infoOf(msg.sender).supplyUnits; // reverts for any token our factory did not make
        if (operator != from) revert OperatorNotAllowed();
        Terms memory t = abi.decode(data, (Terms));
        if (t.duration < MIN_DURATION || t.duration > MAX_DURATION || t.notice >= t.duration) revert BadTerms();
        if (t.notice != 1 hours && t.notice != 6 hours && t.notice != 24 hours) revert BadTerms();
        uint64 minUnits = minimumUnits(supply, t.level);

        // 80% of amount >= minUnits is the same as amount >= ceil(5 * minUnits / 4).
        // The right side is public, so this is one cheap comparison that cannot overflow.
        meets = FHE.ge(amount, uint64((uint256(minUnits) * 5 + 3) / 4));
        euint64 locked = FHE.select(meets, amount, FHE.asEuint64(0));

        uint256 id = ++callCount;
        Call storage c = _calls[id];
        c.caller = from;
        c.lockedAt = uint48(block.timestamp);
        c.deadline = uint48(block.timestamp + t.duration);
        c.token = msg.sender;
        c.notice = t.notice;
        c.state = State.Checking;
        c.level = t.level;
        c.minUnits = minUnits;
        c.meets = meets;
        _bookLocked(c, locked);
        _bookAllowance(c, FHE.div(locked, 5));

        FHE.allowThis(meets);
        FHE.makePubliclyDecryptable(meets);
        FHE.allowTransient(meets, msg.sender);
        emit CallLocked(id, from, msg.sender, t.level, minUnits, c.lockedAt, c.deadline, t.notice, meets);
    }

    // ---- the one public answer ----

    /// Anyone can post Zama's answer. The handle comes from storage, so a proof for another call is refused.
    function finalize(uint256 id, bool meets, bytes calldata decryptionProof) external {
        Call storage c = _calls[id];
        if (c.state != State.Checking) revert WrongState();
        if (block.timestamp >= c.lockedAt + CHECK_WINDOW) revert CheckWindowOver();
        bytes32[] memory handles = new bytes32[](1);
        handles[0] = FHE.toBytes32(c.meets);
        FHE.checkSignatures(handles, abi.encode(meets), decryptionProof);
        c.answeredAt = uint48(block.timestamp);
        if (meets) {
            c.state = State.Open;
            emit CallOpened(id);
        } else {
            c.state = State.NotOpened; // the tokens already went back when they were sent
            emit CallNotOpened(id);
        }
    }

    /// No answer within 24 hours: the caller takes everything back and the call never opens.
    function takeBack(uint256 id) external nonReentrant onlyCaller(id) returns (euint64 sent) {
        Call storage c = _calls[id];
        if (c.state != State.Checking) revert WrongState();
        if (block.timestamp < c.lockedAt + CHECK_WINDOW) revert CheckWindowOpen();
        c.state = State.TakenBack;
        sent = _send(c, c.locked);
        emit CallTakenBack(id);
    }

    // ---- while it runs ----

    /// Cannot be cancelled. The call is broken for good from here, even if the caller then stays.
    function announceExit(uint256 id) external onlyCaller(id) {
        Call storage c = _calls[id];
        if (c.state != State.Open) revert WrongState();
        if (c.exitAt != 0) revert ExitAlreadyAnnounced();
        uint256 exitAt = block.timestamp + c.notice;
        if (exitAt >= c.deadline) revert TooLateToExit(); // also true after the deadline
        c.exitAt = uint48(exitAt);
        emit ExitAnnounced(id, uint48(exitAt));
    }

    /// Before the end: at most 20% in total, anything above that moves 0. After the end: up to everything.
    function withdraw(uint256 id, externalEuint64 encAmount, bytes calldata proof)
        external
        nonReentrant
        onlyCaller(id)
        returns (euint64 sent)
    {
        Call storage c = _calls[id];
        if (c.state != State.Open) revert WrongState();
        euint64 want = FHE.fromExternal(encAmount, proof);
        bool free = _isFree(c);
        euint64 amount = FHE.select(FHE.le(want, free ? c.locked : c.allowance), want, FHE.asEuint64(0));
        sent = _send(c, amount);
        if (!free) _bookAllowance(c, FHE.sub(c.allowance, sent));
        emit WithdrawalMade(id, !free, sent);
    }

    /// Everything, with no encrypted input, so it works even when the Zama relayer is down.
    function withdrawAll(uint256 id) external nonReentrant onlyCaller(id) returns (euint64 sent) {
        Call storage c = _calls[id];
        if (c.state != State.Open) revert WrongState();
        if (!_isFree(c)) revert NotFree();
        sent = _send(c, c.locked);
        emit WithdrawalMade(id, false, sent);
    }

    /// One wallet, once, may read the amount as it is now. Permanent: that wallet can even publish it with proof.
    function allowViewer(uint256 id, address viewer) external onlyCaller(id) {
        Call storage c = _calls[id];
        if (c.state != State.Open) revert WrongState();
        if (c.viewer != address(0) || viewer == address(0) || viewer == msg.sender) revert BadViewer();
        c.viewer = viewer;
        FHE.allow(c.locked, viewer);
        emit ViewerAllowed(id, viewer, c.locked);
    }

    // ---- views ----

    function minimumBps(uint8 level) public pure returns (uint256) {
        if (level == 0) return 1; // 0.01%
        if (level == 1) return 5; // 0.05%
        if (level == 2) return 10; // 0.1%
        if (level == 3) return 50; // 0.5%
        if (level == 4) return 100; // 1%
        revert BadTerms();
    }

    /// Rounded up, so "at least X%" is never short by a unit.
    function minimumUnits(uint64 supplyUnits, uint8 level) public pure returns (uint64) {
        return uint64((uint256(supplyUnits) * minimumBps(level) + 9_999) / 10_000);
    }

    function getCall(uint256 id) external view returns (Call memory) {
        return _calls[id];
    }

    function statusOf(uint256 id) external view returns (Status) {
        Call storage c = _calls[id];
        if (c.state == State.None) return Status.None;
        if (c.state == State.Checking) return Status.Checking;
        if (c.state == State.NotOpened) return Status.NotOpened;
        if (c.state == State.TakenBack) return Status.TakenBack;
        if (c.exitAt != 0) return block.timestamp < c.exitAt ? Status.ExitAnnounced : Status.Broken;
        return block.timestamp < c.deadline ? Status.Holding : Status.Kept;
    }

    // ---- internal ----

    function _isFree(Call storage c) internal view returns (bool) {
        return block.timestamp >= c.deadline || (c.exitAt != 0 && block.timestamp >= c.exitAt);
    }

    /// Books what the token says it moved. The caller of this function guarantees amount <= locked.
    function _send(Call storage c, euint64 amount) internal returns (euint64 sent) {
        FHE.allowTransient(amount, c.token);
        sent = IERC7984(c.token).confidentialTransfer(c.caller, amount);
        _bookLocked(c, FHE.sub(c.locked, sent));
    }

    function _bookLocked(Call storage c, euint64 v) internal {
        c.locked = v;
        FHE.allowThis(v);
        FHE.allow(v, c.caller);
    }

    function _bookAllowance(Call storage c, euint64 v) internal {
        c.allowance = v;
        FHE.allowThis(v);
        FHE.allow(v, c.caller);
    }
}
