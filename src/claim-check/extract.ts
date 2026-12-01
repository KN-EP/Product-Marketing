import type { AdField } from "../domain/schemas/enablement";
import type { StatementKind } from "../domain/schemas/common";
import { containsFigure } from "../domain/quality-gates/enablement-gates";
import { statementSignals, type StatementSignals } from "../domain/quality-gates/gates";
import { bestExcerpt, sentences, type BuyerSource } from "./evidence";
import type { Channel, ClaimCheckRequest } from "./input";

/**
 * M20 Claim-Check, stage 1 — extraction (rule-based, deterministic).
 *
 * Splits the copy into statements with their original wording, decides which are
 * assertions a reader takes as fact (figures, promises, comparisons, regulatory
 * or capability statements), and finds the best supporting sentence in each of
 * the buyer's sources. No model is involved: the same input gives the same
 * statements, which keeps the result reproducible and the price per job low.
 */

export const MAX_STATEMENTS = 120;
/** Assertions the buyer is asked to confirm (MIP-003 awaiting_input); the rest count as not confirmed. */
export const MAX_CONFIRMATIONS = 25;

export interface ExtractedStatement {
  id: string;
  text: string;
  adField?: AdField;
  /** Paragraph of the original copy (for rebuilding the corrected copy). */
  para: number;
  kind: StatementKind;
  assertion: boolean;
  /** Why it counts as an assertion: figure, absolute, comparative, superlative, regulatory, conformity, capability. */
  reasons: string[];
  signals: StatementSignals;
  /** Verbatim sentences from the buyer's sources (product / law evidence). */
  evidence: { sourceId: string; excerpt: string }[];
  /** Verbatim sentences from sources marked as being about a competitor. */
  competitorEvidence: { sourceId: string; competitorName: string; excerpt: string }[];
}

export interface Extraction {
  version: "claim-check.extract.v1";
  statements: ExtractedStatement[];
  truncated: boolean;
}

const CAPABILITY =
  /\b(reduzier\w*|senk\w*|spar\w*|steiger\w*|erhöh\w*|verkürz\w*|beschleunig\w*|verhinder\w*|schützt|schützen|erkenn\w*|automatisier\w*|ermöglich\w*|garantier\w*|sorgt|sorgen|liefert|liefern|integriert|eliminier\w*|verdoppel\w*|halbier\w*|reduces?|cuts?|saves?|increases?|boosts?|prevents?|protects?|detects?|automates?|enables?|ensures?|delivers?|eliminates?|doubles?|halves?|integrates?)\b/i;
const OPINION = /\b(wir glauben|wir sind überzeugt|unserer (?:meinung|ansicht|erfahrung) nach|aus unserer sicht|wir meinen|we believe|in our view|in our opinion|in our experience|we think)\b/i;

function adFieldFor(channel: Channel, prefix: string | undefined): AdField | undefined {
  const p = prefix?.toLowerCase();
  if (channel === "google_ad") return p === "headline" || p === "überschrift" ? "google_headline" : "google_description";
  if (channel === "linkedin_ad") return p === "headline" || p === "überschrift" ? "linkedin_headline" : "linkedin_intro_text";
  return undefined;
}

/** Ad copy: one statement per field line, prefixes removed. Other channels: one per sentence. */
function units(req: ClaimCheckRequest): { text: string; adField?: AdField; para: number }[] {
  if (req.channel === "google_ad" || req.channel === "linkedin_ad") {
    return req.text
      .replace(/\r\n?/g, "\n")
      .split("\n")
      .map((l) => l.trim())
      .filter(Boolean)
      .map((l, para) => {
        const m = /^(headline|überschrift|description|beschreibung|intro|einleitung)\s*:\s*(.+)$/i.exec(l);
        return { text: (m ? m[2]! : l).trim(), adField: adFieldFor(req.channel, m?.[1]), para };
      });
  }
  // Long run-on "sentences" are cut so a statement stays within the schema limit.
  return req.text
    .replace(/\r\n?/g, "\n")
    .split(/\n+/)
    .flatMap((p, para) =>
      sentences(p)
        .flatMap((s) => (s.length <= 1800 ? [s] : (s.match(/[\s\S]{1,1800}(?:\s|$)/g) ?? [s])))
        .map((text) => ({ text: text.trim(), para })),
    );
}

export function competitorNames(req: ClaimCheckRequest, sources: BuyerSource[]): string[] {
  const listed = (req.competitors ?? "")
    .split(/[,;\n]/)
    .map((s) => s.trim())
    .filter((s) => s.length >= 2);
  const marked = sources.flatMap((s) => (s.competitorName ? [s.competitorName] : []));
  const seen = new Map<string, string>();
  for (const n of [...listed, ...marked]) if (!seen.has(n.toLowerCase())) seen.set(n.toLowerCase(), n);
  return [...seen.values()].slice(0, 20);
}

/** Whether a sentence is an assertion a reader takes as fact, and why. */
export function classify(text: string, names: readonly string[]): Pick<ExtractedStatement, "signals" | "reasons" | "assertion" | "kind"> {
  const signals = statementSignals(text, names);
  const reasons: string[] = [];
  if (containsFigure(text)) reasons.push("figure");
  if (signals.absolute) reasons.push("absolute");
  if (signals.comparative) reasons.push("comparative");
  else if (signals.superlative) reasons.push("superlative");
  if (signals.conformity) reasons.push("conformity");
  else if (signals.regulatory) reasons.push("regulatory");
  if (CAPABILITY.test(text)) reasons.push("capability");
  const question = /\?\s*$/.test(text);
  const assertion = !question && reasons.length > 0;
  const opinion = OPINION.test(text);
  const kind: StatementKind = assertion ? (opinion ? "interpretation" : "fact") : opinion ? "interpretation" : "suggestion";
  return { signals, reasons, assertion, kind };
}

export function extract(req: ClaimCheckRequest, sources: BuyerSource[]): Extraction {
  const all = units(req).filter((u) => u.text.length > 0);
  const names = competitorNames(req, sources);
  const productSources = sources.filter((s) => !s.competitorName && !s.customerApproval);
  const competitorSources = sources.filter((s) => s.competitorName);

  const statements = all.slice(0, MAX_STATEMENTS).map((u, i): ExtractedStatement => {
    const { signals, reasons, assertion, kind } = classify(u.text, names);
    const evidence = assertion
      ? productSources.flatMap((src) => {
          const ex = bestExcerpt(u.text, src);
          return ex ? [{ sourceId: src.id, excerpt: ex }] : [];
        })
      : [];
    const competitorEvidence =
      assertion && (signals.comparative || signals.superlative)
        ? competitorSources.flatMap((src) => {
            const ex = bestExcerpt(u.text, src);
            return ex ? [{ sourceId: src.id, competitorName: src.competitorName!, excerpt: ex }] : [];
          })
        : [];
    return { id: `s${i + 1}`, text: u.text, adField: u.adField, para: u.para, kind, assertion, reasons, signals, evidence, competitorEvidence };
  });

  return { version: "claim-check.extract.v1", statements, truncated: all.length > MAX_STATEMENTS };
}
