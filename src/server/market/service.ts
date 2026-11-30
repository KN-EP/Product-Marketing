import { createHash } from "node:crypto";
import { hasRole, type Actor } from "../../domain/actor";
import {
  AddWatchInput,
  DecideSignalInput,
  RecordSignalInput,
  addedLines,
  analyseSignalImpact,
  pageText,
  watchAllowed,
  type SignalImpact,
} from "../../domain/market/signals";
import { containsContactData } from "../../domain/research/win-loss";
import type { Db } from "../db/client";
import { tenantDb, withTenantTx } from "../db/tenant-scope";
import { HttpError } from "../errors";

const sha256 = (s: string) => createHash("sha256").update(s).digest("hex");
const day = (d: string) => new Date(`${d}T00:00:00Z`);

function parse<T>(schema: { safeParse(v: unknown): { success: true; data: T } | { success: false; error: { issues: { path: PropertyKey[]; message: string }[] } } }, raw: unknown, what: string): T {
  const r = schema.safeParse(raw);
  if (!r.success) throw new HttpError(400, "invalid_input", `Invalid ${what}.`, r.error.issues.map((i) => ({ path: i.path.join("."), message: i.message })));
  return r.data;
}

type Tdb = ReturnType<typeof tenantDb>;

async function impactFor(t: Tdb, competitorId: string | null): Promise<SignalImpact> {
  if (!competitorId) return analyseSignalImpact({ competitor: null, competitorEvidence: [], assets: [] });
  const [competitor, competitorEvidence, assets] = await Promise.all([t.market.getCompetitor(competitorId), t.market.competitorEvidence(), t.assets.listForImpact()]);
  return analyseSignalImpact({ competitor, competitorEvidence, assets });
}

/**
 * Records a market signal a person observed (M14b). Editors only. In ONE
 * transaction: the excerpt is stored as a source (public page or internal
 * feedback), the signal is stored as confirmed and its impact is computed.
 * Feedback excerpts must not contain contact data. Audited with counts only.
 */
export async function recordMarketSignal(actor: Actor, db: Db, raw: unknown, now: Date = new Date()): Promise<{ signalId: string; impact: SignalImpact }> {
  if (!hasRole(actor, "editor")) throw new HttpError(403, "forbidden", "Editor role required.");
  const s = parse(RecordSignalInput, raw, "market signal");
  if (containsContactData(s.excerpt) || containsContactData(s.summary)) {
    throw new HttpError(400, "contact_data", "Remove names, e-mail addresses and phone numbers from the excerpt and summary — pseudonymise feedback.");
  }
  return withTenantTx(actor, db, async (t) => {
    const competitor = s.competitorId ? await t.market.getCompetitor(s.competitorId) : null;
    const isWeb = !!s.sourceUrl;
    const { id: sourceId } = await t.sources.createSignalSource({
      kind: isWeb ? "public_web" : "interview",
      title: `Signal: ${s.title}`,
      url: s.sourceUrl ?? null,
      publisher: competitor?.name ?? null,
      content: s.excerpt,
      contentHash: sha256(s.excerpt),
      retrievedAt: now,
    });
    const impact = await impactFor(t, competitor?.id ?? null);
    const { id } = await t.market.createSignal({
      kind: s.kind,
      status: "confirmed",
      competitorId: competitor?.id ?? null,
      title: s.title,
      summary: s.summary,
      observedOn: day(s.observedOn),
      sourceId,
      impact,
      recordedById: actor.userId,
    });
    await t.audit.record({
      actorId: actor.userId,
      action: "market.signal_recorded",
      entityType: "MarketSignal",
      entityId: id,
      metadata: { kind: s.kind, competitorId: competitor?.id ?? null, affectedAssets: impact.affectedAssets.length, sourceId },
    });
    return { signalId: id, impact };
  });
}

/** Confirms or dismisses a PROPOSED signal from the watcher (editors). Confirmation computes the impact. */
export async function decideMarketSignal(actor: Actor, db: Db, raw: unknown, now: Date = new Date()): Promise<{ signalId: string; status: "confirmed" | "dismissed" }> {
  if (actor.kind !== "human" || !actor.userId || !hasRole(actor, "editor")) throw new HttpError(403, "forbidden", "A person with the editor role must confirm signals.");
  const d = parse(DecideSignalInput, raw, "decision");
  return withTenantTx(actor, db, async (t) => {
    const sig = await t.market.getSignal(d.signalId);
    if (sig.status !== "proposed") throw new HttpError(409, "already_decided", "Only a proposed signal can be confirmed or dismissed.");
    const status = d.decision === "confirm" ? "confirmed" : "dismissed";
    const impact = status === "confirmed" ? await impactFor(t, sig.competitorId) : null;
    await t.market.decideSignal(sig.id, { status, impact, decidedById: actor.userId!, at: now });
    await t.audit.record({
      actorId: actor.userId,
      action: `market.signal_${status}`,
      entityType: "MarketSignal",
      entityId: sig.id,
      metadata: { affectedAssets: impact?.affectedAssets.length ?? 0 },
    });
    return { signalId: sig.id, status };
  });
}

/** Adds an allow-listed competitor page to watch (editors). The host must be the competitor's own website. */
export async function addCompetitorWatch(actor: Actor, db: Db, raw: unknown): Promise<{ watchId: string }> {
  if (!hasRole(actor, "editor")) throw new HttpError(403, "forbidden", "Editor role required.");
  const w = parse(AddWatchInput, raw, "watch");
  return withTenantTx(actor, db, async (t) => {
    const competitor = await t.market.getCompetitor(w.competitorId);
    if (!watchAllowed(w.url, competitor.website)) {
      throw new HttpError(400, "not_allowed", "Only https pages on the competitor's own website can be watched. Set the competitor's website first.");
    }
    const exists = (await t.market.listWatches()).some((x) => x.url === w.url);
    if (exists) throw new HttpError(409, "duplicate", "This page is already watched.");
    const { id } = await t.market.createWatch({ competitorId: competitor.id, url: w.url, label: w.label });
    await t.audit.record({ actorId: actor.userId, action: "market.watch_added", entityType: "CompetitorWatch", entityId: id, metadata: { competitorId: competitor.id } });
    return { watchId: id };
  });
}

