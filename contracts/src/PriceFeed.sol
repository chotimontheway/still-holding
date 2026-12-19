// SPDX-License-Identifier: MIT
pragma solidity ^0.8.27;

import {IMarket} from "./interfaces/IMarket.sol";

/// 30 minute price memory for OpenFour tokens. Anyone can poke. No owner.
/// Price unit everywhere: raw quote units for 1 confidential token unit (1e12 token wei), times 1e12 ("E12").
/// Each 5 minute slot keeps the LOWEST and the HIGHEST spot seen. A buyer is charged from the highs and a seller is
/// paid from the lows, so one honest poke in a slot is enough: extra pokes only make the desk worse for a trader, or
/// pause it. Every slot of the last 15 minutes also counts by itself. Without that, a trader could push the spot back
/// to an old price that the median still remembers, and trade there.
/// What no poke has seen yet is not known here, so a keeper should also poke when the spot moves.
contract PriceFeed {
    uint256 public constant SLOT = 5 minutes;
    uint256 public constant SLOTS = 6; // 30 minutes
    uint256 public constant MIN_SLOTS = 4;
    uint256 public constant MAX_AGE = 15 minutes; // of the newest poke, and of a slot that counts by itself
    uint256 public constant MAX_GAP_BPS = 500; // 5%

    struct Slot {
        uint64 low;
        uint64 high;
        uint32 index;
        uint48 at; // last poke
    }

    IMarket public immutable market;
    mapping(address token => Slot[6]) internal _slots;

    event Poked(address indexed token, uint64 priceE12);

    error DirectCallsOnly();
    error PriceOutOfRange();
    error PriceStale();
    error NotEnoughSamples();
    error PriceMovingTooFast();

    constructor(IMarket market_) {
        market = market_;
    }

    function poke(address token) external {
        // Its own transaction only, so a contract cannot move the price, poke, and move it back in one go.
        if (msg.sender != tx.origin || msg.sender.code.length != 0) revert DirectCallsOnly();
        uint64 p = spotE12(token);
        uint32 index = uint32(block.timestamp / SLOT);
        Slot memory s = _slots[token][index % SLOTS];
        if (s.index != index) (s.low, s.high, s.index) = (p, p, index);
        else if (p < s.low) s.low = p;
        else if (p > s.high) s.high = p;
        s.at = uint48(block.timestamp);
        _slots[token][index % SLOTS] = s;
        emit Poked(token, p);
    }

    function spotE12(address token) public view returns (uint64) {
        (uint256 num, uint256 den) = market.spot(token);
        uint256 p = num * 1e24 / den;
        if (p < 1_000 || p > 1e18) revert PriceOutOfRange(); // below: too few digits. above: no room in 64 bits
        return uint64(p);
    }

    /// Worse for a buyer of: spot, the highest young slot high, and the median of the slot highs.
    /// No spread. Reverts when the desk must pause.
    function buySideE12(address token) external view returns (uint64) {
        return _side(token, true);
    }

    /// Worse for a seller of: spot, the lowest young slot low, and the median of the slot lows.
    function sellSideE12(address token) external view returns (uint64) {
        return _side(token, false);
    }

    function slots(address token) external view returns (Slot[6] memory) {
        return _slots[token];
    }

    function _side(address token, bool isBuy) internal view returns (uint64) {
        uint256 nowIndex = block.timestamp / SLOT;
        uint64[6] memory v; // sorted, first n filled
        uint256 n;
        uint256 last;
        uint64 recent = isBuy ? 0 : type(uint64).max; // the worst one for the trader among the young slots
        for (uint256 i; i < SLOTS; ++i) {
            Slot memory s = _slots[token][i];
            if (s.at == 0 || nowIndex - s.index >= SLOTS) continue;
            uint64 x = isBuy ? s.high : s.low;
            if (s.at > last) last = s.at;
            if (block.timestamp - s.at <= MAX_AGE && isBuy == (x > recent)) recent = x;
            uint256 j = n++;
            for (; j > 0 && v[j - 1] > x; --j) v[j] = v[j - 1];
            v[j] = x;
        }
        if (last == 0 || block.timestamp - last > MAX_AGE) revert PriceStale();
        if (n < MIN_SLOTS) revert NotEnoughSamples();
        uint64 base = isBuy ? v[n / 2] : v[(n - 1) / 2]; // even count: take the one worse for the trader
        if (isBuy == (recent > base)) base = recent;
        uint64 spot = spotE12(token);
        uint256 gap = spot > base ? spot - base : base - spot;
        if (gap * 10_000 > uint256(base) * MAX_GAP_BPS) revert PriceMovingTooFast();
        return isBuy == (spot > base) ? spot : base;
    }
}
