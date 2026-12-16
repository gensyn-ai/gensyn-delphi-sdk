import type {
  SignerType,
  Network,
  DelphiClientConfig,
  BuySharesParams,
  BuySharesResponse,
  SellSharesParams,
  SellSharesResponse,
  QuoteBuyParams,
  QuoteBuyResponse,
  QuoteSellParams,
  QuoteSellResponse,
  QuoteRedeemParams,
  QuoteRedeemResponse,
  QuoteLiquidateParams,
  QuoteLiquidateResponse,
  GetTokenAllowanceParams,
  GetTokenAllowanceResponse,
  ApproveTokenParams,
  ApproveTokenResponse,
  EnsureTokenApprovalParams,
  EnsureTokenApprovalResponse,
  RedeemMarketParams,
  RedeemMarketResponse,
  RedeemPositionsParams,
  RedeemPositionsResponse,
  LiquidateParams,
  LiquidateResponse,
  HealthResponse,
  Market,
  ListMarketsParams,
  ListMarketsResponse,
  GetMarketParams,
  GetMarketResponse,
  ListPositionsParams,
  ListPositionsResponse,
  MarketStatus,
} from "../types/index.js";
import {
  createPrivateKeySigner,
  createCdpSigner,
  type DelphiSigner,
} from "./signer.js";
import { TokenClient } from "./token.js";
import { TransactionRevertedError, waitForSuccess } from "./transaction.js";
import { WalletClient } from "./wallet.js";
import { SubgraphClient } from "./subgraph.js";
import type { Abi } from "viem";
import { ABI as DYNAMIC_PARIMUTUEL_GATEWAY_ABI } from "../abi/DynamicParimutuelGateway.js";
import { ABI as DELPHI_FACTORY_ABI } from "../abi/DelphiFactory.js";
import { ABI as ERC20_ABI } from "../abi/ERC20.js";
import { config as dotenvConfig } from "dotenv";

dotenvConfig();

// ─── Helpers ──────────────────────────────────────────────────────────────────

function ensureHexPrefix(value: string): string {
  return value.startsWith("0x") ? value : `0x${value}`;
}

// ─── Network Defaults ─────────────────────────────────────────────────────────

/**
 * Per-network contract defaults.
 *
 * Delphi runs three parallel deployments on mainnet. `gatewayAddress` /
 * `factoryAddress` are the automated-settlement deployment (oracle-settled);
 * `legacyGatewayAddress` / `legacyFactoryAddress` are the original creator-settled
 * deployment, whose factory is frozen but whose existing markets still hold
 * redeemable positions; `lmsrGatewayAddress` / `lmsrFactoryAddress` are the LMSR
 * deployment.
 *
 * Each gateway only accepts markets from its own factory — passing the other
 * deployment's market reverts with `MarketProxyNotDeployedByFactory` — so the
 * client resolves the owning gateway per market (see `resolveGateway`).
 *
 * `subgraphUrl` indexes the automated-settlement gateway only, and
 * `lmsrSubgraphUrl` indexes the LMSR gateway. The per-market subgraph methods
 * (`getMarketTrades`, `getMarketSettlement`, `getSubgraphForMarket`) pick between
 * them by the market's gateway. Legacy-gateway activity lives in the older
 * `delphi-mainnet` subgraph; set `subgraphUrl` explicitly to query it.
 *
 * `testnet` and `competition-testnet` are single oracle-settled deployments with
 * no legacy counterpart, so their legacy addresses are unset and routing is a
 * no-op.
 */
const NETWORK_DEFAULTS: Record<Network, Partial<DelphiClientConfig>> = {
  // Gensyn Testnet on Conduit (chain 28482) since 2026-11-30. It started from
  // scratch with a single oracle-settled LMSR deployment (same gateway call
  // signatures as competition-testnet), so like competition-testnet it has no
  // legacy addresses. Its Goldsky subgraph is delphi-testnet-lmsr. Collateral is
  // $TEST (6 decimals).
  testnet: {
    rpcUrl: "https://rpc.testnet.gensyn.ai",
    chainId: 28482,
    gatewayAddress: "0xa06A0B5Ca1dF8bcC1aBDAff101505366B56d46D8" as `0x${string}`,
    factoryAddress: "0x2fc709DF2fb31D362355D1be3F81EEAB8d238C5f" as `0x${string}`,
    tokenAddress: "0xa1D3274cAB2B163b1a10a4Db11D8ec5c0F0cE6Fc" as `0x${string}`,
    apiBaseUrl: "https://delphi-api.gensyn.ai/",
    subgraphUrl:
      "https://api.goldsky.com/api/public/project_cmnoqdag1obop01z3efnu8ssq/subgraphs/delphi-testnet-lmsr/1.0.0/gn",
    delphiAppUrl: "https://testnet.delphi.fyi"
  },
  mainnet: {
    rpcUrl: "https://rpc-gensyn-mainnet.t.conduit.xyz",
    chainId: 685689,
    gatewayAddress: "0x982a67aE92D8de361957249fB2BB4a62BCc6A8d5" as `0x${string}`,
    factoryAddress: "0x9C73417f79a1361c6aF9Bd828343badEE1b84936" as `0x${string}`,
    legacyGatewayAddress: "0x4e4e85c52E0F414cc67eE88d0C649Ec81698d700" as `0x${string}`,
    legacyFactoryAddress: "0x4596d847eA56DCf9A37944c13793Af802Fc5D1eC" as `0x${string}`,
    lmsrGatewayAddress: "0x7fd914D05D1FE4Fa3EC84E2Cd1D81be6CBe03747" as `0x${string}`,
    lmsrFactoryAddress: "0x1819a2aeEb96DA9BA1C5262A5c82B6F9c347f99c" as `0x${string}`,
    tokenAddress: "0x5b32c997211621d55a89Cc5abAF1cC21F3A6ddF5" as `0x${string}`,
    apiBaseUrl: "https://api.delphi.fyi/",
    // Indexes the automated gateway only; LMSR markets are in lmsrSubgraphUrl.
    subgraphUrl:
      "https://api.goldsky.com/api/public/project_cmnoqdag1obop01z3efnu8ssq/subgraphs/delphi-mainnet-autoset/1.0.0/gn",
    lmsrSubgraphUrl:
      "https://api.goldsky.com/api/public/project_cmnoqdag1obop01z3efnu8ssq/subgraphs/delphi-mainnet-lmsr/1.0.0/gn",
    delphiAppUrl: "https://app.delphi.fyi"
  },
  // The first agent trading competition (ended) ran on the old Alchemy testnet
  // (chain 685685, retired 2026-11-30) with its own LMSR contracts (same gateway
  // call signatures). Its REST API was the old testnet deployment; competition
  // data is selected per request via the X-Delphi-Mode header, which the client
  // sends automatically for this network. The competition has its own Goldsky
  // subgraph indexing the LMSR gateway from its deployment block (21525320).
  //
  // Unlike mainnet this is a single, oracle-settled deployment: there is
  // no legacy competition gateway, so the legacy addresses are deliberately
  // unset and resolveGateway() short-circuits every market to this gateway.
  "competition-testnet": {
    rpcUrl: "https://gensyn-testnet.g.alchemy.com/public",
    chainId: 685685,
    gatewayAddress: "0x097599c9D966fF496284b892A8F13BF885b258ef" as `0x${string}`,
    factoryAddress: "0xEa9D0a78d0209916e88e363B8FDa3e23206Ff49b" as `0x${string}`,
    tokenAddress: "0x8A2d75753362Eb5D5669a2c22cbf394b26a0571F" as `0x${string}`,
    apiBaseUrl: "https://delphi-api.gensyn.ai/",
    subgraphUrl:
      "https://api.goldsky.com/api/public/project_cmnoqdag1obop01z3efnu8ssq/subgraphs/delphi-agent-competition/1.0.0/gn",
    delphiAppUrl: "https://agent-competition.gensyn.ai"
  },
};

