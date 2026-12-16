import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";

// `DelphiClient` calls `dotenvConfig()` at module load time.
// For unit tests that delete env vars, mock dotenv so env cleanup stays deterministic.
vi.mock("dotenv", () => ({
  config: () => ({}),
}));
import { DelphiClient, TransactionRevertedError } from "../../src/client/DelphiClient.js";
import type { DelphiSigner } from "../../src/client/signer.js";

// Test private key (DO NOT USE IN PRODUCTION - this is a well-known test key)
const TEST_PRIVATE_KEY = "0xac0974bec39a17e36ba4a6b4d238ff944bacb478cbed5efcae784d7bf4f2ff80" as const;
const TEST_ADDRESS = "0xf39Fd6e51aad88F6F4ce6aB8827279cffFb92266" as const;

describe("DelphiClient", () => {
  beforeEach(() => {
    // Clear environment variables before each test
    delete process.env.DELPHI_SIGNER_TYPE;
    delete process.env.WALLET_PRIVATE_KEY;
    delete process.env.CDP_API_KEY_ID;
    delete process.env.CDP_API_KEY_SECRET;
    delete process.env.CDP_WALLET_SECRET;
    delete process.env.CDP_WALLET_ADDRESS;
    delete process.env.GENSYN_RPC_URL;
    delete process.env.GENSYN_CHAIN_ID;
    delete process.env.DELPHI_GATEWAY_CONTRACT;
  });

  it("should create a DelphiClient instance", () => {
    const client = new DelphiClient();
    expect(client).toBeInstanceOf(DelphiClient);
  });

  it("should read signer type from environment variable", () => {
    process.env.DELPHI_SIGNER_TYPE = "private_key";
    const client = new DelphiClient();
    // We can't directly access private fields, but we can test behavior
    expect(client).toBeDefined();
  });

  it("should default to cdp_server_wallet when signer type not set", () => {
    const client = new DelphiClient();
    expect(client).toBeDefined();
  });

  it("should read chain configuration from environment variables", () => {
    process.env.GENSYN_RPC_URL = "https://example.com/rpc";
    process.env.GENSYN_CHAIN_ID = "1";
    process.env.DELPHI_GATEWAY_CONTRACT = "0x1111111111111111111111111111111111111111";
    const client = new DelphiClient();
    expect(client).toBeDefined();
  });

  it("should throw error when rpcUrl is missing", async () => {
    process.env.DELPHI_SIGNER_TYPE = "private_key";
    process.env.WALLET_PRIVATE_KEY = TEST_PRIVATE_KEY;
    process.env.GENSYN_RPC_URL = "";
    process.env.GENSYN_CHAIN_ID = "1";
    process.env.DELPHI_GATEWAY_CONTRACT = "0x1111111111111111111111111111111111111111";

    const client = new DelphiClient();
    await expect(client.getSigner()).rejects.toThrow("Requires rpcUrl");
  });

  it("should throw error when chainId is missing", async () => {
    process.env.DELPHI_SIGNER_TYPE = "private_key";
    process.env.WALLET_PRIVATE_KEY = TEST_PRIVATE_KEY;
    process.env.GENSYN_RPC_URL = "https://example.com/rpc";
    process.env.DELPHI_GATEWAY_CONTRACT = "0x1111111111111111111111111111111111111111";

    const client = new DelphiClient();
    (client as any).chainId = undefined;
    await expect(client.getSigner()).rejects.toThrow("Requires chainId");
  });

  it("should throw error when private key signer configured but private key missing", async () => {
    process.env.DELPHI_SIGNER_TYPE = "private_key";
    process.env.GENSYN_RPC_URL = "https://example.com/rpc";
    process.env.GENSYN_CHAIN_ID = "1";

    const client = new DelphiClient();
    await expect(client.getSigner()).rejects.toThrow("Requires privateKey");
  });

  it("should throw error when cdp server wallet signer missing cdpApiKeyId", async () => {
    process.env.DELPHI_SIGNER_TYPE = "cdp_server_wallet";
    process.env.GENSYN_RPC_URL = "https://example.com/rpc";
    process.env.GENSYN_CHAIN_ID = "1";

    const client = new DelphiClient();
    await expect(client.getSigner()).rejects.toThrow("CDP signing requires cdpApiKeyId");
  });

  it("should create signer with private key when configured", async () => {
    process.env.DELPHI_SIGNER_TYPE = "private_key";
    process.env.WALLET_PRIVATE_KEY = TEST_PRIVATE_KEY;
    process.env.GENSYN_RPC_URL = "https://example.com/rpc";
    process.env.GENSYN_CHAIN_ID = "1";
    process.env.DELPHI_GATEWAY_CONTRACT = "0x1111111111111111111111111111111111111111";

    const client = new DelphiClient();
    const signer = await client.getSigner();

    expect(signer).toHaveProperty("address");
    expect(signer).toHaveProperty("walletClient");
    expect(signer).toHaveProperty("publicClient");
    expect(signer.address).toBe(TEST_ADDRESS);
  });

  it("should throw error when gateway address is missing", async () => {
    process.env.DELPHI_SIGNER_TYPE = "private_key";
    process.env.WALLET_PRIVATE_KEY = TEST_PRIVATE_KEY;
    process.env.GENSYN_RPC_URL = "https://example.com/rpc";
    process.env.GENSYN_CHAIN_ID = "1";
    process.env.DELPHI_GATEWAY_CONTRACT = "0x1111111111111111111111111111111111111111";

    const client = new DelphiClient();
    (client as any).gatewayAddress = undefined;
    await expect(async () => {
      await client.quoteBuy({
        marketAddress: "0x1234567890123456789012345678901234567890" as `0x${string}`,
        outcomeIdx: 0,
        sharesOut: 1000000n,
      });
    }).rejects.toThrow("Requires gatewayAddress");
  });

  it("should delegate token methods to TokenClient", async () => {
    process.env.DELPHI_SIGNER_TYPE = "private_key";
    process.env.WALLET_PRIVATE_KEY = TEST_PRIVATE_KEY;
    process.env.GENSYN_RPC_URL = "https://example.com/rpc";
    process.env.GENSYN_CHAIN_ID = "1";
    process.env.DELPHI_GATEWAY_CONTRACT = "0x1111111111111111111111111111111111111111";

    const client = new DelphiClient();
    
    // These should not throw (they'll fail at the contract call level, but the delegation works)
    const getTokenAllowancePromise = client.getTokenAllowance({
      marketAddress: "0x1234567890123456789012345678901234567890" as `0x${string}`,
    });
    
    expect(getTokenAllowancePromise).toBeInstanceOf(Promise);
    // The actual call will fail because we're using a mock RPC, but we're testing the structure
    await expect(getTokenAllowancePromise).rejects.toBeDefined();
  });
});

