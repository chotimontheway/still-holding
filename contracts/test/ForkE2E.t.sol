// SPDX-License-Identifier: MIT
pragma solidity ^0.8.27;

import {TestFhevm} from "@fhevm/forge/TestFhevm.sol";
import {euint64, externalEuint64} from "@fhevm/solidity/lib/FHE.sol";
import {IERC20} from "@openzeppelin/contracts/interfaces/IERC20.sol";
import {console2} from "forge-std/console2.sol";
import {IOpenFourCoreView, IOpenFourVaultView, IPancakeFactoryV2} from "../src/interfaces/IOpenFour.sol";
import {IMarket} from "../src/interfaces/IMarket.sol";
import {OpenFourMarket} from "../src/OpenFourMarket.sol";
import {ConfidentialToken} from "../src/ConfidentialToken.sol";
import {ConfidentialTokenFactory} from "../src/ConfidentialTokenFactory.sol";
import {CallVault} from "../src/CallVault.sol";
import {PriceFeed} from "../src/PriceFeed.sol";
import {PrivateDesk} from "../src/PrivateDesk.sol";

interface ICore {
    function owner() external view returns (address);
    function setSigner(address) external;
    function createToken(bytes memory createArgs, bytes memory signature) external payable returns (address);
    function buyByBudget(address token, uint256 maxPay, uint256 minOut, uint256 options, bytes calldata proof) external payable;
}

interface IMint { function mint(address to, uint256 amount) external; }

struct TokenInitParams {
    string name; string symbol; string tokenUri; uint256 maxSupply; uint256 saleAmount; uint256 raiseAmount;
    address quoteAsset; bytes32 tokenSalt; bytes tokenParams; bytes vaultParams; bytes curveParams; bytes tradeParams;
    bytes migrateParams; bytes customDataParams;
}

struct CreateTokenArgs {
    uint256 requestId; uint256 presetId; uint256 validTimestamp; uint256 createFee; uint256 presaleQuote;
    bool antiSniperEnabled; address partner; TokenInitParams initParams;
}

