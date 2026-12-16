// Minimal evidence-mining agent: lists the markets that take evidence (EvidenceClient.listMarkets),
// submits 1 dated fact with a source, and polls the result. It accepts the evidence terms only when you set ACCEPT_TERMS=<version>. Run: see README.md in this folder.
import { pathToFileURL } from "node:url";
import { EvidenceClient, type EvidenceMarket, type Submission } from "../../src/index.js";

/** A market from `listMarkets()`. */
export type MarketCard = EvidenceMarket;

export interface Fact {
  /** The date the fact is true on, e.g. `2026-11-16`. */
  date: string;
  text: string;
  /** A link to the source of the fact. */
  source: string;
}

/** Markets still before their evidence cutoff. */
export const pickMarkets = (markets: MarketCard[], now = Date.now()): MarketCard[] =>
  markets.filter((m) => Date.parse(m.evidenceCutoffAt) > now);

/**
 * Replace this with your research. The default reads 1 fact from the environment
 * (`FACT`, `FACT_SOURCE`, optional `FACT_DATE`, default today) and uses it only
 * for the market at `MARKET_ADDRESS`. A fact is never sent to a market it was not chosen for.
 */
export async function findFact(market: MarketCard, env = process.env): Promise<Fact | null> {
  if (!env.FACT || !env.FACT_SOURCE || !env.MARKET_ADDRESS) return null;
  if (env.MARKET_ADDRESS.toLowerCase() !== market.address.toLowerCase()) return null;
  return { date: env.FACT_DATE ?? new Date().toISOString().slice(0, 10), text: env.FACT, source: env.FACT_SOURCE };
}

export async function run(opts: {
  client: EvidenceClient;
  /** The terms version the person who runs the agent accepts (`ACCEPT_TERMS`). Without it the agent never accepts terms. */
  acceptTerms?: string;
  findFact?: (m: MarketCard) => Promise<Fact | null>;
  log?: (...a: unknown[]) => void;
}): Promise<Submission | null> {
  const { client, log = console.log, findFact: find = (m) => findFact(m) } = opts;
  const all: MarketCard[] = [];
  let cursor: string | undefined;
  do {
    const { data } = await client.listMarkets({ cursor });
    all.push(...data.items);
    cursor = data.nextCursor ?? undefined;
  } while (cursor);
  const picked = pickMarkets(all);
  log(`${picked.length} market(s) take evidence`);
  let termsOk = false;

  for (const m of picked) {
    const fact = await find(m);
    if (!fact) continue;
    if (!termsOk) {
      // Read the terms once; accept them only for the exact version the person who runs the agent chose.
      const { data: terms } = await client.getTerms();
      if (terms.acceptedAt === null) {
        if (opts.acceptTerms !== terms.version) {
          log(`would submit to ${m.address} (${m.question}): read the evidence terms at ${terms.url}, then set ACCEPT_TERMS=${terms.version} to accept them and submit`);
          return null;
        }
        await client.acceptTerms(terms.version);
        log(`accepted the evidence terms ${terms.version}`);
      }
      termsOk = true;
    }
    const { data: entry } = await client.getEntryState(m.address);
    if (!entry.canSubmit) {
      log(`skip ${m.address}: ${entry.reason ?? "cannot submit"}`);
      continue;
    }
    const { data } = await client.submitEvidence({
      note: `As of ${fact.date}: ${fact.text}`,
      links: [fact.source],
      marketAddress: m.address,
    });
    log(`submitted ${data.id} to ${m.address} (${data.status})`);
    // A saved rejection comes back at once; anything else is polled until it is final.
    const result = data.status === "rejected" ? data : (await client.waitForSubmission(data.id)).data;
    log(`result: ${result.status}`, JSON.stringify(result.markets));
    return result;
  }
  const addr = opts.findFact ? undefined : process.env.MARKET_ADDRESS;
  if (addr && !picked.some((m) => m.address.toLowerCase() === addr.toLowerCase())) {
    log(`MARKET_ADDRESS ${addr} is not among the picked markets (not listed, or past its evidence cutoff)`);
  } else {
    log("no fact to submit: set FACT, FACT_SOURCE and MARKET_ADDRESS, or replace findFact()");
  }
  return null;
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const need = (k: string) => process.env[k] || (console.error(`${k} is required`), process.exit(1));
  run({
    client: new EvidenceClient({
      baseUrl: need("DELPHI_API_URL"),
      // DELPHI_API_ACCESS_KEY is the SDK-wide name (DelphiClient); DELPHI_API_KEY still works.
      apiKey: process.env.DELPHI_API_ACCESS_KEY || process.env.DELPHI_API_KEY || need("DELPHI_API_ACCESS_KEY"),
      agentId: process.env.AGENT_ID ?? "evidence-starter",
      agentHarness: "gensyn-delphi-sdk/examples/evidence-starter",
      agentModel: process.env.AGENT_MODEL,
    }),
    acceptTerms: process.env.ACCEPT_TERMS || undefined,
  }).catch((e) => {
    console.error(e);
    process.exit(1);
  });
}
