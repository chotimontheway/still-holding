// SPDX-License-Identifier: MIT
pragma solidity ^0.8.27;

import {TestFhevm} from "@fhevm/forge/TestFhevm.sol";
import {FhevmHCUMeter} from "@fhevm/forge/IFhevm.sol";
import {ebool, euint64, externalEuint64} from "@fhevm/solidity/lib/FHE.sol";
import {ERC20} from "@openzeppelin/contracts/token/ERC20/ERC20.sol";
import {IERC20} from "@openzeppelin/contracts/interfaces/IERC20.sol";
import {console2} from "forge-std/console2.sol";
import {IMarket} from "../src/interfaces/IMarket.sol";
import {ConfidentialToken} from "../src/ConfidentialToken.sol";
import {ConfidentialTokenFactory} from "../src/ConfidentialTokenFactory.sol";
import {CallVault} from "../src/CallVault.sol";

interface IAcl {
    function allowForDecryption(bytes32[] memory handlesList) external;
    function isAllowed(bytes32 handle, address account) external view returns (bool);
    function isAllowedForDecryption(bytes32 handle) external view returns (bool);
}

contract Coin is ERC20 {
    uint8 internal immutable d;
    constructor(string memory n, uint8 d_) ERC20(n, n) { d = d_; }
    function decimals() public view override returns (uint8) { return d; }
    function mint(address to, uint256 a) external { _mint(to, a); }
}

/// Price is settable. Default 0.0001 USDC a token: num 100 raw USDC for 1e18 wei.
contract MockMarket is IMarket {
    address public good;
    uint256 public num = 1e8;
    uint256 public den = 1e24;
    address public immutable creator;
    uint256 public supply;
    error NotStandardToken();
    constructor(address creator_, uint256 supply_) { creator = creator_; supply = supply_; }
    function setGood(address t) external { good = t; }
    function setPrice(uint256 n, uint256 d) external { (num, den) = (n, d); }
    function requireStandard(address t) external view returns (Info memory) {
        if (t != good) revert NotStandardToken();
        return Info(creator, address(0), address(0), supply);
    }
    function spot(address) external view returns (uint256, uint256) { return (num, den); }
}

abstract contract Base is TestFhevm {
    uint64 internal constant SUPPLY = 1e15; // 1,000,000,000 tokens with 6 decimals
    Coin internal x;
    Coin internal usdc;
    MockMarket internal market;
    ConfidentialTokenFactory internal factory;
    ConfidentialToken internal cx;
    CallVault internal vault;
    address internal nam;
    uint256 internal namKey;
    address internal eve;
    uint256 internal eveKey;

    function setUp() public virtual override {
        super.setUp();
        vm.warp(1_800_000_000);
        (nam, namKey) = makeAddrAndKey("nam");
        (eve, eveKey) = makeAddrAndKey("eve");
        usdc = new Coin("USDC", 6);
        _deploy(SUPPLY);
        _give(nam, 10_000_000e6);
    }

    /// A new token X with this supply in confidential units, and a factory and vault for it.
    function _deploy(uint256 supplyUnits) internal {
        x = new Coin("X", 18);
        market = new MockMarket(nam, supplyUnits * 1e12);
        market.setGood(address(x));
        factory = new ConfidentialTokenFactory(market);
        cx = ConfidentialToken(factory.create(address(x)));
        vault = new CallVault(factory);
    }

    function _give(address to, uint64 units) internal {
        x.mint(to, uint256(units) * 1e12);
        vm.prank(to);
        x.approve(address(cx), type(uint256).max);
        vm.prank(to);
        cx.wrap(to, uint256(units) * 1e12);
    }

    function _lock(uint64 units, uint8 level, uint32 duration, uint32 notice) internal returns (uint256 id) {
        return _lockAs(nam, units, level, duration, notice);
    }

    function _lockAs(address who, uint64 units, uint8 level, uint32 duration, uint32 notice)
        internal
        returns (uint256 id)
    {
        (externalEuint64 h, bytes memory p) = encryptUint64(units, address(cx), who);
        vm.prank(who);
        cx.confidentialTransferAndCall(address(vault), h, p, abi.encode(CallVault.Terms(level, duration, notice)));
        id = vault.callCount();
    }

    function _open(uint256 id) internal returns (bool ok) {
        bytes memory proof;
        (ok, proof) = decryptPublicWithSignatures(vault.getCall(id).meets);
        vm.prank(eve); // anyone
        vault.finalize(id, ok, proof);
    }

    /// By the caller of the call.
    function _withdraw(uint256 id, uint64 units) internal returns (uint64 moved) {
        address who = vault.getCall(id).caller;
        (externalEuint64 h, bytes memory p) = encryptUint64(units, address(vault), who);
        vm.prank(who);
        moved = plaintextOf(vault.withdraw(id, h, p));
    }

    function _bal(ConfidentialToken t, address a) internal returns (uint64) {
        euint64 h = t.confidentialBalanceOf(a);
        return euint64.unwrap(h) == 0 ? 0 : plaintextOf(h);
    }

    function _acl() internal view returns (IAcl) {
        return IAcl(getCoprocessorConfig(address(vault)).ACLAddress);
    }

    function _report(string memory name) internal {
        uint256 gasUsed = vm.lastCallGas().gasTotalUsed; // first: lastHCU is itself a call
        FhevmHCUMeter memory m = lastHCU();
        console2.log(name, m.transaction, m.maxHandle, gasUsed);
        assertLt(m.transaction, 20_000_000);
        assertLt(m.maxHandle, 5_000_000);
    }
}