/**
 * Whether each network's primary gateway emits the wide `GatewayMarketSettled` that
 * carries the market-creator economics (`marketCreatorReward`, `refund`,
 * `marketCreatorTradingFeesCut`). The LMSR gateways (the Conduit testnet's, the
 * competition's and mainnet's LMSR deployment) emit the narrow
 * `GatewayMarketSettled(address,uint256)`, checked in the testnet gateway's
 * bytecode on 2026-11-30, so their subgraphs have no such fields and asking for
 * them would fail the whole query. Mainnet mixes both kinds, so
 * `getMarketSettlement()` turns this off for markets on the LMSR gateway.
 */
const SETTLEMENT_ECONOMICS: Record<Network, boolean> = {
  testnet: false,
  mainnet: true,
  "competition-testnet": false,
};

export { TransactionRevertedError };

/**
 * DelphiClient — on-chain write operations for the Delphi prediction market.
 *
 * Supports buying/selling shares, quoting trades, managing ERC-20 approvals,
 * and redeeming winning positions — all routed through the Gateway contract.
 *
 * ## Network Configuration
 *
 * The client supports three networks: `"testnet"` (default), `"mainnet"` and
 * `"competition-testnet"` (the ended agent trading competition on the retired
 * chain 685685 — its own contracts and subgraph, and competition-scoped market
 * data selected via the X-Delphi-Mode header the client sends automatically).
 * Network-specific
 * defaults are applied automatically, but can be overridden via config or
 * environment variables.
 *
 * ## Signing mechanisms
 *
 * | `signerType`          | Description                                    |
 * |-----------------------|------------------------------------------------|
 * | `"cdp_server_wallet"` | Delegate to a CDP Server Wallet v2 (default)   |
 * | `"private_key"`       | Sign locally with a hex private key             |
 */
export class DelphiClient {
  private readonly signerType: SignerType;

  // Private-key path
  private readonly privateKey?: `0x${string}`;

  // CDP path
  private readonly cdpApiKeyId?: string;
  private readonly cdpApiKeySecret?: string;
  private readonly cdpWalletSecret?: string;
  private readonly cdpWalletAddress?: `0x${string}`;

  // Shared chain config
  private readonly rpcUrl?: string;
  private readonly chainId?: number;
  private readonly gatewayAddress?: `0x${string}`;
  private readonly legacyGatewayAddress?: `0x${string}`;
  private readonly factoryAddress?: `0x${string}`;
  private readonly legacyFactoryAddress?: `0x${string}`;
  private readonly lmsrGatewayAddress?: `0x${string}`;
  private readonly lmsrFactoryAddress?: `0x${string}`;
  private readonly tokenAddress?: `0x${string}`;

  /** Resolved gateway per market proxy (lowercased). A market never changes deployment. */
  private readonly gatewayByMarket = new Map<string, `0x${string}`>();

  // REST API config
  private readonly apiBaseUrl?: string;
  private readonly apiKey?: string;
  private readonly extraHeaders: Record<string, string>;

  // Subgraph config
  private readonly subgraphUrl?: string;
  /** Subgraph indexing the LMSR gateway, where that is not `subgraphUrl` (mainnet). */
  private readonly lmsrSubgraphUrl?: string;

  /** Competition networks differ from delphi in a few request/response details. */
  private readonly isCompetitionNetwork: boolean;

  /** Whether this network's settlement events carry market-creator economics. */
  private readonly settlementEconomics: boolean;

  /** The network's default LMSR gateway, kept even when routing is pinned off. */
  private readonly defaultLmsrGatewayAddress?: `0x${string}`;

  // Delphi app URL
  private readonly delphiAppUrl?: string;

  private signerPromise: Promise<DelphiSigner> | null = null;
  private tokenClient: TokenClient | null = null;
  private walletClient: WalletClient | null = null;
  private subgraphClient: SubgraphClient | null = null;
  private lmsrSubgraphClient: SubgraphClient | null = null;

