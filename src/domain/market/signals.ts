import { z } from "zod";
import { collectStatements } from "../schemas/agents";

/**
 * M14b market & competitive loop. A signal is something observed in the market
 * — a competitor release or message, a pricing change, customer or sales
 * feedback, a trend, an analyst report — with a verbatim excerpt that is stored
 * as a source, so every insight built on it can be checked (gate G4) and traced
 * (gate G20). Signals from the watcher (M16b) are PROPOSALS until a person
 * confirms them. On confirmation the impact is computed here, deterministically:
 * which assets cite evidence about the competitor or name it, and which approved
 * competitor evidence should be re-checked.
 */

export const MarketSignalKind = z.enum([
  "competitor_release",
  "competitor_messaging",
  "competitor_pricing",
  "customer_feedback",
  "sales_feedback",
  "market_trend",
  "analyst_report",
]);
export type MarketSignalKind = z.infer<typeof MarketSignalKind>;

export const SIGNAL_KIND_LABEL: Record<MarketSignalKind, string> = {
  competitor_release: "Competitor release",
  competitor_messaging: "Competitor messaging",
  competitor_pricing: "Competitor pricing",
  customer_feedback: "Customer feedback",
  sales_feedback: "Sales feedback",
  market_trend: "Market trend",
  analyst_report: "Analyst report",
};

const COMPETITOR_KINDS = new Set<MarketSignalKind>(["competitor_release", "competitor_messaging", "competitor_pricing"]);
export const needsCompetitor = (k: MarketSignalKind) => COMPETITOR_KINDS.has(k);

const Id = z.string().trim().min(1).max(64);
const IsoDate = z
  .string()
  .trim()
  .regex(/^\d{4}-\d{2}-\d{2}$/, "Use YYYY-MM-DD")
  .refine((d) => !Number.isNaN(Date.parse(`${d}T00:00:00Z`)) && new Date(`${d}T00:00:00Z`).toISOString().startsWith(d), "Invalid date");
const optional = <T extends z.ZodType>(t: T) => z.preprocess((v) => (v === "" || v === null ? undefined : v), t.optional());
const HttpsUrl = z
  .string()
  .trim()
  .max(500)
  .url()
  .refine((u) => u.startsWith("https://"), "Use an https:// URL");

/** Strict: unknown keys are rejected; the competitor id is resolved via tenantDb (404 on a miss). */
export const RecordSignalInput = z
  .strictObject({
    kind: MarketSignalKind,
    competitorId: optional(Id),
    title: z.string().trim().min(5).max(160),
    summary: z.string().trim().min(10).max(1000),
    /** Verbatim text as observed (page text, release note, feedback quote) — stored as the source. */
    excerpt: z.string().trim().min(20).max(4000),
    sourceUrl: optional(HttpsUrl),
    observedOn: IsoDate,
  })
  .refine((s) => !needsCompetitor(s.kind) || !!s.competitorId, { message: "A competitor signal needs the competitor", path: ["competitorId"] });
export type RecordSignalInput = z.infer<typeof RecordSignalInput>;

export const DecideSignalInput = z.strictObject({ signalId: Id, decision: z.enum(["confirm", "dismiss"]) });

export const AddWatchInput = z.strictObject({
  competitorId: Id,
  url: HttpsUrl,
  label: z.string().trim().min(3).max(120),
});

export interface ImpactAsset {
  assetId: string;
  title: string;
  state: string;
  versions: { versionId: string; content: unknown }[];
}
export type SignalImpactReason = "cites_competitor_evidence" | "names_competitor";
export const SIGNAL_IMPACT_REASON_LABEL: Record<SignalImpactReason, string> = {
  cites_competitor_evidence: "cites evidence about the competitor",
  names_competitor: "names the competitor",
};
export interface SignalImpact {
  competitorId: string | null;
  affectedAssets: { assetId: string; title: string; state: string; reasons: SignalImpactReason[] }[];
  /** Approved evidence about the competitor that the signal may have outdated. */
  evidenceToRecheck: string[];
}