/** Fetches one page; injected so tests (and the demo) never touch the network. */
export type PageFetcher = (url: string) => Promise<{ status: number; contentType: string; body: string }>;

export const MAX_PAGE_BYTES = 1_000_000;
const MAX_STORED_TEXT = 100_000;

/** Default fetcher: no redirects to other hosts, 10 s timeout, 1 MB cap, HTML/text only. */
export const httpFetcher: PageFetcher = async (url) => {
  const res = await fetch(url, { redirect: "manual", signal: AbortSignal.timeout(10_000), headers: { "user-agent": "ExtendPartner-PM-Street-Watcher/1.0 (+https://productmarketing.extendpartner.com)" } });
  const contentType = res.headers.get("content-type") ?? "";
  const reader = res.body?.getReader();
  let size = 0;
  const chunks: Uint8Array[] = [];
  if (reader) {
    for (;;) {
      const { done, value } = await reader.read();
      if (done) break;
      size += value.byteLength;
      if (size > MAX_PAGE_BYTES) {
        await reader.cancel();
        throw new Error("page too large");
      }
      chunks.push(value);
    }
  }
  return { status: res.status, contentType, body: Buffer.concat(chunks).toString("utf8") };
};

export interface WatchCheckResult {
  watchId: string;
  outcome: "baseline" | "unchanged" | "changed" | "error" | "skipped";
  signalId?: string;
  error?: string;
}

/**
 * M16b: checks the tenant's active watches. The first check stores a baseline;
 * a later change creates a PROPOSED signal with the new lines as its excerpt —
 * a person confirms or dismisses it. Nothing else changes automatically.
 * Runs as a system actor (scheduled) or a person (button).
 */
export async function checkCompetitorWatches(actor: Actor, db: Db, fetcher: PageFetcher = httpFetcher, now: Date = new Date()): Promise<WatchCheckResult[]> {
  if (actor.kind === "human" && !hasRole(actor, "editor")) throw new HttpError(403, "forbidden", "Editor role required.");
  const watches = await tenantDb(actor, db).market.listWatches();
  const results: WatchCheckResult[] = [];
  for (const w of watches.filter((x) => x.active)) {
    if (!watchAllowed(w.url, w.competitor.website)) {
      await tenantDb(actor, db).market.recordCheck(w.id, { lastCheckedAt: now, lastError: "not allowed: the page is not on the competitor's website" });
      results.push({ watchId: w.id, outcome: "skipped", error: "not_allowed" });
      continue;
    }
    let text: string;
    try {
      const page = await fetcher(w.url);
      if (page.status !== 200) throw new Error(`HTTP ${page.status}`);
      if (!/text\/html|text\/plain/i.test(page.contentType)) throw new Error(`unsupported content type ${page.contentType || "unknown"}`);
      text = pageText(page.body).slice(0, MAX_STORED_TEXT);
    } catch (e) {
      const msg = e instanceof Error ? e.message.slice(0, 200) : "fetch failed";
      await tenantDb(actor, db).market.recordCheck(w.id, { lastCheckedAt: now, lastError: msg });
      results.push({ watchId: w.id, outcome: "error", error: msg });
      continue;
    }
    const hash = sha256(text);
    if (!w.lastHash) {
      await tenantDb(actor, db).market.recordCheck(w.id, { lastHash: hash, lastText: text, lastCheckedAt: now, lastError: null });
      results.push({ watchId: w.id, outcome: "baseline" });
      continue;
    }
    if (hash === w.lastHash) {
      await tenantDb(actor, db).market.recordCheck(w.id, { lastCheckedAt: now, lastError: null });
      results.push({ watchId: w.id, outcome: "unchanged" });
      continue;
    }
    const added = addedLines(w.lastText ?? "", text);
    const excerpt = (added.length ? added.join("\n") : text.slice(0, 1500)).slice(0, 4000);
    const signalId = await withTenantTx(actor, db, async (t) => {
      const { id: sourceId } = await t.sources.createSignalSource({
        kind: "public_web",
        title: `Watched page changed: ${w.label}`,
        url: w.url,
        publisher: w.competitor.name,
        content: text,
        contentHash: hash,
        retrievedAt: now,
      });
      const { id } = await t.market.createSignal({
        kind: "competitor_messaging",
        status: "proposed",
        competitorId: w.competitor.id,
        title: `${w.competitor.name}: "${w.label}" changed`.slice(0, 160),
        summary: `The watched page changed on ${now.toISOString().slice(0, 10)}. New lines (first ${Math.min(added.length, 20)}): ${excerpt.slice(0, 600)}`.slice(0, 1000),
        observedOn: new Date(`${now.toISOString().slice(0, 10)}T00:00:00Z`),
        sourceId,
        watchId: w.id,
        recordedById: null,
      });
      await t.market.recordCheck(w.id, { lastHash: hash, lastText: text, lastCheckedAt: now, lastChangedAt: now, lastError: null });
      await t.audit.record({ actorId: actor.userId, action: "market.signal_proposed", entityType: "MarketSignal", entityId: id, metadata: { watchId: w.id, addedLines: added.length } });
      return id;
    });
    results.push({ watchId: w.id, outcome: "changed", signalId });
  }
  return results;
}