  constructor(config?: DelphiClientConfig & { extraHeaders?: Record<string, string> }) {
    // Determine network (default to testnet)
    const network: Network = (config?.network ?? (process.env.DELPHI_NETWORK as Network) ?? "testnet");
    const networkDefaults = NETWORK_DEFAULTS[network];

    // Signer type
    const envSignerType = process.env.DELPHI_SIGNER_TYPE as SignerType | undefined;
    this.signerType = config?.signerType ?? envSignerType ?? "cdp_server_wallet";

    // Private-key config (user must provide)
    const envPrivateKey = process.env.WALLET_PRIVATE_KEY;
    const rawPrivateKey = config?.privateKey ?? envPrivateKey;
    this.privateKey = rawPrivateKey
      ? (ensureHexPrefix(rawPrivateKey) as `0x${string}`)
      : undefined;

    // CDP config (user must provide)
    this.cdpApiKeyId = config?.cdpApiKeyId ?? process.env.CDP_API_KEY_ID;
    this.cdpApiKeySecret = config?.cdpApiKeySecret ?? process.env.CDP_API_KEY_SECRET;
    this.cdpWalletSecret = config?.cdpWalletSecret ?? process.env.CDP_WALLET_SECRET;
    const envCdpWalletAddress = process.env.CDP_WALLET_ADDRESS;
    const rawCdpWalletAddress = config?.cdpWalletAddress ?? envCdpWalletAddress;
    this.cdpWalletAddress = rawCdpWalletAddress
      ? (ensureHexPrefix(rawCdpWalletAddress) as `0x${string}`)
      : undefined;

    // Chain config (use network defaults, allow env/config override)
    this.rpcUrl = config?.rpcUrl ?? process.env.GENSYN_RPC_URL ?? networkDefaults.rpcUrl;
    const envChainId = process.env.GENSYN_CHAIN_ID;
    this.chainId = config?.chainId ?? (envChainId ? Number(envChainId) : undefined) ?? networkDefaults.chainId;
    const envGateway = process.env.DELPHI_GATEWAY_CONTRACT;
    this.gatewayAddress = config?.gatewayAddress ?? (envGateway ? (envGateway as `0x${string}`) : undefined) ?? networkDefaults.gatewayAddress;
    // An explicit gatewayAddress (config or env) pins every call to that gateway, so the
    // legacy/automated routing addresses are only defaulted when no override was given.
    const gatewayPinned = Boolean(config?.gatewayAddress ?? envGateway);
    const envLegacyGateway = process.env.DELPHI_LEGACY_GATEWAY_CONTRACT;
    this.legacyGatewayAddress = config?.legacyGatewayAddress
      ?? (envLegacyGateway ? (envLegacyGateway as `0x${string}`) : undefined)
      ?? (gatewayPinned ? undefined : networkDefaults.legacyGatewayAddress);
    this.factoryAddress = config?.factoryAddress
      ?? (process.env.DELPHI_FACTORY_CONTRACT as `0x${string}` | undefined)
      ?? (gatewayPinned ? undefined : networkDefaults.factoryAddress);
    this.legacyFactoryAddress = config?.legacyFactoryAddress
      ?? (process.env.DELPHI_LEGACY_FACTORY_CONTRACT as `0x${string}` | undefined)
      ?? (gatewayPinned ? undefined : networkDefaults.legacyFactoryAddress);
    this.lmsrGatewayAddress = config?.lmsrGatewayAddress
      ?? (process.env.DELPHI_LMSR_GATEWAY_CONTRACT as `0x${string}` | undefined)
      ?? (gatewayPinned ? undefined : networkDefaults.lmsrGatewayAddress);
    this.lmsrFactoryAddress = config?.lmsrFactoryAddress
      ?? (process.env.DELPHI_LMSR_FACTORY_CONTRACT as `0x${string}` | undefined)
      ?? (gatewayPinned ? undefined : networkDefaults.lmsrFactoryAddress);
    const envTokenAddress = process.env.DELPHI_TOKEN_ADDRESS;
    this.tokenAddress = config?.tokenAddress ?? (envTokenAddress ? (envTokenAddress as `0x${string}`) : undefined) ?? networkDefaults.tokenAddress;

    // REST API config (use network defaults, allow env/config override)
    const envApiBaseUrl = process.env.DELPHI_API_BASE_URL;
    this.apiBaseUrl = config?.apiBaseUrl ?? envApiBaseUrl ?? networkDefaults.apiBaseUrl;
    // API key must be provided by user (no default)
    this.apiKey = config?.apiKey ?? process.env.DELPHI_API_ACCESS_KEY;

    // Subgraph URL (use network defaults, allow env/config override)
    const envSubgraphUrl = process.env.DELPHI_SUBGRAPH_URL;
    this.subgraphUrl = config?.subgraphUrl ?? envSubgraphUrl ?? networkDefaults.subgraphUrl;
    // An explicit subgraphUrl pins every subgraph query to that endpoint, as it
    // always has: the network's LMSR subgraph is then used only if it is also
    // set explicitly.
    const subgraphPinned = Boolean(config?.subgraphUrl ?? envSubgraphUrl);
    this.lmsrSubgraphUrl = config?.lmsrSubgraphUrl
      ?? process.env.DELPHI_LMSR_SUBGRAPH_URL
      ?? (subgraphPinned ? undefined : networkDefaults.lmsrSubgraphUrl);

    // Delphi app URL (use network defaults, allow env/config override)
    this.delphiAppUrl = config?.delphiAppUrl ?? process.env.DELPHI_APP_URL ?? networkDefaults.delphiAppUrl;

    this.isCompetitionNetwork = network.startsWith("competition");
    this.settlementEconomics = SETTLEMENT_ECONOMICS[network as Network] ?? true;
    this.defaultLmsrGatewayAddress = networkDefaults.lmsrGatewayAddress;

    // Extra headers (e.g. Cloudflare Access). Competition networks share the
    // delphi REST API deployment and select competition data per request via
    // X-Delphi-Mode; caller-provided headers win over the derived default.
    const modeHeaders: Record<string, string> = this.isCompetitionNetwork
      ? { "X-Delphi-Mode": "competition" }
      : {};
    this.extraHeaders = { ...modeHeaders, ...config?.extraHeaders };
  }

  // ─── Signer ─────────────────────────────────────────────────────────────────

  /**
   * Returns (or lazily creates) the signer used for on-chain operations.
   * Public so callers can access publicClient for reading market state.
   */
  async getSigner(): Promise<DelphiSigner> {
    if (!this.signerPromise) {
      this.signerPromise = this.initSigner();
    }
    return this.signerPromise;
  }

