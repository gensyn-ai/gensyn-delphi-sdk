import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";

// `DelphiClient` calls `dotenvConfig()` at module load time.
// For unit tests that delete env vars, mock dotenv so env cleanup stays deterministic.
vi.mock("dotenv", () => ({
  config: () => ({}),
}));
import { DelphiClient } from "../../src/client/DelphiClient.js";

// Mainnet network defaults — the two parallel deployments. (Testnet has a single
// deployment since the move to Conduit, so routing is exercised on mainnet.)
const AUTOMATED_GATEWAY = "0x982a67aE92D8de361957249fB2BB4a62BCc6A8d5";
const AUTOMATED_FACTORY = "0x9C73417f79a1361c6aF9Bd828343badEE1b84936";
const LEGACY_GATEWAY = "0x4e4e85c52E0F414cc67eE88d0C649Ec81698d700";
const LEGACY_FACTORY = "0x4596d847eA56DCf9A37944c13793Af802Fc5D1eC";

const LMSR_GATEWAY = "0x7fd914D05D1FE4Fa3EC84E2Cd1D81be6CBe03747";
const LMSR_FACTORY = "0x1819a2aeEb96DA9BA1C5262A5c82B6F9c347f99c";

const AUTOMATED_MARKET = "0x00000000000000000000000000000000000000aa" as `0x${string}`;
const LEGACY_MARKET = "0x00000000000000000000000000000000000000bb" as `0x${string}`;
const LMSR_MARKET = "0x00000000000000000000000000000000000000dd" as `0x${string}`;
const ORPHAN_MARKET = "0x00000000000000000000000000000000000000cc" as `0x${string}`;

/**
 * Mocks the two `marketProxiesExist` calls the router issues, answering as if
 * `automated` / `legacy` each deployed the listed markets.
 */
function factoryProbe(
  automated: `0x${string}`[],
  legacy: `0x${string}`[],
  lmsr: `0x${string}`[] = [],
) {
  return (args: { contracts: { address: string; args: unknown[] }[] }) => {
    const answer = (owned: `0x${string}`[], contract: { args: unknown[] }) =>
      (contract.args[0] as `0x${string}`[]).map((m) =>
        owned.some((o) => o.toLowerCase() === m.toLowerCase()),
      );
    return Promise.resolve(
      [automated, legacy, lmsr].map((owned, i) => ({
        status: "success",
        result: answer(owned, args.contracts[i]),
      })),
    );
  };
}

const makeMarket = (id: string) => ({
  id,
  appMarketId: `app-${id}`,
  marketUrl: "",
  status: "open",
  category: "crypto",
  deployer: "0x0000000000000000000000000000000000000000",
  implementation: "0x0000000000000000000000000000000000000000",
  metadataUri: "",
  metadataUriContentHash: "",
  metadata: { question: "q?", outcomes: ["Yes", "No"] },
  dataSources: null,
  createdAt: "2026-01-01T00:00:00Z",
  fetchedAt: null,
  fetchResponseStatus: null,
  resolvesAt: null,
  settledAt: null,
  settlesAt: null,
  winningOutcomeIdx: null,
  tradingFee: null,
  proof: null,
  error: null,
  verifiable: false,
});

/** An API-backed client whose listMarkets() returns `markets`, with multicall mocked. */
function priceClient(markets: ReturnType<typeof makeMarket>[]) {
  const apiClient = new DelphiClient({
    network: "mainnet",
    apiBaseUrl: "https://api.example.com",
    apiKey: "k",
  });
  const mc = vi.fn();
  vi.spyOn(apiClient, "getSigner").mockResolvedValue({
    address: "0xf39Fd6e51aad88F6F4ce6aB8827279cffFb92266" as `0x${string}`,
    publicClient: { multicall: mc } as any,
    walletClient: {} as any,
  } as any);
  vi.spyOn(globalThis, "fetch").mockResolvedValueOnce(
    new Response(JSON.stringify({ markets }), { status: 200 }),
  );
  return { apiClient, mc };
}