/// Whole product against real BSC testnet state: real OpenFour Core, real USDCMock and cUSDCMock, real Zama hosts.
/// Nothing is broadcast. The signer of the official Core is replaced on the fork only.
contract ForkE2E is TestFhevm {
    ICore constant CORE = ICore(0xd6DAC7815A3B007822E0829bcDB3f193041285Db);
    address constant PANCAKE = 0x6725F303b657a9451d8BA641348b6761A6CC7a17;
    address constant USDC = 0xF468c93b4F9c5Fc72698d0674B7C5c61ceD124DC;
    address constant CUSDC = 0xbD875FBC6048461f703691793049Da082CeF9e78;

    address nam; address signer; uint256 signerKey; address keeper; address x; uint64 got;
    OpenFourMarket market; ConfidentialTokenFactory factory; CallVault vault; PriceFeed feed; ConfidentialToken cx;
    PrivateDesk desk;

    function _gas(string memory n) internal view { console2.log(n, vm.lastCallGas().gasTotalUsed); }

    function test_wholeFlowOnRealState() public {
        fhevm.createSelectFork(getFhevmChain("testnet", "bnb_smart_chain_testnet"));
        forkUnknownDefaultEuint64(0);
        nam = makeAddr("nam-still-holding");
        (signer, signerKey) = makeAddrAndKey("signer-still-holding");
        keeper = makeAddr("keeper-still-holding");
        vm.deal(nam, 1 ether);

        // token X through the real Core
        vm.prank(CORE.owner());
        CORE.setSigner(signer);
        bytes memory args = abi.encode(CreateTokenArgs(
            uint256(keccak256("sh")), 1778027615722, block.timestamp + 1 hours, 0, 0, false, address(0),
            TokenInitParams("Plum", "PLUM", "", 1e27, 8e26, 12_000e6, USDC, 0, "", "", "", "", "", "")
        ));
        bytes32 digest = keccak256(abi.encodePacked("createOpenFourToken", uint256(97), nam, keccak256(args)));
        digest = keccak256(abi.encodePacked("\x19Ethereum Signed Message:\n32", digest));
        (uint8 v, bytes32 r, bytes32 s) = vm.sign(signerKey, digest);
        vm.prank(nam);
        x = CORE.createToken(args, abi.encodePacked(r, s, v));

        _deploy();
        _stockAndPrices();
        _call();
        _graduate();
    }

    function _deploy() internal {
        market = new OpenFourMarket(IOpenFourCoreView(address(CORE)), IPancakeFactoryV2(PANCAKE), USDC);
        _gas("deploy market");
        factory = new ConfidentialTokenFactory(market);
        _gas("deploy factory");
        vault = new CallVault(factory);
        _gas("deploy vault");
        feed = new PriceFeed(market);
        _gas("deploy feed");
        cx = ConfidentialToken(factory.create(x));
        _gas("factory.create");
        assertEq(factory.infoOf(address(cx)).creator, nam);
        assertEq(factory.infoOf(address(cx)).supplyUnits, 1e15);
        desk = new PrivateDesk(factory, address(cx), CUSDC, feed, 0.0002 ether, payable(keeper));
        _gas("deploy desk");

    }

    function _stockAndPrices() internal {
        // stock: buy X on the curve, fund the desk
        IMint(USDC).mint(address(this), 1_000_000e6);
        IERC20(USDC).approve(address(CORE), type(uint256).max);
        CORE.buyByBudget(x, 500e6, 0, 0, "");
        uint256 have = IERC20(x).balanceOf(address(this));
        console2.log("bought X on the curve", have / 1e18);
        IERC20(x).approve(address(desk), type(uint256).max);
        IERC20(USDC).approve(address(desk), type(uint256).max);
        uint256 stock = 50_000_000e6;
        desk.fund(stock, 1_000e6);
        _gas("fund");

        // price memory
        for (uint256 i; i < 6; ++i) {
            vm.prank(keeper, keeper);
            feed.poke(x);
            if (i == 0 || i == 5) _gas("poke");
            if (i < 5) vm.warp(block.timestamp + 5 minutes);
        }
        console2.log("spot E12, buy E12, sell E12", feed.spotE12(x), desk.buyPriceE12(), desk.sellPriceE12());
        console2.log("max raw USDC an order", desk.maxUsdcPerOrder(desk.buyPriceE12()), desk.buyOrdersLeft());

    }

    function _call() internal {
        // Nam: USDC, wrap, buy, lock, open
        vm.startPrank(nam);
        IMint(USDC).mint(nam, 1_000e6);
        IERC20(USDC).approve(CUSDC, 1_000e6);
        ConfidentialToken(CUSDC).wrap(nam, 1_000e6);
        _gas("wrap USDC");
        ConfidentialToken(CUSDC).setOperator(address(desk), uint48(block.timestamp + 1 hours));
        vm.stopPrank();
        (externalEuint64 h, bytes memory p) = encryptUint64(10e6, address(desk), nam);
        vm.prank(nam);
        got = plaintextOf(desk.buy{value: 0.0002 ether}(h, p, type(uint64).max));
        console2.log("X units for 10 USDC", got);
        assertGt(got, 0);
        (h, p) = encryptUint64(10e6, address(desk), nam);
        vm.prank(nam);
        desk.buy{value: 0.0002 ether}(h, p, type(uint64).max);
        _gas("desk buy");
        (h, p) = encryptUint64(got, address(cx), nam);
        vm.prank(nam);
        cx.confidentialTransferAndCall(address(vault), h, p, abi.encode(CallVault.Terms(1, 7 days, 6 hours)));
        _gas("lock");
        (bool ok, bytes memory proof) = decryptPublicWithSignatures(vault.getCall(1).meets);
        vault.finalize(1, ok, proof);
        _gas("finalize");
        assertTrue(ok);
        (h, p) = encryptUint64(1e6, address(vault), nam);
        vm.prank(nam);
        vault.withdraw(1, h, p);
        _gas("withdraw");
        vm.prank(nam);
        vault.announceExit(1);
        _gas("announceExit");
        vm.warp(block.timestamp + 6 hours);
        vm.prank(nam);
        vault.withdrawAll(1);
        _gas("withdrawAll");

    }

    function _graduate() internal {
        // after graduation the same price reader uses the PancakeSwap pair
        (uint256 n0, uint256 d0) = market.spot(x);
        CORE.buyByBudget(x, 30_000e6, 0, 0, "");
        IMarket.Info memory info = market.requireStandard(x);
        assertEq(IOpenFourVaultView(info.vault).phase(), 3);
        (uint256 n1, uint256 d1) = market.spot(x);
        console2.log("spot E12 before and after graduation", n0 * 1e24 / d0, n1 * 1e24 / d1);
    }
}
