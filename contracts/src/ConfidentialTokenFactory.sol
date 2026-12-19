// SPDX-License-Identifier: MIT
pragma solidity ^0.8.27;

import {IERC20} from "@openzeppelin/contracts/interfaces/IERC20.sol";
import {IERC20Metadata} from "@openzeppelin/contracts/interfaces/IERC20Metadata.sol";
import {ConfidentialToken} from "./ConfidentialToken.sol";
import {IMarket} from "./interfaces/IMarket.sol";

/// One ConfidentialToken per standard OpenFour token. Anyone can create it, nobody can change it.
contract ConfidentialTokenFactory {
    struct TokenInfo {
        address underlying;
        address creator; // who made the token on OpenFour, for the "Token creator" label
        uint64 supplyUnits; // whole supply in confidential units
    }

    IMarket public immutable market;
    mapping(address underlying => address confidential) public confidentialOf;
    mapping(address confidential => TokenInfo) internal _info;

    event ConfidentialTokenCreated(
        address indexed underlying, address indexed confidential, address indexed creator, uint64 supplyUnits
    );

    error AlreadyCreated(address confidential);
    error UnknownToken(address confidential);
    error SupplyOutOfRange(uint256 supplyUnits);

    constructor(IMarket market_) {
        market = market_;
    }

    function create(address underlying) external returns (address confidential) {
        if (confidentialOf[underlying] != address(0)) revert AlreadyCreated(confidentialOf[underlying]);
        IMarket.Info memory m = market.requireStandard(underlying); // the only token check; CallVault relies on it
        IERC20Metadata t = IERC20Metadata(underlying);
        ConfidentialToken c = new ConfidentialToken{salt: bytes32(uint256(uint160(underlying)))}(
            IERC20(underlying), string.concat("Confidential ", t.name()), string.concat("c", t.symbol())
        );
        uint256 units = m.maxSupply / c.rate();
        // Low bound: 0.01% is at least 1 unit. High bound: room for min * 5 / 4 and for every balance.
        if (units < 10_000 || units > type(uint64).max / 2) revert SupplyOutOfRange(units);
        confidential = address(c);
        confidentialOf[underlying] = confidential;
        _info[confidential] = TokenInfo(underlying, m.creator, uint64(units));
        emit ConfidentialTokenCreated(underlying, confidential, m.creator, uint64(units));
    }

    function infoOf(address confidential) external view returns (TokenInfo memory i) {
        i = _info[confidential];
        if (i.underlying == address(0)) revert UnknownToken(confidential);
    }
}