const escapeRe = (s: string) => s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");

/** Deterministic impact of a confirmed signal; empty for signals without a competitor. */
export function analyseSignalImpact(input: {
  competitor: { id: string; name: string } | null;
  competitorEvidence: readonly { id: string; competitorId: string; state: string }[];
  assets: readonly ImpactAsset[];
}): SignalImpact {
  if (!input.competitor) return { competitorId: null, affectedAssets: [], evidenceToRecheck: [] };
  const c = input.competitor;
  const evidenceIds = new Set(input.competitorEvidence.filter((e) => e.competitorId === c.id).map((e) => e.id));
  const nameRe = new RegExp(`(^|[^\\p{L}\\p{N}])${escapeRe(c.name)}($|[^\\p{L}\\p{N}])`, "iu");
  const affectedAssets = input.assets
    .map((a) => {
      const reasons = new Set<SignalImpactReason>();
      for (const v of a.versions) {
        for (const { s } of collectStatements(v.content)) {
          if (s.competitorEvidenceIds.some((id) => evidenceIds.has(id))) reasons.add("cites_competitor_evidence");
          if (nameRe.test(s.text)) reasons.add("names_competitor");
        }
      }
      return { assetId: a.assetId, title: a.title, state: a.state, reasons: [...reasons].sort() };
    })
    .filter((a) => a.reasons.length > 0);
  return {
    competitorId: c.id,
    affectedAssets,
    evidenceToRecheck: input.competitorEvidence.filter((e) => e.competitorId === c.id && e.state === "approved").map((e) => e.id).sort(),
  };
}

// ── M16b watcher helpers ────────────────────────────────────────────────────

/** Visible text of an HTML page, normalised line by line (no scripts, styles or tags). */
export function pageText(html: string): string {
  return html
    .replace(/<(script|style|noscript|svg|template)[\s\S]*?<\/\1>/gi, " ")
    .replace(/<!--[\s\S]*?-->/g, " ")
    .replace(/<\/(p|div|li|h[1-6]|section|article|tr|br|header|footer)>|<br\s*\/?>/gi, "\n")
    .replace(/<[^>]+>/g, " ")
    .replace(/&nbsp;/g, " ")
    .replace(/&amp;/g, "&")
    .replace(/&lt;/g, "<")
    .replace(/&gt;/g, ">")
    .replace(/&quot;/g, '"')
    .replace(/&#39;/g, "'")
    .split("\n")
    .map((l) => l.replace(/\s+/g, " ").trim())
    .filter((l) => l.length > 0)
    .join("\n");
}

/** Lines that are new in `next` compared with `previous` (order kept), capped. */
export function addedLines(previous: string, next: string, max = 20): string[] {
  const before = new Set(previous.split("\n"));
  return next
    .split("\n")
    .filter((l) => !before.has(l) && l.length >= 12)
    .slice(0, max);
}

/**
 * The watcher only fetches pages on the competitor's own website (same host or a
 * subdomain), over https. This is the allow-list: no internal hosts, no IPs.
 */
export function watchAllowed(url: string, competitorWebsite: string | null): boolean {
  if (!competitorWebsite) return false;
  try {
    const u = new URL(url);
    const site = new URL(competitorWebsite.startsWith("http") ? competitorWebsite : `https://${competitorWebsite}`);
    if (u.protocol !== "https:" || u.username || u.password || u.port) return false;
    if (/^\d+(\.\d+){3}$/.test(u.hostname) || u.hostname.includes(":") || u.hostname === "localhost") return false;
    const host = u.hostname.toLowerCase();
    const allowed = site.hostname.toLowerCase().replace(/^www\./, "");
    return host === allowed || host.endsWith(`.${allowed}`);
  } catch {
    return false;
  }
}