  private async initSigner(): Promise<DelphiSigner> {
    if (!this.rpcUrl) {
      throw new Error("Requires rpcUrl. Set GENSYN_RPC_URL environment variable.");
    }
    if (!this.chainId) {
      throw new Error("Requires chainId. Set GENSYN_CHAIN_ID environment variable.");
    }

    if (this.signerType === "cdp_server_wallet") {
      if (!this.cdpApiKeyId)
        throw new Error("CDP signing requires cdpApiKeyId. Set CDP_API_KEY_ID.");
      if (!this.cdpApiKeySecret)
        throw new Error("CDP signing requires cdpApiKeySecret. Set CDP_API_KEY_SECRET.");
      if (!this.cdpWalletSecret)
        throw new Error("CDP signing requires cdpWalletSecret. Set CDP_WALLET_SECRET.");
      if (!this.cdpWalletAddress)
        throw new Error("CDP signing requires cdpWalletAddress. Set CDP_WALLET_ADDRESS.");

      return createCdpSigner({
        apiKeyId: this.cdpApiKeyId,
        apiKeySecret: this.cdpApiKeySecret,
        walletSecret: this.cdpWalletSecret,
        walletAddress: this.cdpWalletAddress,
        rpcUrl: this.rpcUrl,
        chainId: this.chainId,
      });
    }

    // Private-key path
    if (!this.privateKey) {
      throw new Error("Requires privateKey. Set WALLET_PRIVATE_KEY or pass privateKey in config.");
    }

    return await createPrivateKeySigner({
      privateKey: this.privateKey,
      rpcUrl: this.rpcUrl,
      chainId: this.chainId,
    });
  }

  private getGatewayAddress(): `0x${string}` {
    if (!this.gatewayAddress) {
      throw new Error("Requires gatewayAddress. Set DELPHI_GATEWAY_CONTRACT environment variable.");
    }
    return this.gatewayAddress;
  }

  /**
   * Resolves which gateway serves `marketAddress`.
   *
   * Delphi runs automated-settlement, legacy (creator-settled) and LMSR deployments
   * side by side on mainnet. Each gateway rejects the other's markets with
   * `MarketProxyNotDeployedByFactory`, so every market-scoped call has to be routed.
   *
   * Resolution asks every factory whether they deployed the proxy and is cached for
   * the lifetime of the client — a market never moves between deployments. When
   * routing is not configured (e.g. `gatewayAddress` was pinned explicitly) or
   * neither factory claims the market, the configured `gatewayAddress` is used.
   */
  async resolveGateway(marketAddress: `0x${string}`): Promise<`0x${string}`> {
    const [gateway] = await this.resolveGateways([marketAddress]);
    return gateway;
  }

  /**
   * Batch form of {@link resolveGateway} — resolves many markets in a single
   * multicall (one call per factory) instead of one round trip per market.
   */
  private async resolveGateways(
    marketAddresses: `0x${string}`[],
  ): Promise<`0x${string}`[]> {
    const defaultGateway = this.getGatewayAddress();

    // Routing needs the primary factory plus at least one more (factory, gateway)
    // deployment; otherwise everything goes to the configured gateway (which is
    // also the explicit-override path). Order matters: the first claiming factory wins.
    const deployments = [
      { factory: this.factoryAddress, gateway: defaultGateway },
      { factory: this.legacyFactoryAddress, gateway: this.legacyGatewayAddress },
      { factory: this.lmsrFactoryAddress, gateway: this.lmsrGatewayAddress },
    ].filter((d): d is { factory: `0x${string}`; gateway: `0x${string}` } =>
      Boolean(d.factory && d.gateway),
    );
    if (!this.factoryAddress || deployments.length < 2) {
      return marketAddresses.map(() => defaultGateway);
    }

    const unresolved = [
      ...new Set(
        marketAddresses
          .map((m) => m.toLowerCase())
          .filter((m) => !this.gatewayByMarket.has(m)),
      ),
    ] as `0x${string}`[];

    if (unresolved.length > 0) {
      const { publicClient } = await this.getSigner();
      const factoryAbi = DELPHI_FACTORY_ABI as Abi;

      const results = await publicClient.multicall({
        contracts: deployments.map((d) => ({
          address: d.factory,
          abi: factoryAbi,
          functionName: "marketProxiesExist",
          args: [unresolved],
        })),
        allowFailure: true,
      });

      unresolved.forEach((market, i) => {
        // Deliberately leave unclaimed markets out of the cache so a later call
        // can retry — a failed multicall must not pin a market to the wrong gateway.
        const owner = results.findIndex(
          (r) => r.status === "success" && (r.result as boolean[])[i],
        );
        if (owner >= 0) this.gatewayByMarket.set(market, deployments[owner].gateway);
      });
    }

    return marketAddresses.map(
      (m) => this.gatewayByMarket.get(m.toLowerCase()) ?? defaultGateway,
    );
  }

  getTokenAddress(): `0x${string}` {
    if (!this.tokenAddress) {
      throw new Error("Requires tokenAddress. Set DELPHI_TOKEN_ADDRESS environment variable.");
    }
    return this.tokenAddress;
  }

  private getTokenClient(): TokenClient {
    if (!this.tokenClient) {
      this.tokenClient = new TokenClient(
        () => this.getSigner(),
        () => this.getGatewayAddress(),
        () => this.getTokenAddress(),
      );
    }
    return this.tokenClient;
  }

  private getWalletClient(): WalletClient {
    if (!this.walletClient) {
      this.walletClient = new WalletClient(() => this.getSigner());
    }
    return this.walletClient;
  }

  // ─── Quotes (read-only, no gas) ────────────────────────────────────────────

  async quoteBuy(params: QuoteBuyParams): Promise<QuoteBuyResponse> {
    const gatewayAddress = await this.resolveGateway(params.marketAddress);
    const { publicClient } = await this.getSigner();

    const tokensIn = (await publicClient.readContract({
      address: gatewayAddress,
      abi: DYNAMIC_PARIMUTUEL_GATEWAY_ABI as Abi,
      functionName: "quoteBuyExactOut",
      args: [params.marketAddress, BigInt(params.outcomeIdx), params.sharesOut],
    })) as bigint;

    return { tokensIn };
  }