describe("DelphiClient — gateway routing", () => {
  let client: DelphiClient;
  let multicallSpy: ReturnType<typeof vi.fn>;
  let readContractSpy: ReturnType<typeof vi.fn>;

  beforeEach(() => {
    delete process.env.DELPHI_GATEWAY_CONTRACT;
    delete process.env.DELPHI_LEGACY_GATEWAY_CONTRACT;
    delete process.env.DELPHI_FACTORY_CONTRACT;
    delete process.env.DELPHI_LEGACY_FACTORY_CONTRACT;
    delete process.env.DELPHI_LMSR_GATEWAY_CONTRACT;
    delete process.env.DELPHI_LMSR_FACTORY_CONTRACT;
    delete process.env.DELPHI_SUBGRAPH_URL;
    delete process.env.DELPHI_LMSR_SUBGRAPH_URL;
    delete process.env.DELPHI_NETWORK;

    client = new DelphiClient({ network: "mainnet" });

    multicallSpy = vi.fn();
    readContractSpy = vi.fn();
    vi.spyOn(client, "getSigner").mockResolvedValue({
      address: "0xf39Fd6e51aad88F6F4ce6aB8827279cffFb92266" as `0x${string}`,
      publicClient: { multicall: multicallSpy, readContract: readContractSpy } as any,
      walletClient: {} as any,
    } as any);
  });

  afterEach(() => {
    vi.restoreAllMocks();
  });

  // ── resolveGateway ─────────────────────────────────────────────────────────

  it("routes a market to the automated gateway when the automated factory claims it", async () => {
    multicallSpy.mockImplementation(factoryProbe([AUTOMATED_MARKET], []));

    await expect(client.resolveGateway(AUTOMATED_MARKET)).resolves.toBe(AUTOMATED_GATEWAY);
  });

  it("routes a market to the legacy gateway when the legacy factory claims it", async () => {
    multicallSpy.mockImplementation(factoryProbe([], [LEGACY_MARKET]));

    await expect(client.resolveGateway(LEGACY_MARKET)).resolves.toBe(LEGACY_GATEWAY);
  });

  it("routes LMSR, automated and legacy markets to their own gateways in one multicall", async () => {
    multicallSpy.mockImplementation(
      factoryProbe([AUTOMATED_MARKET], [LEGACY_MARKET], [LMSR_MARKET]),
    );

    const resolved = await (client as any).resolveGateways([
      LMSR_MARKET,
      AUTOMATED_MARKET,
      LEGACY_MARKET,
    ]);

    expect(resolved).toEqual([LMSR_GATEWAY, AUTOMATED_GATEWAY, LEGACY_GATEWAY]);
    expect(multicallSpy).toHaveBeenCalledOnce();
    const { contracts } = multicallSpy.mock.calls[0][0];
    expect(contracts.map((c: { address: string }) => c.address)).toEqual([
      AUTOMATED_FACTORY,
      LEGACY_FACTORY,
      LMSR_FACTORY,
    ]);
  });

  it("quoteBuy targets the LMSR gateway for an LMSR market", async () => {
    multicallSpy.mockImplementation(factoryProbe([], [], [LMSR_MARKET]));
    readContractSpy.mockResolvedValue(1000n);

    await client.quoteBuy({ marketAddress: LMSR_MARKET, outcomeIdx: 0, sharesOut: 1n });

    expect(readContractSpy.mock.calls[0][0].address).toBe(LMSR_GATEWAY);
  });

  it("probes every factory with marketProxiesExist", async () => {
    multicallSpy.mockImplementation(factoryProbe([AUTOMATED_MARKET], []));

    await client.resolveGateway(AUTOMATED_MARKET);

    const { contracts } = multicallSpy.mock.calls[0][0];
    expect(contracts).toHaveLength(3);
    expect(contracts[0].address).toBe(AUTOMATED_FACTORY);
    expect(contracts[1].address).toBe(LEGACY_FACTORY);
    expect(contracts[0].functionName).toBe("marketProxiesExist");
    expect(contracts[1].functionName).toBe("marketProxiesExist");
  });

  it("caches a resolved market and does not re-probe the factories", async () => {
    multicallSpy.mockImplementation(factoryProbe([], [LEGACY_MARKET]));

    await client.resolveGateway(LEGACY_MARKET);
    await client.resolveGateway(LEGACY_MARKET);

    expect(multicallSpy).toHaveBeenCalledOnce();
  });

  it("falls back to the automated gateway when neither factory claims the market", async () => {
    multicallSpy.mockImplementation(factoryProbe([], []));

    await expect(client.resolveGateway(ORPHAN_MARKET)).resolves.toBe(AUTOMATED_GATEWAY);
  });

  it("does not cache an unclaimed market, so a later call retries the probe", async () => {
    multicallSpy.mockImplementation(factoryProbe([], []));
    await client.resolveGateway(ORPHAN_MARKET);

    // The market is now claimed (e.g. the earlier probe raced a deployment).
    multicallSpy.mockImplementation(factoryProbe([ORPHAN_MARKET], []));
    await expect(client.resolveGateway(ORPHAN_MARKET)).resolves.toBe(AUTOMATED_GATEWAY);
    expect(multicallSpy).toHaveBeenCalledTimes(2);
  });

  it("falls back to the default gateway when the factory probe fails outright", async () => {
    multicallSpy.mockResolvedValue([
      { status: "failure", error: new Error("rpc down") },
      { status: "failure", error: new Error("rpc down") },
      { status: "failure", error: new Error("rpc down") },
    ]);

    await expect(client.resolveGateway(LEGACY_MARKET)).resolves.toBe(AUTOMATED_GATEWAY);
  });

  it("resolves a mixed batch in a single factory multicall", async () => {
    multicallSpy.mockImplementation(factoryProbe([AUTOMATED_MARKET], [LEGACY_MARKET]));

    const resolved = await (client as any).resolveGateways([AUTOMATED_MARKET, LEGACY_MARKET]);

    expect(resolved).toEqual([AUTOMATED_GATEWAY, LEGACY_GATEWAY]);
    expect(multicallSpy).toHaveBeenCalledOnce();
  });

  it("deduplicates repeated markets within one batch", async () => {
    multicallSpy.mockImplementation(factoryProbe([AUTOMATED_MARKET], []));

    await (client as any).resolveGateways([AUTOMATED_MARKET, AUTOMATED_MARKET, AUTOMATED_MARKET]);

    const { contracts } = multicallSpy.mock.calls[0][0];
    expect(contracts[0].args[0]).toHaveLength(1);
  });

  // ── pinning ────────────────────────────────────────────────────────────────

  it("skips routing entirely when gatewayAddress is pinned in config", async () => {
    const pinned = new DelphiClient({
      network: "mainnet",
      gatewayAddress: "0x1111111111111111111111111111111111111111",
    });
    const pinnedMulticall = vi.fn();
    vi.spyOn(pinned, "getSigner").mockResolvedValue({
      address: "0xf39Fd6e51aad88F6F4ce6aB8827279cffFb92266" as `0x${string}`,
      publicClient: { multicall: pinnedMulticall } as any,
      walletClient: {} as any,
    } as any);

    await expect(pinned.resolveGateway(LEGACY_MARKET)).resolves.toBe(
      "0x1111111111111111111111111111111111111111",
    );
    expect(pinnedMulticall).not.toHaveBeenCalled();
  });

  it("skips routing when DELPHI_GATEWAY_CONTRACT pins the gateway", async () => {
    process.env.DELPHI_GATEWAY_CONTRACT = "0x2222222222222222222222222222222222222222";
    const pinned = new DelphiClient({ network: "mainnet" });
    const pinnedMulticall = vi.fn();
    vi.spyOn(pinned, "getSigner").mockResolvedValue({
      address: "0xf39Fd6e51aad88F6F4ce6aB8827279cffFb92266" as `0x${string}`,
      publicClient: { multicall: pinnedMulticall } as any,
      walletClient: {} as any,
    } as any);

    await expect(pinned.resolveGateway(AUTOMATED_MARKET)).resolves.toBe(
      "0x2222222222222222222222222222222222222222",
    );
    expect(pinnedMulticall).not.toHaveBeenCalled();
  });

  // ── market-scoped calls use the routed gateway ──────────────────────────────

  it("quoteBuy targets the legacy gateway for a legacy market", async () => {
    multicallSpy.mockImplementation(factoryProbe([], [LEGACY_MARKET]));
    readContractSpy.mockResolvedValue(1000n);

    await client.quoteBuy({ marketAddress: LEGACY_MARKET, outcomeIdx: 0, sharesOut: 1n });

    expect(readContractSpy.mock.calls[0][0].address).toBe(LEGACY_GATEWAY);
  });

  it("quoteBuy targets the automated gateway for an automated market", async () => {
    multicallSpy.mockImplementation(factoryProbe([AUTOMATED_MARKET], []));
    readContractSpy.mockResolvedValue(1000n);

    await client.quoteBuy({ marketAddress: AUTOMATED_MARKET, outcomeIdx: 0, sharesOut: 1n });

    expect(readContractSpy.mock.calls[0][0].address).toBe(AUTOMATED_GATEWAY);
  });

  // ── redeemPositions batches routing ─────────────────────────────────────────

  it("redeemPositions resolves the whole batch in one routing multicall", async () => {
    const markets = [
      "0x00000000000000000000000000000000000000a1",
      "0x00000000000000000000000000000000000000a2",
      "0x00000000000000000000000000000000000000a3",
    ] as `0x${string}`[];

    // First multicall is the routing probe; simulateContract then rejects so no
    // transaction is sent and each market surfaces its own error.
    multicallSpy.mockImplementation(factoryProbe(markets, []));
    const simulate = vi.fn().mockRejectedValue(new Error("no winning shares"));
    vi.spyOn(client, "getSigner").mockResolvedValue({
      address: "0xf39Fd6e51aad88F6F4ce6aB8827279cffFb92266" as `0x${string}`,
      publicClient: { multicall: multicallSpy, simulateContract: simulate } as any,
      walletClient: {} as any,
    } as any);

    const res = await client.redeemPositions({ marketAddresses: markets });

    // One routing multicall for all three markets, not one per market.
    expect(multicallSpy).toHaveBeenCalledOnce();
    expect(multicallSpy.mock.calls[0][0].contracts[0].args[0]).toHaveLength(3);
    expect(res.results).toHaveLength(3);
    expect(res.results.every((r) => r.success === false && !r.transactionHash)).toBe(true);
    expect(res.totalTokensOut).toBe(0n);
  });

  it("redeemPositions still succeeds when the routing probe fails outright", async () => {
    multicallSpy.mockRejectedValue(new Error("rpc down"));
    const simulate = vi.fn().mockRejectedValue(new Error("not settled"));
    vi.spyOn(client, "getSigner").mockResolvedValue({
      address: "0xf39Fd6e51aad88F6F4ce6aB8827279cffFb92266" as `0x${string}`,
      publicClient: { multicall: multicallSpy, simulateContract: simulate } as any,
      walletClient: {} as any,
    } as any);

    const res = await client.redeemPositions({ marketAddresses: [LEGACY_MARKET] });

    // A dead routing probe must not throw out of redeemPositions.
    expect(res.results).toHaveLength(1);
    expect(res.results[0].success).toBe(false);
  });

  // ── price batches spanning both deployments ─────────────────────────────────

  it("listMarkets() points each market's price calls at its own gateway", async () => {
    const { apiClient, mc } = priceClient([makeMarket(AUTOMATED_MARKET), makeMarket(LEGACY_MARKET)]);

    // First multicall resolves gateways; second fetches prices.
    mc.mockImplementationOnce(factoryProbe([AUTOMATED_MARKET], [LEGACY_MARKET]));
    mc.mockResolvedValueOnce([
      { status: "success", result: 18 },
      { status: "success", result: [500000000000000000n, 500000000000000000n] },
      { status: "success", result: [500000000000000000n, 500000000000000000n] },
      { status: "success", result: [500000000000000000n, 500000000000000000n] },
      { status: "success", result: [500000000000000000n, 500000000000000000n] },
    ]);

    await apiClient.listMarkets({ pricesAndImpliedProbabilities: true });

    expect(mc).toHaveBeenCalledTimes(2);
    const { contracts } = mc.mock.calls[1][0];
    // decimals() + 2 calls for the automated market + 2 for the legacy market
    expect(contracts).toHaveLength(5);
    expect(contracts[1].address).toBe(AUTOMATED_GATEWAY);
    expect(contracts[2].address).toBe(AUTOMATED_GATEWAY);
    expect(contracts[3].address).toBe(LEGACY_GATEWAY);
    expect(contracts[4].address).toBe(LEGACY_GATEWAY);
  });

  it("listMarkets() reads an unclaimed market through the default gateway and reports the failed read as priceError", async () => {
    const { apiClient, mc } = priceClient([makeMarket(AUTOMATED_MARKET), makeMarket(ORPHAN_MARKET)]);
    mc.mockImplementationOnce(factoryProbe([AUTOMATED_MARKET], []));
    mc.mockResolvedValueOnce([
      { status: "success", result: 18 },
      { status: "success", result: [500000000000000000n, 500000000000000000n] },
      { status: "success", result: [500000000000000000n, 500000000000000000n] },
      { status: "failure", error: { shortMessage: "MarketProxyNotDeployedByFactory" } },
      { status: "failure", error: { shortMessage: "MarketProxyNotDeployedByFactory" } },
    ]);

    const { markets } = await apiClient.listMarkets({ pricesAndImpliedProbabilities: true });

    expect(markets?.[0]).toMatchObject({ spotPrices: [0.5, 0.5], spotImpliedProbabilities: [0.5, 0.5] });
    expect(markets?.[0]).not.toHaveProperty("priceError");
    expect(markets?.[1]).toMatchObject({
      spotPrices: [],
      spotImpliedProbabilities: [],
      priceError: "MarketProxyNotDeployedByFactory",
    });
    // The unclaimed market's price calls go to the default (automated) gateway.
    const contracts = mc.mock.calls[1][0].contracts;
    expect(contracts).toHaveLength(5);
    expect(contracts[3].address).toBe(AUTOMATED_GATEWAY);
  });

  // ── getMarketStatus ────────────────────────────────────────────────────────

  it.each([
    [0, "open"],
    [1, "awaiting_settlement"],
    [2, "settled"],
    [3, "expired"],
    [4, "failed"],
  ])("getMarketStatus maps on-chain enum %i to %s", async (raw, expected) => {
    multicallSpy.mockImplementation(factoryProbe([AUTOMATED_MARKET], []));
    readContractSpy.mockResolvedValue(raw);

    await expect(client.getMarketStatus(AUTOMATED_MARKET)).resolves.toBe(expected);
  });

  it("getMarketStatus throws on an unrecognised status value", async () => {
    multicallSpy.mockImplementation(factoryProbe([AUTOMATED_MARKET], []));
    readContractSpy.mockResolvedValue(9);

    await expect(client.getMarketStatus(AUTOMATED_MARKET)).rejects.toThrow(
      "Unknown market status 9",
    );
  });

  it("getMarketStatus reads through the routed gateway", async () => {
    multicallSpy.mockImplementation(factoryProbe([], [LEGACY_MARKET]));
    readContractSpy.mockResolvedValue(2);

    await client.getMarketStatus(LEGACY_MARKET);

    expect(readContractSpy.mock.calls[0][0].address).toBe(LEGACY_GATEWAY);
    expect(readContractSpy.mock.calls[0][0].functionName).toBe("marketStatus");
  });
  // ── getMarketSettlement ────────────────────────────────────────────────────

  describe("getMarketSettlement picks settlement fields per gateway", () => {
    function mockSubgraph() {
      return vi.spyOn(globalThis, "fetch").mockImplementation(async () =>
        new Response(
          JSON.stringify({
            data: {
              gatewayMarketSettleds: [{ id: "s1", winningOutcomeIdx: "0" }],
              gatewayMarketFaileds: [],
              marketResolutionRequesteds: [],
            },
          }),
          { status: 200 },
        ),
      );
    }
    const sentQuery = (spy: ReturnType<typeof mockSubgraph>) =>
      JSON.parse((spy.mock.calls[0][1] as RequestInit).body as string).query as string;

    it("asks for market-creator economics on an automated (parimutuel) market", async () => {
      multicallSpy.mockImplementation(factoryProbe([AUTOMATED_MARKET], []));
      const fetchSpy = mockSubgraph();

      await client.getMarketSettlement(AUTOMATED_MARKET);

      expect(sentQuery(fetchSpy)).toContain("marketCreatorReward");
    });

    it("omits market-creator economics on an LMSR market and returns them as null", async () => {
      multicallSpy.mockImplementation(factoryProbe([], [], [LMSR_MARKET]));
      const fetchSpy = mockSubgraph();

      const res = await client.getMarketSettlement(LMSR_MARKET);

      expect(sentQuery(fetchSpy)).not.toContain("marketCreatorReward");
      expect(res.settled[0]).toMatchObject({
        winningOutcomeIdx: "0",
        marketCreatorReward: null,
        refund: null,
        marketCreatorTradingFeesCut: null,
      });
    });

    it("omits them when the gateway is pinned to the LMSR gateway", async () => {
      const pinned = new DelphiClient({ network: "mainnet", gatewayAddress: LMSR_GATEWAY });
      const fetchSpy = mockSubgraph();

      await pinned.getMarketSettlement(LMSR_MARKET);

      expect(sentQuery(fetchSpy)).not.toContain("marketCreatorReward");
    });
  });

  // ── subgraph per market ────────────────────────────────────────────────────

  describe("subgraph is chosen by the market's gateway", () => {
    const AUTOSET = "/subgraphs/delphi-mainnet-autoset/";
    const LMSR = "/subgraphs/delphi-mainnet-lmsr/";

    function mockSubgraph() {
      return vi.spyOn(globalThis, "fetch").mockImplementation(async () =>
        new Response(
          JSON.stringify({
            data: {
              gatewayBuys: [{ id: "b1" }],
              gatewaySells: [],
              gatewayMarketSettleds: [{ id: "s1", winningOutcomeIdx: "0" }],
              gatewayMarketFaileds: [],
              marketResolutionRequesteds: [],
            },
          }),
          { status: 200 },
        ),
      );
    }
    const sentUrl = (spy: ReturnType<typeof mockSubgraph>, call = 0) => String(spy.mock.calls[call][0]);
    const sentQuery = (spy: ReturnType<typeof mockSubgraph>) =>
      JSON.parse((spy.mock.calls[0][1] as RequestInit).body as string).query as string;
    const withSigner = (c: DelphiClient) =>
      vi.spyOn(c, "getSigner").mockResolvedValue({
        address: "0xf39Fd6e51aad88F6F4ce6aB8827279cffFb92266" as `0x${string}`,
        publicClient: { multicall: multicallSpy, readContract: readContractSpy } as any,
        walletClient: {} as any,
      } as any);

    it("getMarketTrades() reads an LMSR market from the LMSR subgraph", async () => {
      multicallSpy.mockImplementation(factoryProbe([], [], [LMSR_MARKET]));
      const fetchSpy = mockSubgraph();

      const res = await client.getMarketTrades(LMSR_MARKET, { first: 5 });

      expect(sentUrl(fetchSpy)).toContain(LMSR);
      expect(sentQuery(fetchSpy)).toContain(`marketProxy: "${LMSR_MARKET}"`);
      expect(sentQuery(fetchSpy)).toContain("first: 5");
      expect(res.buys).toEqual([{ id: "b1" }]);
    });

    it("getMarketTrades() reads automated and legacy markets from the default subgraph", async () => {
      multicallSpy.mockImplementation(factoryProbe([AUTOMATED_MARKET], [LEGACY_MARKET]));
      const fetchSpy = mockSubgraph();

      await client.getMarketTrades(AUTOMATED_MARKET);
      await client.getMarketTrades(LEGACY_MARKET);

      expect(sentUrl(fetchSpy, 0)).toContain(AUTOSET);
      expect(sentUrl(fetchSpy, 1)).toContain(AUTOSET);
    });

    it("getMarketSettlement() reads an LMSR market from the LMSR subgraph, without economics", async () => {
      multicallSpy.mockImplementation(factoryProbe([], [], [LMSR_MARKET]));
      const fetchSpy = mockSubgraph();

      const res = await client.getMarketSettlement(LMSR_MARKET);

      expect(sentUrl(fetchSpy)).toContain(LMSR);
      expect(sentQuery(fetchSpy)).not.toContain("marketCreatorReward");
      expect(res.settled[0]).toMatchObject({ winningOutcomeIdx: "0", marketCreatorReward: null });
    });

    it("getMarketSettlement() reads an automated market from the default subgraph, with economics", async () => {
      multicallSpy.mockImplementation(factoryProbe([AUTOMATED_MARKET], []));
      const fetchSpy = mockSubgraph();

      await client.getMarketSettlement(AUTOMATED_MARKET);

      expect(sentUrl(fetchSpy)).toContain(AUTOSET);
      expect(sentQuery(fetchSpy)).toContain("marketCreatorReward");
    });

    it("lower-cases a checksummed market address, which the subgraphs match exactly", async () => {
      const CHECKSUMMED = "0x02EF62183AbE87DEFF2C2DDB28765F793A63050d" as `0x${string}`;
      multicallSpy.mockImplementation(factoryProbe([], [], [CHECKSUMMED]));
      const fetchSpy = mockSubgraph();

      await client.getMarketTrades(CHECKSUMMED);
      await client.getMarketSettlement(CHECKSUMMED);

      for (const call of [0, 1]) {
        const query = JSON.parse((fetchSpy.mock.calls[call][1] as RequestInit).body as string).query as string;
        expect(query).toContain(`marketProxy: "${CHECKSUMMED.toLowerCase()}"`);
        expect(query).not.toContain(CHECKSUMMED);
      }
    });

    it("getSubgraphForMarket() returns the LMSR client for LMSR markets and getSubgraph() otherwise", async () => {
      multicallSpy.mockImplementation(factoryProbe([AUTOMATED_MARKET], [], [LMSR_MARKET]));

      const lmsr = await client.getSubgraphForMarket(LMSR_MARKET);
      const automated = await client.getSubgraphForMarket(AUTOMATED_MARKET);

      expect((lmsr as any).subgraphUrl).toContain(LMSR);
      expect(automated).toBe(client.getSubgraph());
      expect(await client.getSubgraphForMarket(LMSR_MARKET)).toBe(lmsr);
    });

    it("getSubgraph() is unchanged: the default (automated) subgraph", () => {
      expect((client.getSubgraph() as any).subgraphUrl).toContain(AUTOSET);
    });

    it("an explicit subgraphUrl pins every market to it, LMSR markets included", async () => {
      const pinned = new DelphiClient({ network: "mainnet", subgraphUrl: "https://example.com/custom" });
      withSigner(pinned);
      multicallSpy.mockImplementation(factoryProbe([], [], [LMSR_MARKET]));
      const fetchSpy = mockSubgraph();

      await pinned.getMarketTrades(LMSR_MARKET);
      await pinned.getMarketSettlement(LMSR_MARKET);

      expect(sentUrl(fetchSpy, 0)).toBe("https://example.com/custom");
      expect(sentUrl(fetchSpy, 1)).toBe("https://example.com/custom");
    });

    it("DELPHI_SUBGRAPH_URL pins the same way", async () => {
      process.env.DELPHI_SUBGRAPH_URL = "https://example.com/env";
      const pinned = new DelphiClient({ network: "mainnet" });
      withSigner(pinned);
      multicallSpy.mockImplementation(factoryProbe([], [], [LMSR_MARKET]));
      const fetchSpy = mockSubgraph();

      await pinned.getMarketTrades(LMSR_MARKET);

      expect(sentUrl(fetchSpy)).toBe("https://example.com/env");
    });

    it("an explicit lmsrSubgraphUrl is used for LMSR markets even when subgraphUrl is pinned", async () => {
      const both = new DelphiClient({
        network: "mainnet",
        subgraphUrl: "https://example.com/custom",
        lmsrSubgraphUrl: "https://example.com/custom-lmsr",
      });
      withSigner(both);
      multicallSpy.mockImplementation(factoryProbe([AUTOMATED_MARKET], [], [LMSR_MARKET]));
      const fetchSpy = mockSubgraph();

      await both.getMarketTrades(LMSR_MARKET);
      await both.getMarketTrades(AUTOMATED_MARKET);

      expect(sentUrl(fetchSpy, 0)).toBe("https://example.com/custom-lmsr");
      expect(sentUrl(fetchSpy, 1)).toBe("https://example.com/custom");
    });

    it("a client pinned to the LMSR gateway reads from the LMSR subgraph", async () => {
      const pinned = new DelphiClient({ network: "mainnet", gatewayAddress: LMSR_GATEWAY });
      const fetchSpy = mockSubgraph();

      await pinned.getMarketTrades(LMSR_MARKET);

      expect(sentUrl(fetchSpy)).toContain(LMSR);
    });

    it("testnet has one subgraph: every market reads from delphi-testnet-lmsr", async () => {
      const testnet = new DelphiClient({ network: "testnet" });
      const fetchSpy = mockSubgraph();

      await testnet.getMarketTrades(LMSR_MARKET);
      await testnet.getMarketSettlement(LMSR_MARKET);

      expect(sentUrl(fetchSpy, 0)).toContain("/subgraphs/delphi-testnet-lmsr/");
      expect(sentUrl(fetchSpy, 1)).toContain("/subgraphs/delphi-testnet-lmsr/");
      expect(await testnet.getSubgraphForMarket(LMSR_MARKET)).toBe(testnet.getSubgraph());
    });
  });
});