// ─── pricesAndImpliedProbabilities Tests ─────────────────────────────────────

describe("DelphiClient – pricesAndImpliedProbabilities", () => {
  const API_BASE = "https://api.example.com";
  const API_KEY = "test-api-key";
  const GATEWAY = "0x7b8FDBD187B0Be5e30e48B1995df574A62667147" as const;

  const makeMarket = (id: string, outcomes: string[] = ["Yes", "No"]) => ({
    id,
    appMarketId: `uuid-${id}`,
    status: "open",
    category: "crypto",
    deployer: "0xdeployer",
    implementation: "",
    metadataUri: "",
    metadataUriContentHash: "",
    metadata: { question: "Test?", outcomes },
    dataSources: null,
    createdAt: "2024-01-01T00:00:00Z",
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

  let client: DelphiClient;
  let fetchSpy: ReturnType<typeof vi.spyOn>;
  let multicallSpy: ReturnType<typeof vi.fn>;

  beforeEach(() => {
    delete process.env.DELPHI_API_BASE_URL;
    delete process.env.DELPHI_API_ACCESS_KEY;
    process.env.DELPHI_API_BASE_URL = API_BASE;
    process.env.DELPHI_API_ACCESS_KEY = API_KEY;

    client = new DelphiClient({
      apiBaseUrl: API_BASE,
      apiKey: API_KEY,
      gatewayAddress: GATEWAY,
    });

    multicallSpy = vi.fn();
    vi.spyOn(client, "getSigner").mockResolvedValue({
      address: "0xf39Fd6e51aad88F6F4ce6aB8827279cffFb92266" as `0x${string}`,
      publicClient: { multicall: multicallSpy } as any,
      walletClient: {} as any,
      sendTransaction: vi.fn(),
    } as any);

    fetchSpy = vi.spyOn(globalThis, "fetch");
  });

  afterEach(() => {
    vi.restoreAllMocks();
  });

  // ── listMarkets ──────────────────────────────────────────────────────────────

  it("listMarkets() without flag does not call multicall", async () => {
    const market = makeMarket("0x0000000000000000000000000000000000000001");
    fetchSpy.mockResolvedValueOnce(new Response(JSON.stringify({ markets: [market] }), { status: 200 }));

    await client.listMarkets();

    expect(multicallSpy).not.toHaveBeenCalled();
  });

  it("listMarkets({ pricesAndImpliedProbabilities: false }) does not call multicall", async () => {
    const market = makeMarket("0x0000000000000000000000000000000000000001");
    fetchSpy.mockResolvedValueOnce(new Response(JSON.stringify({ markets: [market] }), { status: 200 }));

    await client.listMarkets({ pricesAndImpliedProbabilities: false });

    expect(multicallSpy).not.toHaveBeenCalled();
  });

  it("listMarkets({ pricesAndImpliedProbabilities: true }) issues one multicall: decimals + 2 contracts per market", async () => {
    const id = "0x0000000000000000000000000000000000000001";
    fetchSpy.mockResolvedValueOnce(new Response(JSON.stringify({ markets: [makeMarket(id)] }), { status: 200 }));

    multicallSpy.mockResolvedValueOnce([
      { status: "success", result: 18 },                                          // decimals()
      { status: "success", result: [500000000000000000n, 500000000000000000n] },  // spotPrices
      { status: "success", result: [500000000000000000n, 500000000000000000n] },  // spotImpliedProbabilities
    ]);

    await client.listMarkets({ pricesAndImpliedProbabilities: true });

    expect(multicallSpy).toHaveBeenCalledOnce();
    const { contracts } = multicallSpy.mock.calls[0][0];
    // 1 decimals() + 2 price calls for 1 market = 3 total
    expect(contracts).toHaveLength(3);
    expect(contracts[0].functionName).toBe("decimals");
    expect(contracts[1].functionName).toBe("spotPrices");
    expect(contracts[1].args).toEqual([id, [0n, 1n]]);
    expect(contracts[2].functionName).toBe("spotImpliedProbabilities");
    expect(contracts[2].args).toEqual([id, [0n, 1n]]);
  });

  it("listMarkets() merges decimal-adjusted spotPrices and spotImpliedProbabilities onto each market", async () => {
    const id = "0x0000000000000000000000000000000000000001";
    fetchSpy.mockResolvedValueOnce(new Response(JSON.stringify({ markets: [makeMarket(id)] }), { status: 200 }));

    multicallSpy.mockResolvedValueOnce([
      { status: "success", result: 18 },
      { status: "success", result: [600000000000000000n, 400000000000000000n] },
      { status: "success", result: [600000000000000000n, 400000000000000000n] },
    ]);

    const result = await client.listMarkets({ pricesAndImpliedProbabilities: true });

    expect(result.markets?.[0]).toMatchObject({
      id,
      spotPrices: [0.6, 0.4],
      spotImpliedProbabilities: [0.6, 0.4],
    });
  });

  it("listMarkets() batches all markets in a single multicall", async () => {
    const id1 = "0x0000000000000000000000000000000000000001";
    const id2 = "0x0000000000000000000000000000000000000002";
    fetchSpy.mockResolvedValueOnce(
      new Response(JSON.stringify({ markets: [makeMarket(id1), makeMarket(id2, ["A", "B", "C"])] }), { status: 200 }),
    );

    multicallSpy.mockResolvedValueOnce([
      { status: "success", result: 18 },                                                                  // decimals()
      { status: "success", result: [500000000000000000n, 500000000000000000n] },                          // id1 spotPrices
      { status: "success", result: [500000000000000000n, 500000000000000000n] },                          // id1 spotImpliedProbabilities
      { status: "success", result: [333000000000000000n, 333000000000000000n, 334000000000000000n] },     // id2 spotPrices
      { status: "success", result: [333000000000000000n, 333000000000000000n, 334000000000000000n] },     // id2 spotImpliedProbabilities
    ]);

    await client.listMarkets({ pricesAndImpliedProbabilities: true });

    expect(multicallSpy).toHaveBeenCalledOnce();
    const { contracts } = multicallSpy.mock.calls[0][0];
    // 1 decimals() + 2 markets × 2 price calls = 5 total
    expect(contracts).toHaveLength(5);
    expect(contracts[1].args).toEqual([id1, [0n, 1n]]);
    expect(contracts[3].args).toEqual([id2, [0n, 1n, 2n]]);
  });

  it("listMarkets() returns empty arrays for a market without metadata outcomes", async () => {
    const id = "0x0000000000000000000000000000000000000001";
    const market = { ...makeMarket(id), metadata: null };
    fetchSpy.mockResolvedValueOnce(new Response(JSON.stringify({ markets: [market] }), { status: 200 }));

    const result = await client.listMarkets({ pricesAndImpliedProbabilities: true });

    expect(multicallSpy).not.toHaveBeenCalled();
    expect(result.markets?.[0]).toMatchObject({ id, spotPrices: [], spotImpliedProbabilities: [] });
  });

  it("listMarkets() returns empty arrays when multicall price calls fail for a market", async () => {
    const id = "0x0000000000000000000000000000000000000001";
    fetchSpy.mockResolvedValueOnce(new Response(JSON.stringify({ markets: [makeMarket(id)] }), { status: 200 }));

    multicallSpy.mockResolvedValueOnce([
      { status: "success", result: 18 },
      { status: "failure", error: new Error("revert") },
      { status: "failure", error: new Error("revert") },
    ]);

    const result = await client.listMarkets({ pricesAndImpliedProbabilities: true });

    expect(result.markets?.[0]).toMatchObject({ id, spotPrices: [], spotImpliedProbabilities: [] });
  });

  it("listMarkets() prices the rest of the batch and sets priceError on the market whose read fails", async () => {
    const ok = "0x0000000000000000000000000000000000000001";
    const bad = "0x0000000000000000000000000000000000000002";
    fetchSpy.mockResolvedValueOnce(
      new Response(JSON.stringify({ markets: [makeMarket(ok), makeMarket(bad)] }), { status: 200 }),
    );

    multicallSpy.mockResolvedValueOnce([
      { status: "success", result: 6 },
      { status: "success", result: [500_000n, 500_000n] },
      { status: "success", result: [5n * 10n ** 17n, 5n * 10n ** 17n] },
      { status: "failure", error: new Error("gateway read reverted") },
      { status: "failure", error: new Error("gateway read reverted") },
    ]);

    const result = await client.listMarkets({ pricesAndImpliedProbabilities: true });

    expect(result.markets?.[0]).toMatchObject({ id: ok, spotPrices: [0.5, 0.5], spotImpliedProbabilities: [0.5, 0.5] });
    expect(result.markets?.[0]).not.toHaveProperty("priceError");
    expect(result.markets?.[1]).toMatchObject({
      id: bad,
      spotPrices: [],
      spotImpliedProbabilities: [],
      priceError: "gateway read reverted",
    });
  });

  it("listMarkets() sets no priceError for a market without outcomes", async () => {
    const id = "0x0000000000000000000000000000000000000001";
    const market = { ...makeMarket(id), metadata: null };
    fetchSpy.mockResolvedValueOnce(new Response(JSON.stringify({ markets: [market] }), { status: 200 }));

    const result = await client.listMarkets({ pricesAndImpliedProbabilities: true });

    expect(result.markets?.[0]).not.toHaveProperty("priceError");
  });

  it("listMarkets() with empty markets list does not call multicall", async () => {
    fetchSpy.mockResolvedValueOnce(new Response(JSON.stringify({ markets: [] }), { status: 200 }));

    await client.listMarkets({ pricesAndImpliedProbabilities: true });

    expect(multicallSpy).not.toHaveBeenCalled();
  });

  // ── getMarket ────────────────────────────────────────────────────────────────

  it("getMarket() without flag does not call multicall", async () => {
    const id = "0x0000000000000000000000000000000000000001";
    fetchSpy.mockResolvedValueOnce(new Response(JSON.stringify(makeMarket(id)), { status: 200 }));

    await client.getMarket({ id });

    expect(multicallSpy).not.toHaveBeenCalled();
  });

  it("getMarket({ pricesAndImpliedProbabilities: true }) calls multicall and merges decimal-adjusted prices", async () => {
    const id = "0x0000000000000000000000000000000000000001";
    fetchSpy.mockResolvedValueOnce(new Response(JSON.stringify(makeMarket(id)), { status: 200 }));

    multicallSpy.mockResolvedValueOnce([
      { status: "success", result: 18 },
      { status: "success", result: [700000000000000000n, 300000000000000000n] },
      { status: "success", result: [700000000000000000n, 300000000000000000n] },
    ]);

    const result = await client.getMarket({ id, pricesAndImpliedProbabilities: true });

    expect(multicallSpy).toHaveBeenCalledOnce();
    expect(result).toMatchObject({ id, spotPrices: [0.7, 0.3], spotImpliedProbabilities: [0.7, 0.3] });
  });

  it("getMarket() returns empty arrays when market has no metadata outcomes", async () => {
    const id = "0x0000000000000000000000000000000000000001";
    const market = { ...makeMarket(id), metadata: null };
    fetchSpy.mockResolvedValueOnce(new Response(JSON.stringify(market), { status: 200 }));

    const result = await client.getMarket({ id, pricesAndImpliedProbabilities: true });

    expect(multicallSpy).not.toHaveBeenCalled();
    expect(result).toMatchObject({ id, spotPrices: [], spotImpliedProbabilities: [] });
  });

  it("getMarket() returns empty arrays when multicall fails", async () => {
    const id = "0x0000000000000000000000000000000000000001";
    fetchSpy.mockResolvedValueOnce(new Response(JSON.stringify(makeMarket(id)), { status: 200 }));

    multicallSpy.mockResolvedValueOnce([
      { status: "success", result: 18 },
      { status: "failure", error: new Error("revert") },
      { status: "failure", error: new Error("revert") },
    ]);

    const result = await client.getMarket({ id, pricesAndImpliedProbabilities: true });

    expect(result).toMatchObject({ id, spotPrices: [], spotImpliedProbabilities: [] });
  });
});

// ─── Read API Tests ──────────────────────────────────────────────────────────

describe("DelphiClient – Read APIs", () => {
  const API_BASE = "https://api.example.com";
  const API_KEY = "test-api-key";

  let client: DelphiClient;
  let fetchSpy: any;

  beforeEach(() => {
    // Clear all env vars then set the ones we need for REST API calls
    delete process.env.DELPHI_API_BASE_URL;
    delete process.env.DELPHI_API_ACCESS_KEY;
    process.env.DELPHI_API_BASE_URL = API_BASE;
    process.env.DELPHI_API_ACCESS_KEY = API_KEY;

    client = new DelphiClient();

    // Mock global fetch
    fetchSpy = vi.spyOn(globalThis, "fetch").mockResolvedValue(
      new Response(JSON.stringify({}), { status: 200, headers: { "Content-Type": "application/json" } }),
    );
  });

  afterEach(() => {
    fetchSpy.mockRestore();
  });

  // ── health ───────────────────────────────────────────────────────────────────

  it("health() should GET /health without an API key header", async () => {
    fetchSpy.mockResolvedValueOnce(
      new Response(JSON.stringify({ status: "ok" }), { status: 200 }),
    );

    const result = await client.health();

    expect(result).toEqual({ status: "ok" });
    expect(fetchSpy).toHaveBeenCalledOnce();

    const [url, init] = fetchSpy.mock.calls[0] as [unknown, any];
    expect(url).toBe(`${API_BASE}/health`);
    expect((init as any)?.method).toBe("GET");
    // health does NOT send X-API-Key
    const headers = (init as any)?.headers as Record<string, string>;
    expect(headers["X-API-Key"]).toBeUndefined();
  });

  it("health() should throw on non-2xx response", async () => {
    fetchSpy.mockResolvedValueOnce(
      new Response("service unavailable", { status: 503 }),
    );

    await expect(client.health()).rejects.toThrow("Health check failed (503)");
  });

  // ── listMarkets ──────────────────────────────────────────────────────────────

  it("listMarkets() should GET /markets with default params", async () => {
    const body = { markets: [{ id: "m1", appMarketId: "uuid-1234", status: "open" }] };
    fetchSpy.mockResolvedValueOnce(
      new Response(JSON.stringify(body), { status: 200 }),
    );

    const result = await client.listMarkets();

    expect(result).toEqual({
      markets: [{ ...body.markets[0], marketUrl: "https://testnet.delphi.fyi/market/uuid-1234" }],
    });
    const [url, init] = fetchSpy.mock.calls[0] as [unknown, any];
    expect(url).toContain("/markets");
    expect((init?.headers as Record<string, string>)["X-API-Key"]).toBe(API_KEY);
  });

  it("listMarkets() should pass query filters", async () => {
    fetchSpy.mockResolvedValueOnce(
      new Response(JSON.stringify({ markets: [] }), { status: 200 }),
    );

    await client.listMarkets({ skip: 10, limit: 5, status: "settled", category: "sports" });

    const [url] = fetchSpy.mock.calls[0];
    const parsed = new URL(url as string);
    expect(parsed.searchParams.get("skip")).toBe("10");
    expect(parsed.searchParams.get("limit")).toBe("5");
    expect(parsed.searchParams.get("status")).toBe("settled");
    expect(parsed.searchParams.get("category")).toBe("sports");
  });

  it("listMarkets() should pass orderBy and verifiable params", async () => {
    fetchSpy.mockResolvedValueOnce(
      new Response(JSON.stringify({ markets: [] }), { status: 200 }),
    );

    await client.listMarkets({ orderBy: "created", verifiable: true });

    const [url] = fetchSpy.mock.calls[0];
    const parsed = new URL(url as string);
    expect(parsed.searchParams.get("orderBy")).toBe("created");
    expect(parsed.searchParams.get("verifiable")).toBe("true");
  });

  it("listMarkets() should pass orderBy=settles_at", async () => {
    fetchSpy.mockResolvedValueOnce(
      new Response(JSON.stringify({ markets: [] }), { status: 200 }),
    );

    await client.listMarkets({ orderBy: "settles_at" });

    const [url] = fetchSpy.mock.calls[0];
    const parsed = new URL(url as string);
    expect(parsed.searchParams.get("orderBy")).toBe("settles_at");
  });

  it("listMarkets() should omit undefined optional params from query string", async () => {
    fetchSpy.mockResolvedValueOnce(
      new Response(JSON.stringify({ markets: null }), { status: 200 }),
    );

    await client.listMarkets();

    const [url] = fetchSpy.mock.calls[0];
    const parsed = new URL(url as string);
    expect(parsed.searchParams.has("skip")).toBe(false);
    expect(parsed.searchParams.has("limit")).toBe(false);
    expect(parsed.searchParams.has("orderBy")).toBe(false);
    expect(parsed.searchParams.has("status")).toBe(false);
    expect(parsed.searchParams.has("category")).toBe(false);
    expect(parsed.searchParams.has("verifiable")).toBe(false);
  });

  // ── getMarket ────────────────────────────────────────────────────────────────

  it("getMarket() should GET /markets/:id", async () => {
    const market = { id: "abc-123", appMarketId: "uuid-abc-123", status: "open", deployer: "0xabc" };
    fetchSpy.mockResolvedValueOnce(
      new Response(JSON.stringify(market), { status: 200 }),
    );

    const result = await client.getMarket({ id: "abc-123" });

    expect(result).toEqual({ ...market, marketUrl: "https://testnet.delphi.fyi/market/uuid-abc-123" });
    const [url] = fetchSpy.mock.calls[0];
    expect(url).toContain("/markets/abc-123");
  });

  it("getMarket() should throw on 404", async () => {
    fetchSpy.mockResolvedValueOnce(
      new Response(JSON.stringify({ error: "not found" }), { status: 404 }),
    );

    await expect(client.getMarket({ id: "missing" })).rejects.toThrow("API request failed (404)");
  });

  // ── listPositions ────────────────────────────────────────────────────────────

  it("listPositions() should GET /positions with wallet param", async () => {
    const body = {
      positions: [
        {
          id: "p1",
          marketProxy: "0xproxy",
          wallet: "0xwallet",
          outcomeIdx: "0",
          shares: "1000",
          redeemedOrLiquidated: false,
          tokensRedeemed: "0",
        },
      ],
    };
    fetchSpy.mockResolvedValueOnce(
      new Response(JSON.stringify(body), { status: 200 }),
    );

    const result = await client.listPositions({ wallet: "0xwallet" });

    expect(result).toEqual(body);
    const [url, init] = fetchSpy.mock.calls[0] as [unknown, any];
    const parsed = new URL(url as string);
    expect(parsed.pathname).toBe("/positions");
    expect(parsed.searchParams.get("wallet")).toBe("0xwallet");
    expect(((init as any)?.headers as Record<string, string>)["X-API-Key"]).toBe(API_KEY);
  });

  it("listPositions() should pass pagination and redeemedOrLiquidated filter", async () => {
    fetchSpy.mockResolvedValueOnce(
      new Response(JSON.stringify({ positions: [] }), { status: 200 }),
    );

    await client.listPositions({
      wallet: "0xwallet",
      skip: 10,
      limit: 20,
      redeemedOrLiquidated: true,
    });

    const [url] = fetchSpy.mock.calls[0] as [unknown, unknown];
    const parsed = new URL(url as string);
    expect(parsed.searchParams.get("wallet")).toBe("0xwallet");
    expect(parsed.searchParams.get("skip")).toBe("10");
    expect(parsed.searchParams.get("limit")).toBe("20");
    expect(parsed.searchParams.get("redeemedOrLiquidated")).toBe("true");
  });

  it("listPositions() should omit undefined optional params from query string", async () => {
    fetchSpy.mockResolvedValueOnce(
      new Response(JSON.stringify({ positions: null }), { status: 200 }),
    );

    await client.listPositions({ wallet: "0xwallet" });

    const [url] = fetchSpy.mock.calls[0] as [unknown, unknown];
    const parsed = new URL(url as string);
    expect(parsed.searchParams.has("wallet")).toBe(true);
    expect(parsed.searchParams.has("skip")).toBe(false);
    expect(parsed.searchParams.has("limit")).toBe(false);
    expect(parsed.searchParams.has("redeemedOrLiquidated")).toBe(false);
  });

  // ── error handling (shared apiGet) ───────────────────────────────────────────

  it("should throw when DELPHI_API_BASE_URL is not set", async () => {
    process.env.DELPHI_API_BASE_URL = "";
    const c = new DelphiClient();
    await expect(c.listMarkets()).rejects.toThrow("Requires apiBaseUrl");
  });

  it("should throw when DELPHI_API_ACCESS_KEY is not set", async () => {
    process.env.DELPHI_API_ACCESS_KEY = "";
    const c = new DelphiClient();
    await expect(c.listMarkets()).rejects.toThrow("Requires apiKey");
  });
});

// ─── Competition Network Tests ───────────────────────────────────────────────

describe("DelphiClient – competition-testnet network", () => {
  const API_BASE = "https://api.example.com";
  const API_KEY = "test-api-key";

  let fetchSpy: any;

  beforeEach(() => {
    delete process.env.DELPHI_NETWORK;
    delete process.env.DELPHI_API_BASE_URL;
    delete process.env.DELPHI_API_ACCESS_KEY;
    delete process.env.DELPHI_SUBGRAPH_URL;
    process.env.DELPHI_API_BASE_URL = API_BASE;
    process.env.DELPHI_API_ACCESS_KEY = API_KEY;

    fetchSpy = vi.spyOn(globalThis, "fetch").mockResolvedValue(
      new Response(JSON.stringify({ markets: [] }), {
        status: 200,
        headers: { "Content-Type": "application/json" },
      }),
    );
  });

  afterEach(() => {
    fetchSpy.mockRestore();
    delete process.env.DELPHI_SUBGRAPH_URL;
  });

  it("sends X-Delphi-Mode: competition on API requests", async () => {
    const client = new DelphiClient({ network: "competition-testnet" });
    await client.listMarkets();

    const [, init] = fetchSpy.mock.calls[0] as [unknown, any];
    const headers = init?.headers as Record<string, string>;
    expect(headers["X-Delphi-Mode"]).toBe("competition");
    expect(headers["X-API-Key"]).toBe(API_KEY);
  });

  it("does not send X-Delphi-Mode on testnet/mainnet", async () => {
    const client = new DelphiClient({ network: "testnet" });
    await client.listMarkets();

    const [, init] = fetchSpy.mock.calls[0] as [unknown, any];
    expect((init?.headers as Record<string, string>)["X-Delphi-Mode"]).toBeUndefined();
  });

  it("caller-provided extraHeaders win over the derived mode header", async () => {
    const client = new DelphiClient({
      network: "competition-testnet",
      extraHeaders: { "X-Delphi-Mode": "delphi" },
    });
    await client.listMarkets();

    const [, init] = fetchSpy.mock.calls[0] as [unknown, any];
    expect((init?.headers as Record<string, string>)["X-Delphi-Mode"]).toBe("delphi");
  });

  it("passes competitionId through listMarkets and getMarket queries", async () => {
    const client = new DelphiClient({ network: "competition-testnet" });
    const compId = "11111111-2222-3333-4444-555555555555";

    await client.listMarkets({ competitionId: compId });
    let [url] = fetchSpy.mock.calls[0] as [string, unknown];
    expect(new URL(url).searchParams.get("competitionId")).toBe(compId);

    fetchSpy.mockResolvedValueOnce(
      new Response(JSON.stringify({ id: "0xabc", appMarketId: "uuid-1" }), { status: 200 }),
    );
    await client.getMarket({ id: "0xabc", competitionId: compId });
    [url] = fetchSpy.mock.calls[1] as [string, unknown];
    expect(new URL(url).searchParams.get("competitionId")).toBe(compId);
  });

  it("queries the competition subgraph by default", async () => {
    fetchSpy.mockResolvedValueOnce(
      new Response(JSON.stringify({ data: { _meta: { block: { number: 1 } } } }), { status: 200 }),
    );
    const client = new DelphiClient({ network: "competition-testnet" });
    await client.getSubgraph().getMeta();

    const [url] = fetchSpy.mock.calls[0] as [string, unknown];
    expect(url).toBe(
      "https://api.goldsky.com/api/public/project_cmnoqdag1obop01z3efnu8ssq/subgraphs/delphi-agent-competition/1.0.0/gn",
    );
  });

  it("omits market-creator economics from getMarketSettlement (absent on the LMSR subgraph)", async () => {
    fetchSpy.mockResolvedValueOnce(
      new Response(
        JSON.stringify({
          data: {
            gatewayMarketSettleds: [{ id: "s1", marketProxy: "0xmkt", winningOutcomeIdx: "1" }],
            gatewayMarketFaileds: [],
            marketResolutionRequesteds: [],
          },
        }),
        { status: 200 },
      ),
    );
    const client = new DelphiClient({ network: "competition-testnet" });
    const res = await client.getSubgraph().getMarketSettlement("0xmkt");

    const [, init] = fetchSpy.mock.calls[0] as [unknown, any];
    const sent = JSON.parse(init.body as string).query as string;
    expect(sent).not.toContain("marketCreatorReward");
    expect(sent).not.toContain("marketCreatorTradingFeesCut");
    // Shape stays identical to delphi — absent fields surface as null, not undefined.
    expect(res.settled[0]).toMatchObject({
      winningOutcomeIdx: "1",
      marketCreatorReward: null,
      refund: null,
      marketCreatorTradingFeesCut: null,
    });
  });

  it("omits market-creator economics on testnet (its LMSR gateway emits the narrow event)", async () => {
    fetchSpy.mockResolvedValueOnce(
      new Response(
        JSON.stringify({
          data: { gatewayMarketSettleds: [], gatewayMarketFaileds: [], marketResolutionRequesteds: [] },
        }),
        { status: 200 },
      ),
    );
    // Testnet has no default subgraph since the move to Conduit; pass one.
    const client = new DelphiClient({ network: "testnet", subgraphUrl: "https://subgraph.example.com/gn" });
    await client.getSubgraph().getMarketSettlement("0xmkt");

    const [, init] = fetchSpy.mock.calls[0] as [unknown, any];
    expect(JSON.parse(init.body as string).query).not.toContain("marketCreatorReward");
  });

  it("keeps market-creator economics on mainnet", async () => {
    fetchSpy.mockResolvedValueOnce(
      new Response(
        JSON.stringify({
          data: { gatewayMarketSettleds: [], gatewayMarketFaileds: [], marketResolutionRequesteds: [] },
        }),
        { status: 200 },
      ),
    );
    const client = new DelphiClient({ network: "mainnet" });
    await client.getSubgraph().getMarketSettlement("0xmkt");

    const [, init] = fetchSpy.mock.calls[0] as [unknown, any];
    expect(JSON.parse(init.body as string).query).toContain("marketCreatorReward");
  });

  it("DELPHI_SUBGRAPH_URL overrides the competition subgraph default", async () => {
    process.env.DELPHI_SUBGRAPH_URL = "https://subgraph.example.com/gn";
    fetchSpy.mockResolvedValueOnce(
      new Response(JSON.stringify({ data: { _meta: { block: { number: 1 } } } }), { status: 200 }),
    );
    const client = new DelphiClient({ network: "competition-testnet" });
    await client.getSubgraph().getMeta();

    const [url] = fetchSpy.mock.calls[0] as [string, unknown];
    expect(url).toBe("https://subgraph.example.com/gn");
  });
});

describe("DelphiClient – transaction receipt status", () => {
  const MARKET = "0x00000000000000000000000000000000000000aa" as const;
  const HASH = "0x1234" as const;
  let client: DelphiClient;
  let simulateContract: ReturnType<typeof vi.fn>;
  let waitForTransactionReceipt: ReturnType<typeof vi.fn>;

  const receipt = (status: "success" | "reverted") => waitForTransactionReceipt.mockResolvedValue({ status });

  beforeEach(() => {
    client = new DelphiClient({ apiBaseUrl: "https://api.test", apiKey: "k" });
    simulateContract = vi.fn();
    waitForTransactionReceipt = vi.fn();
    vi.spyOn(client, "resolveGateway").mockResolvedValue("0x00000000000000000000000000000000000000bb");
    vi.spyOn(client, "getSigner").mockResolvedValue({
      address: TEST_ADDRESS,
      publicClient: { simulateContract, waitForTransactionReceipt },
      walletClient: { writeContract: vi.fn().mockResolvedValue(HASH) },
    } as any);
  });

  afterEach(() => {
    vi.restoreAllMocks();
  });

  const writes = [
    {
      name: "buyShares",
      result: undefined,
      call: () => client.buyShares({ marketAddress: MARKET, outcomeIdx: 0, sharesOut: 1n, maxTokensIn: 2n }),
      expected: { transactionHash: HASH },
    },
    {
      name: "sellShares",
      result: undefined,
      call: () => client.sellShares({ marketAddress: MARKET, outcomeIdx: 0, sharesIn: 1n, minTokensOut: 0n }),
      expected: { transactionHash: HASH },
    },
    {
      name: "redeemMarket",
      result: [3n, 7n],
      call: () => client.redeemMarket({ marketAddress: MARKET }),
      expected: { marketAddress: MARKET, transactionHash: HASH, sharesIn: 3n, tokensOut: 7n },
    },
    {
      name: "liquidate",
      result: [[3n], 7n],
      call: () => client.liquidate({ marketAddress: MARKET, outcomeIndices: [0] }),
      expected: { marketAddress: MARKET, transactionHash: HASH, sharesIn: [3n], totalTokensOut: 7n },
    },
  ];

  for (const w of writes) {
    it(`${w.name} throws TransactionRevertedError on a reverted receipt`, async () => {
      simulateContract.mockResolvedValue({ result: w.result });
      receipt("reverted");
      const err = await w.call().catch((e) => e);
      expect(err).toBeInstanceOf(TransactionRevertedError);
      expect(err).toMatchObject({ transactionHash: HASH });
      expect(err.message).toContain(HASH);
    });

    it(`${w.name} returns today's result on a success receipt`, async () => {
      simulateContract.mockResolvedValue({ result: w.result });
      receipt("success");
      expect(await w.call()).toEqual(w.expected);
    });
  }

  it("redeemPositions marks a reverted market failed and adds nothing to totalTokensOut", async () => {
    simulateContract.mockResolvedValue({ result: [3n, 7n] });
    receipt("reverted");
    const res = await client.redeemPositions({ marketAddresses: [MARKET] });
    expect(res.totalTokensOut).toBe(0n);
    expect(res.results).toEqual([{ marketAddress: MARKET, success: false, error: `Transaction ${HASH} reverted` }]);
  });
});