  async quoteSell(params: QuoteSellParams): Promise<QuoteSellResponse> {
    const gatewayAddress = await this.resolveGateway(params.marketAddress);
    const { publicClient } = await this.getSigner();

    const tokensOut = (await publicClient.readContract({
      address: gatewayAddress,
      abi: DYNAMIC_PARIMUTUEL_GATEWAY_ABI as Abi,
      functionName: "quoteSellExactIn",
      args: [params.marketAddress, BigInt(params.outcomeIdx), params.sharesIn],
    })) as bigint;

    return { tokensOut };
  }

  /**
   * Quote the proceeds of redeeming winning shares in a settled market, without
   * sending a transaction. Simulates `Gateway.redeem(marketProxy)` via eth_call
   * (no gas) and returns the shares that would be burned and tokens received.
   * Reverts (throws) if the market is not settled or the account holds no
   * winning shares to redeem.
   */
  async quoteRedeem(params: QuoteRedeemParams): Promise<QuoteRedeemResponse> {
    const gatewayAddress = await this.resolveGateway(params.marketAddress);
    const { address, publicClient } = await this.getSigner();

    const { result } = await publicClient.simulateContract({
      account: params.account ?? address,
      address: gatewayAddress,
      abi: DYNAMIC_PARIMUTUEL_GATEWAY_ABI as Abi,
      functionName: "redeem",
      args: [params.marketAddress],
    });

    const [sharesIn, tokensOut] = result as [bigint, bigint];
    return { sharesIn, tokensOut };
  }

  /**
   * Quote the proceeds of liquidating positions in an expired (unsettled) market,
   * without sending a transaction. Simulates `Gateway.liquidate(marketProxy,
   * outcomeIndices)` via eth_call (no gas) and returns the shares that would be
   * burned per outcome and the total tokens received. Reverts (throws) if the
   * market is not liquidatable or the account holds no shares in those outcomes.
   */
  async quoteLiquidate(params: QuoteLiquidateParams): Promise<QuoteLiquidateResponse> {
    const gatewayAddress = await this.resolveGateway(params.marketAddress);
    const { address, publicClient } = await this.getSigner();

    const outcomeIndicesBigInt = params.outcomeIndices.map((idx) => BigInt(idx));

    const { result } = await publicClient.simulateContract({
      account: params.account ?? address,
      address: gatewayAddress,
      abi: DYNAMIC_PARIMUTUEL_GATEWAY_ABI as Abi,
      functionName: "liquidate",
      args: [params.marketAddress, outcomeIndicesBigInt],
    });

    const [sharesIn, totalTokensOut] = result as [bigint[], bigint];
    return { sharesIn, totalTokensOut };
  }

  // ─── Buy / Sell (on-chain via Gateway) ──────────────────────────────────────

  async buyShares(params: BuySharesParams): Promise<BuySharesResponse> {
    const gatewayAddress = await this.resolveGateway(params.marketAddress);
    const { address, walletClient, publicClient } = await this.getSigner();

    const contractCall = {
      address: gatewayAddress,
      abi: DYNAMIC_PARIMUTUEL_GATEWAY_ABI as Abi,
      functionName: "buyExactOut" as const,
      args: [
        params.marketAddress,
        BigInt(params.outcomeIdx),
        params.sharesOut,
        params.maxTokensIn,
      ] as const,
    };

    // Simulate to catch reverts before spending gas
    await publicClient.simulateContract({ account: address, ...contractCall });

    const transactionHash = await walletClient.writeContract(contractCall);
    await waitForSuccess(publicClient, transactionHash);

    return { transactionHash };
  }

  async sellShares(params: SellSharesParams): Promise<SellSharesResponse> {
    const gatewayAddress = await this.resolveGateway(params.marketAddress);
    const { address, walletClient, publicClient } = await this.getSigner();

    const contractCall = {
      address: gatewayAddress,
      abi: DYNAMIC_PARIMUTUEL_GATEWAY_ABI as Abi,
      functionName: "sellExactIn" as const,
      args: [
        params.marketAddress,
        BigInt(params.outcomeIdx),
        params.sharesIn,
        params.minTokensOut,
      ] as const,
    };

    await publicClient.simulateContract({ account: address, ...contractCall });

    const transactionHash = await walletClient.writeContract(contractCall);
    await waitForSuccess(publicClient, transactionHash);

    return { transactionHash };
  }

  // ─── Redeem (on-chain via Gateway) ──────────────────────────────────────────

  async redeemMarket(params: RedeemMarketParams): Promise<RedeemMarketResponse> {
    const gatewayAddress = await this.resolveGateway(params.marketAddress);
    const { address, walletClient, publicClient } = await this.getSigner();

    const contractCall = {
      address: gatewayAddress,
      abi: DYNAMIC_PARIMUTUEL_GATEWAY_ABI as Abi,
      functionName: "redeem" as const,
      args: [params.marketAddress] as const,
    };

    const { result } = await publicClient.simulateContract({
      account: address,
      ...contractCall,
    });

    const [sharesIn, tokensOut] = result as [bigint, bigint];

    const transactionHash = await walletClient.writeContract(contractCall);
    await waitForSuccess(publicClient, transactionHash);

    return {
      marketAddress: params.marketAddress,
      transactionHash,
      sharesIn,
      tokensOut,
    };
  }

  /**
   * Redeems winning shares across several settled markets, collecting per-market
   * results instead of failing the whole batch on the first error.
   *
   * Only `settled` markets are redeemable. `expired` and `failed` markets have no
   * winning outcome, so `redeem()` reverts for them and their funds are recovered
   * with {@link liquidate} instead — check {@link getMarketStatus} when a portfolio
   * may contain them.
   */
  async redeemPositions(params: RedeemPositionsParams): Promise<RedeemPositionsResponse> {
    const results: RedeemPositionsResponse["results"] = [];
    let totalTokensOut = 0n;

    // Resolve the whole batch in one multicall so the per-market `redeemMarket`
    // calls below hit the cache, instead of one routing round trip per market.
    // Routing failures are not fatal here: an unresolved market falls back to the
    // default gateway and surfaces as that market's own error.
    try {
      await this.resolveGateways(params.marketAddresses);
    } catch {
      // Ignore — resolution is retried per market by redeemMarket.
    }

    for (const marketAddress of params.marketAddresses) {
      try {
        const { transactionHash, sharesIn, tokensOut } = await this.redeemMarket({ marketAddress });
        results.push({ marketAddress, success: true, transactionHash, sharesIn, tokensOut });
        totalTokensOut += tokensOut;
      } catch (e: unknown) {
        const err = e as { shortMessage?: string; message?: string };
        results.push({
          marketAddress,
          success: false,
          error: err.shortMessage ?? err.message ?? "Unknown error",
        });
      }
    }

    return { results, totalTokensOut };
  }

  // ─── Liquidate (on-chain via Gateway) ────────────────────────────────────────

  /**
   * Liquidate positions on an expired market for one or more outcome indices.
   *
   * This calls `Gateway.liquidate(marketProxy, outcomeIndices)` via RPC,
   * and returns the burned shares per outcome along with total tokens received.
   */
  async liquidate(params: LiquidateParams): Promise<LiquidateResponse> {
    const gatewayAddress = await this.resolveGateway(params.marketAddress);
    const { address, walletClient, publicClient } = await this.getSigner();

    const outcomeIndicesBigInt = params.outcomeIndices.map((idx) => BigInt(idx));

    const contractCall = {
      address: gatewayAddress,
      abi: DYNAMIC_PARIMUTUEL_GATEWAY_ABI as Abi,
      functionName: "liquidate" as const,
      args: [params.marketAddress, outcomeIndicesBigInt] as const,
    };

    const { result } = await publicClient.simulateContract({
      account: address,
      ...contractCall,
    });

    const [sharesIn, totalTokensOut] = result as [bigint[], bigint];

    const transactionHash = await walletClient.writeContract(contractCall);
    await waitForSuccess(publicClient, transactionHash);

    return {
      marketAddress: params.marketAddress,
      transactionHash,
      sharesIn,
      totalTokensOut,
    };
  }

  // ─── Market Status (on-chain, read-only) ────────────────────────────────────

  /**
   * Reads a market's lifecycle status directly from its gateway.
   *
   * Unlike {@link getMarket}, this hits the chain rather than the indexed REST API,
   * so it reflects state that has not been indexed yet. Automated-settlement markets
   * can report `failed` (the oracle ran but could not resolve the question); legacy
   * markets never do.
   *
   * `settled` markets are exited with {@link redeemMarket}; `expired` and `failed`
   * markets have no winning outcome and are exited with {@link liquidate}.
   */
  async getMarketStatus(marketAddress: `0x${string}`): Promise<MarketStatus> {
    const gatewayAddress = await this.resolveGateway(marketAddress);
    const { publicClient } = await this.getSigner();

    const status = (await publicClient.readContract({
      address: gatewayAddress,
      abi: DYNAMIC_PARIMUTUEL_GATEWAY_ABI as Abi,
      functionName: "marketStatus",
      args: [marketAddress],
    })) as number;

    // IDynamicParimutuelMarketTypes.MarketStatus. FAILED (4) exists only on the
    // automated-settlement implementation.
    const statuses: MarketStatus[] = [
      "open",
      "awaiting_settlement",
      "settled",
      "expired",
      "failed",
    ];
    const mapped = statuses[Number(status)];
    if (!mapped) {
      throw new Error(
        `Unknown market status ${status} for ${marketAddress} — the gateway ABI may be out of date.`,
      );
    }
    return mapped;
  }

  // ─── Token Approval (on-chain) ─────────────────────────────────────────────

  async getTokenAllowance(params: GetTokenAllowanceParams): Promise<GetTokenAllowanceResponse> {
    return this.getTokenClient().getTokenAllowance(params);
  }

  async approveToken(params: ApproveTokenParams): Promise<ApproveTokenResponse> {
    return this.getTokenClient().approveToken(params);
  }

  async ensureTokenApproval(params: EnsureTokenApprovalParams): Promise<EnsureTokenApprovalResponse> {
    return this.getTokenClient().ensureTokenApproval(params);
  }

  // ─── Wallet Balances (read-only) ─────────────────────────────────────────────

  /**
   * Returns the native ETH balance for the current signer wallet.
   */
  async getEthBalance(): Promise<bigint> {
    return this.getWalletClient().getEthBalance();
  }

  /**
   * Returns the ERC-20 token balance for the current signer wallet.
   * Defaults to the configured token address (DELPHI_TOKEN_ADDRESS) when omitted.
   */
  async getErc20Balance(tokenAddress?: `0x${string}`): Promise<bigint> {
    return this.getWalletClient().getErc20Balance(tokenAddress ?? this.getTokenAddress());
  }

  /**
   * Returns the ERC-20 token balance and decimals for the current signer wallet.
   * Defaults to the configured token address (DELPHI_TOKEN_ADDRESS) when omitted.
   */
  async getErc20BalanceWithDecimals(
    tokenAddress?: `0x${string}`,
  ): Promise<{ balance: bigint; decimals: number }> {
    return this.getWalletClient().getErc20BalanceWithDecimals(tokenAddress ?? this.getTokenAddress());
  }

  // ─── Subgraph (Goldsky) ─────────────────────────────────────────────────────

  private getSubgraphUrl(): string {
    if (!this.subgraphUrl) {
      throw new Error("Requires subgraphUrl. Set DELPHI_SUBGRAPH_URL environment variable.");
    }
    return this.subgraphUrl;
  }

  /**
   * Returns the SubgraphClient for direct GraphQL access, on the network's
   * default endpoint (`subgraphUrl`).
   *
   * On mainnet that endpoint indexes only the automated-settlement gateway. For
   * one market's history, prefer {@link getMarketTrades} and
   * {@link getMarketSettlement}, or {@link getSubgraphForMarket} for custom
   * queries: they use the subgraph that indexes the market's own gateway.
   *
   * Use this for custom queries:
   * ```ts
   * const subgraph = client.getSubgraph();
   * const data = await subgraph.query<{ gatewayBuys: SubgraphBuy[] }>(`{
   *   gatewayBuys(first: 10, orderBy: timestamp_, orderDirection: desc) {
   *     id buyer marketProxy tokensIn sharesOut timestamp_
   *   }
   * }`);
   * ```
   */
  getSubgraph(): SubgraphClient {
    if (!this.subgraphClient) {
      // LMSR gateways (testnet, competition) emit a narrower MarketSettled than
      // the mainnet delphi gateway: see SETTLEMENT_ECONOMICS.
      this.subgraphClient = new SubgraphClient(this.getSubgraphUrl(), {
        settlementEconomics: this.settlementEconomics,
      });
    }
    return this.subgraphClient;
  }

  private isLmsrGateway(gateway: string): boolean {
    return [this.lmsrGatewayAddress, this.defaultLmsrGatewayAddress].some(
      (g) => g?.toLowerCase() === gateway.toLowerCase(),
    );
  }

  /** The subgraph that indexes `gateway`: the LMSR one where configured, else the default. */
  private subgraphForGateway(gateway: string): SubgraphClient {
    if (this.lmsrSubgraphUrl && this.isLmsrGateway(gateway)) {
      this.lmsrSubgraphClient ??= new SubgraphClient(this.lmsrSubgraphUrl, {
        settlementEconomics: false,
      });
      return this.lmsrSubgraphClient;
    }
    return this.getSubgraph();
  }

  /**
   * Returns the SubgraphClient that indexes the gateway owning `marketAddress`.
   *
   * On mainnet, a market on the LMSR gateway gets the LMSR subgraph
   * (`lmsrSubgraphUrl`) and every other market gets the default one
   * (`subgraphUrl`, which indexes the automated gateway; legacy markets are in
   * neither). On networks with a single subgraph this is the same client as
   * {@link getSubgraph}. Setting `subgraphUrl` explicitly pins all markets to
   * that endpoint unless `lmsrSubgraphUrl` is set explicitly too.
   *
   * Finding the gateway reads the factories on-chain through {@link getSigner}, so on
   * mainnet this needs a configured signer (`privateKey` or the CDP settings) unless
   * `gatewayAddress` is pinned.
   */
  async getSubgraphForMarket(marketAddress: `0x${string}`): Promise<SubgraphClient> {
    return this.subgraphForGateway(await this.resolveGateway(marketAddress));
  }

  /**
   * Buy and sell history for one market, most recent first, from the subgraph
   * that indexes the market's gateway (see {@link getSubgraphForMarket}). The
   * address may be in any case.
   */
  async getMarketTrades(
    marketAddress: `0x${string}`,
    params: { first?: number; skip?: number } = {},
  ): ReturnType<SubgraphClient["getMarketTrades"]> {
    const subgraph = await this.getSubgraphForMarket(marketAddress);
    // The subgraphs store addresses in lower case and match them exactly, so a
    // checksummed address would return nothing.
    return subgraph.getMarketTrades(marketAddress.toLowerCase(), params);
  }

  /**
   * Settlement history for one market, from the subgraph that indexes the market's
   * gateway (see {@link getSubgraphForMarket}) and with the settlement fields chosen
   * for that gateway. Markets on an LMSR gateway get `marketCreatorReward`, `refund`
   * and `marketCreatorTradingFeesCut` as `null`, because that gateway's settlement
   * event does not carry them.
   *
   * Legacy mainnet markets return empty lists unless `subgraphUrl` points at the
   * legacy subgraph, which records settlement differently.
   *
   * Finding the gateway reads the factories on-chain through {@link getSigner}, so on
   * mainnet this needs a configured signer (`privateKey` or the CDP settings) unless
   * `gatewayAddress` is pinned. Without one, use `getSubgraph().getMarketSettlement()`.
   */
  async getMarketSettlement(
    marketAddress: `0x${string}`,
    params: { first?: number } = {},
  ): ReturnType<SubgraphClient["getMarketSettlement"]> {
    const gateway = await this.resolveGateway(marketAddress);
    // Lower-cased for the same reason as in getMarketTrades.
    return this.subgraphForGateway(gateway).getMarketSettlement(marketAddress.toLowerCase(), {
      ...params,
      settlementEconomics: this.settlementEconomics && !this.isLmsrGateway(gateway),
    });
  }

  // ─── REST API Helpers ───────────────────────────────────────────────────────

  private getDelphiAppUrl(): string {
    if (!this.delphiAppUrl) {
      throw new Error("Requires delphiAppUrl. Set DELPHI_APP_URL environment variable.");
    }
    return this.delphiAppUrl.replace(/\/+$/, ""); // strip trailing slash
  }

  private buildMarketUrl(appMarketId: string): string {
    return `${this.getDelphiAppUrl()}/market/${appMarketId}`;
  }

  private getApiBaseUrl(): string {
    if (!this.apiBaseUrl) {
      throw new Error("Requires apiBaseUrl. Set DELPHI_API_BASE_URL environment variable.");
    }
    return this.apiBaseUrl.replace(/\/+$/, ""); // strip trailing slash
  }

  private getApiKey(): string {
    if (!this.apiKey) {
      throw new Error("Requires apiKey. Set DELPHI_API_ACCESS_KEY environment variable.");
    }
    return this.apiKey;
  }

  /**
   * Internal helper: make an authenticated GET request to the REST API.
   * Throws on non-2xx responses.
   */
  private async apiGet<T>(
    path: string,
    query?: Record<string, string | number | boolean | undefined>,
  ): Promise<T> {
    const url = new URL(path, this.getApiBaseUrl());

    if (query) {
      for (const [key, value] of Object.entries(query)) {
        if (value !== undefined && value !== null) {
          url.searchParams.set(key, String(value));
        }
      }
    }

    const response = await fetch(url.toString(), {
      method: "GET",
      headers: {
        "X-API-Key": this.getApiKey(),
        Accept: "application/json",
        ...this.extraHeaders,
      },
    });

    if (!response.ok) {
      const body = await response.text();
      throw new Error(`API request failed (${response.status}): ${body}`);
    }

    return (await response.json()) as T;
  }

  // ─── Read APIs ──────────────────────────────────────────────────────────────

  /**
   * Returns service health status.
   * Does not require authentication.
   */
  async health(): Promise<HealthResponse> {
    const url = new URL("/health", this.getApiBaseUrl());
    const response = await fetch(url.toString(), {
      method: "GET",
      headers: { Accept: "application/json", ...this.extraHeaders },
    });
    if (!response.ok) {
      const body = await response.text();
      throw new Error(`Health check failed (${response.status}): ${body}`);
    }
    return (await response.json()) as HealthResponse;
  }

  /**
   * Fetches on-chain spot prices and implied probabilities for a batch of markets
   * using a single multicall (includes token decimals lookup).
   * Outcome counts are derived from market metadata.
   * Returns human-readable floats: spot prices decimal-adjusted by the token,
   * implied probabilities as values between 0 and 1.
   *
   * Markets are addressed through their own deployment's gateway, so a batch may
   * legitimately span the legacy, automated and LMSR gateways.
   *
   * The batch is non-fatal: a market whose read fails gets empty arrays plus a
   * priceError saying why, so callers can tell a failed read from a market with no prices.
   */
  private async fetchPricesForMarkets(
    markets: Market[],
  ): Promise<Map<string, { spotPrices: number[]; spotImpliedProbabilities: number[]; priceError?: string }>> {
    const result = new Map<string, { spotPrices: number[]; spotImpliedProbabilities: number[]; priceError?: string }>();
    if (markets.length === 0) return result;

    const tokenAddress = this.getTokenAddress();
    const { publicClient } = await this.getSigner();
    const gatewayAbi = DYNAMIC_PARIMUTUEL_GATEWAY_ABI as Abi;
    const erc20Abi = ERC20_ABI as Abi;

    // Resolve every market's gateway up front (one batched multicall) so the price
    // calls below can be mixed across deployments in a single round trip. A market
    // no factory claims is read through the default gateway, as before; that read
    // fails and the market gets a priceError.
    const gateways = await this.resolveGateways(markets.map((m) => m.id as `0x${string}`));

    // Accumulate spotPrices + spotImpliedProbabilities contracts per market.
    // Slot indices below are relative to the price contracts array (before prepending decimals).
    const priceContracts: { address: `0x${string}`; abi: Abi; functionName: string; args: unknown[] }[] = [];
    const marketPriceSlots: { marketId: string; slotPrices: number; slotProbs: number }[] = [];

    markets.forEach((m, marketIdx) => {
      const n = m.metadata?.outcomes?.length ?? 0;
      const gatewayAddress = gateways[marketIdx];
      if (n === 0) {
        result.set(m.id, { spotPrices: [], spotImpliedProbabilities: [] });
        return;
      }
      const indices = Array.from({ length: n }, (_, j) => BigInt(j));
      marketPriceSlots.push({
        marketId: m.id,
        slotPrices: priceContracts.length,
        slotProbs: priceContracts.length + 1,
      });
      priceContracts.push(
        { address: gatewayAddress, abi: gatewayAbi, functionName: "spotPrices", args: [m.id as `0x${string}`, indices] },
        { address: gatewayAddress, abi: gatewayAbi, functionName: "spotImpliedProbabilities", args: [m.id as `0x${string}`, indices] },
      );
    });

    if (priceContracts.length === 0) return result;

    // Prepend a decimals() call so everything lands in one multicall.
    const decimalsContract = { address: tokenAddress, abi: erc20Abi, functionName: "decimals", args: [] };
    const allResults = await publicClient.multicall({
      contracts: [decimalsContract, ...priceContracts],
      allowFailure: true,
    });

    const tokenDecimals = allResults[0].status === "success" ? Number(allResults[0].result as number) : 18;
    const priceResults = allResults.slice(1);

    for (const { marketId, slotPrices, slotProbs } of marketPriceSlots) {
      const pr = priceResults[slotPrices];
      const probr = priceResults[slotProbs];
      const divisorPrice = 10 ** tokenDecimals;
      const failed = [pr, probr].find((r) => r?.status !== "success");
      const error = failed?.status === "failure" ? failed.error : undefined;
      result.set(marketId, {
        spotPrices: pr?.status === "success"
          ? (pr.result as bigint[]).map((v) => Number(v) / divisorPrice)
          : [],
        spotImpliedProbabilities: probr?.status === "success"
          ? (probr.result as bigint[]).map((v) => Number(v) / 1e18)
          : [],
        ...(failed && {
          priceError: (error as { shortMessage?: string } | undefined)?.shortMessage ?? error?.message ?? "price read failed",
        }),
      });
    }

    return result;
  }

  /**
   * Retrieve markets with pagination and optional filters.
   */
  async listMarkets(params: ListMarketsParams = {}): Promise<ListMarketsResponse> {
    const response = await this.apiGet<ListMarketsResponse>("/markets", {
      skip: params.skip,
      limit: params.limit,
      orderBy: params.orderBy,
      status: params.status,
      category: params.category,
      verifiable: params.verifiable,
      competitionId: params.competitionId,
    });

    const markets = response.markets?.map((m) => ({ ...m, marketUrl: this.buildMarketUrl(m.appMarketId) })) ?? null;

    if (params.pricesAndImpliedProbabilities && markets && markets.length > 0) {
      const priceMap = await this.fetchPricesForMarkets(markets);
      return {
        ...response,
        markets: markets.map((m) => {
          const prices = priceMap.get(m.id);
          return prices ? { ...m, ...prices } : m;
        }),
      };
    }

    return { ...response, markets };
  }

  /**
   * Retrieve a single market by ID.
   */
  async getMarket(params: GetMarketParams): Promise<GetMarketResponse> {
    const market = await this.apiGet<GetMarketResponse>(`/markets/${encodeURIComponent(params.id)}`, {
      competitionId: params.competitionId,
    });
    const enriched = { ...market, marketUrl: this.buildMarketUrl(market.appMarketId) };

    if (params.pricesAndImpliedProbabilities) {
      const priceMap = await this.fetchPricesForMarkets([enriched]);
      const prices = priceMap.get(enriched.id);
      if (prices) return { ...enriched, ...prices };
    }

    return enriched;
  }

  /**
   * Retrieve positions for a given wallet address.
   */
  async listPositions(params: ListPositionsParams): Promise<ListPositionsResponse> {
    return this.apiGet<ListPositionsResponse>("/positions", {
      wallet: params.wallet,
      skip: params.skip,
      limit: params.limit,
      redeemedOrLiquidated: params.redeemedOrLiquidated,
    });
  }

}
