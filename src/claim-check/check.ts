import {
  buildSnapshot,
  type ClaimCategory,
  type ClaimRecord,
  type CompetitorEvidenceRecord,
  type CompetitorRecord,
} from "../domain/knowledge/snapshot";
import { runQualityGates, type Finding, type GateId, type GateReport } from "../domain/quality-gates/gates";
import type { EnablementAsset, EnablementType } from "../domain/schemas/enablement";
import { sentences, type BuyerSource } from "./evidence";
import { classify, competitorNames, type ExtractedStatement, type Extraction } from "./extract";
import type { Decisions } from "./confirm";
import type { Channel, ClaimCheckRequest, Language } from "./input";

/**
 * M20 Claim-Check, stage 2 — the check.
 *
 * The buyer's copy becomes a deliverable of the Street (an enablement asset of
 * the matching type) over a knowledge snapshot built from this job alone: the
 * buyer's sources, its confirmed statements as approved claims, its competitor
 * sources as competitor evidence. Then the same quality gates run as in the
 * Street — no database, nothing from other jobs or tenants.
 *
 * The corrected copy keeps what passes, softens absolute promises where a safe
 * rule exists, and leaves out what still fails; it is checked again before it
 * is delivered.
 */

export const DELIVERABLE_FOR: Record<Channel, EnablementType> = {
  website: "product_page",
  linkedin_post: "solution_brief",
  linkedin_ad: "ad_copy",
  google_ad: "ad_copy",
  newsletter: "product_newsletter",
  one_pager: "one_pager",
  case_study: "case_study",
  press_release: "solution_brief",
  other: "solution_brief",
};

export type Verdict = "ok" | "review" | "change" | "removed";

export interface StatementResult {
  id: string;
  text: string;
  decision: Decisions[string] | "not_asked" | "no_answer" | "not_assertion";
  verdict: Verdict;
  findings: Finding[];
  /** Text in the corrected copy; null when it is left out. */
  corrected: string | null;
  softened: boolean;
  evidence: ExtractedStatement["evidence"];
  competitorEvidence: ExtractedStatement["competitorEvidence"];
}

export interface CheckResult {
  version: "claim-check.check.v1";
  gateVersion: GateReport["gateVersion"];
  deliverableType: EnablementType;
  statements: StatementResult[];
  general: Finding[];
  requiresExpertReview: boolean;
  correctedText: string;
  correctedPassed: boolean;
  truncated: boolean;
}

const TENANT = "claim-check";

function category(s: ExtractedStatement): ClaimCategory {
  if (s.signals.conformity || s.signals.regulatory) return "compliance";
  if (s.signals.comparative) return "comparative";
  if (/\b(preis|kosten|€|eur|euro|price|cost|roi|lizenz|license)\b/i.test(s.text)) return "commercial";
  return "product_capability";
}

/** Gate messages that only concern how the Street's agents label statements — not the buyer's copy. */
const INTERNAL = [/Model did not label this statement/i, /references claims — reviewer should check/i];

interface Built {
  asset: EnablementAsset;
  kb: ReturnType<typeof buildSnapshot>;
  index: Map<string, string>; // gate path → statement id
}

function build(
  req: ClaimCheckRequest,
  items: { s: ExtractedStatement; text: string; confirmed: boolean }[],
  sources: BuyerSource[],
): Built {
  const type = DELIVERABLE_FOR[req.channel];
  const names = competitorNames(req, sources);
  const competitors: CompetitorRecord[] = names.map((name, i) => ({ id: `comp-${i + 1}`, tenantId: TENANT, name }));
  const compId = (name: string) => competitors.find((c) => c.name.toLowerCase() === name.toLowerCase())?.id;

  const claims: ClaimRecord[] = [];
  const competitorEvidence: CompetitorEvidenceRecord[] = [];
  const index = new Map<string, string>();
  const blocks = items.map(({ s, text, confirmed }) => {
    const claimIds: string[] = [];
    const ceIds: string[] = [];
    if (confirmed && s.assertion) {
      claims.push({
        id: `claim-${s.id}`,
        tenantId: TENANT,
        text,
        category: category(s),
        state: "approved",
        evidence: s.evidence.map((e) => ({ sourceId: e.sourceId, excerpt: e.excerpt })),
        isSynthetic: false,
      });
      claimIds.push(`claim-${s.id}`);
      s.competitorEvidence.forEach((e, k) => {
        const cid = compId(e.competitorName);
        if (!cid) return;
        const id = `ce-${s.id}-${k + 1}`;
        competitorEvidence.push({ id, tenantId: TENANT, competitorId: cid, sourceId: e.sourceId, assertion: text, excerpt: e.excerpt, state: "approved" });
        ceIds.push(id);
      });
    }
    return {
      label: s.id,
      statement: {
        text,
        kind: s.kind,
        claimIds,
        competitorEvidenceIds: ceIds,
        evidence: s.evidence.map((e) => ({ sourceId: e.sourceId, excerpt: e.excerpt })),
        kpiRefs: [],
        regulatory: s.signals.regulatory,
        comparative: s.signals.comparative,
      },
      assumptionIds: [],
      planned: false,
      ...(s.adField ? { adField: s.adField } : {}),
    };
  });

  const sections: EnablementAsset["sections"] = [];
  for (let i = 0; i < blocks.length; i += 12) {
    const part = blocks.slice(i, i + 12);
    part.forEach((b, j) => index.set(`$.sections[${sections.length}].blocks[${j}].statement`, b.label));
    sections.push({ heading: `Teil ${sections.length + 1}`, blocks: part });
  }
  if (sections.length === 0) {
    sections.push({ heading: "Teil 1", blocks: [{ label: "-", statement: { text: "—", kind: "suggestion", claimIds: [], competitorEvidenceIds: [], evidence: [], kpiRefs: [], regulatory: false, comparative: false }, assumptionIds: [], planned: false }] });
  }

  let customerReference: EnablementAsset["customerReference"];
  if (type === "case_study" && req.customerName) {
    const approval = sources.find((s) => s.customerApproval);
    const excerpt = approval
      ? (sentences(approval.content).find((x) => x.length >= 12 && x.toLowerCase().includes(req.customerName!.toLowerCase())) ??
        sentences(approval.content).find((x) => x.length >= 12))
      : undefined;
    customerReference = { customerName: req.customerName, ...(approval && excerpt ? { approvalEvidence: { sourceId: approval.id, excerpt } } : {}) };
  }

  const asset: EnablementAsset = {
    schemaVersion: "enablement_asset.v1",
    deliverableType: type,
    title: "Claim-Check",
    audience: "Buyer copy",
    language: req.language,
    purpose: { text: "Claim-Check", kind: "suggestion", claimIds: [], competitorEvidenceIds: [], evidence: [], kpiRefs: [], regulatory: false, comparative: false },
    sections,
    assumptions: [],
    ...(customerReference ? { customerReference } : {}),
    openQuestions: [],
    approvalChecklist: ["Claim-Check"],
  };
  const kb = buildSnapshot({ tenantId: TENANT, sources, claims, competitorEvidence, competitors });
  return { asset, kb, index };
}

function gate(req: ClaimCheckRequest, items: Parameters<typeof build>[1], sources: BuyerSource[], now: Date) {
  const b = build(req, items, sources);
  const report = runQualityGates(DELIVERABLE_FOR[req.channel], b.asset, b.kb, now);
  const byStatement = new Map<string, Finding[]>();
  const general: Finding[] = [];
  for (const f of report.findings) {
    if (INTERNAL.some((r) => r.test(f.message))) continue;
    if (f.path === "$.purpose") continue;
    const sid = b.index.get(f.path);
    if (sid) byStatement.set(sid, [...(byStatement.get(sid) ?? []), f]);
    else general.push(f);
  }
  return { report, byStatement, general };
}

/** Safe softenings of absolute promises (DE + EN). Anything else is left to the buyer. */
const SOFTEN: [RegExp, string][] = [
  [/\b(?:garantiert|garantieren|guaranteed|guarantees?)\s+/gi, ""],
  [/\bimmer(?!\s+(?:mehr|weniger|häufiger|öfter|stärker|wieder))\b/gi, "in der Regel"],
  [/\bstets\b/gi, "in der Regel"],
  [/\bniemals\b/gi, "selten"],
  [/\bnie\b/gi, "selten"],
  [/\bausnahmslos\b/gi, "weitgehend"],
  [/\bin jedem fall\b/gi, "in den meisten Fällen"],
  [/\bkein(?:e|en)? risiko\b/gi, "geringeres Risiko"],
  [/\bnull ausfall\w*/gi, "weniger Ausfallzeit"],
  [/\bzero downtime\b/gi, "less downtime"],
  [/\bzero risk\b/gi, "lower risk"],
  [/\balways\b/gi, "typically"],
  [/\bnever fails\b/gi, "rarely fails"],
  [/\beliminates all\b/gi, "reduces"],
];
function soften(text: string): string {
  let t = text;
  for (const [re, by] of SOFTEN) t = t.replace(re, by);
  t = t.replace(/\s{2,}/g, " ").trim();
  return t.charAt(0).toUpperCase() + t.slice(1);
}

const critical = (fs: Finding[] | undefined) => (fs ?? []).some((f) => f.severity === "critical");

export function runCheck(
  req: ClaimCheckRequest,
  extraction: Extraction,
  sources: BuyerSource[],
  decisions: Decisions,
  now: Date = new Date(),
  /** Statements the buyer was asked about; unanswered ones are reported as "no answer". */
  asked: readonly string[] = [],
): CheckResult {
  const askedSet = new Set(asked);
  const decisionOf = (s: ExtractedStatement): StatementResult["decision"] =>
    !s.assertion ? "not_assertion" : (decisions[s.id] ?? (askedSet.has(s.id) ? "no_answer" : "not_asked"));
  const kept = extraction.statements.filter((s) => decisions[s.id] !== "remove");
  const original = kept.map((s) => ({ s, text: s.text, confirmed: decisions[s.id] === "confirmed" }));

  // 1) The copy as the buyer wrote it.
  const first = gate(req, original, sources, now);

  // 2) Corrected copy: soften absolute promises; leave out what still fails; check again until stable.
  // A softened sentence is classified again: "Wir sind immer für Sie da" → "… in der Regel …" is no longer an assertion.
  const names = competitorNames(req, sources);
  let current = original.map((x) => {
    const absolute = (first.byStatement.get(x.s.id) ?? []).some((f) => f.severity === "critical" && /Absolute promise/i.test(f.message));
    const t = absolute ? soften(x.text) : x.text;
    if (t === x.text) return { ...x, softened: false };
    const c = classify(t, names);
    return { ...x, s: { ...x.s, ...c, evidence: c.assertion ? x.s.evidence : [], competitorEvidence: c.assertion ? x.s.competitorEvidence : [] }, text: t, softened: true };
  });
  let second = gate(req, current, sources, now);
  for (let round = 0; round < 3; round++) {
    const failing = new Set(current.filter((x) => critical(second.byStatement.get(x.s.id))).map((x) => x.s.id));
    if (failing.size === 0) break;
    current = current.filter((x) => !failing.has(x.s.id));
    second = gate(req, current, sources, now);
  }
  const correctedById = new Map(current.map((x) => [x.s.id, x] as const));
  const correctedPassed = !second.report.findings.some(
    (f) => f.severity === "critical" && f.path !== "$.customerReference" && !INTERNAL.some((r) => r.test(f.message)),
  ) && current.length > 0;

  const statements: StatementResult[] = extraction.statements.map((s) => {
    const decision = decisionOf(s);
    const findings = first.byStatement.get(s.id) ?? [];
    const c = correctedById.get(s.id);
    const verdict: Verdict =
      decision === "remove" ? "removed" : critical(findings) ? (c ? "change" : "removed") : findings.some((f) => f.severity === "warning") ? "review" : "ok";
    return {
      id: s.id,
      text: s.text,
      decision,
      verdict,
      findings,
      corrected: c ? c.text : null,
      softened: !!c?.softened,
      evidence: s.evidence,
      competitorEvidence: s.competitorEvidence,
    };
  });

  return {
    version: "claim-check.check.v1",
    gateVersion: first.report.gateVersion,
    deliverableType: DELIVERABLE_FOR[req.channel],
    statements,
    general: first.general,
    requiresExpertReview: first.report.requiresExpertReview,
    correctedText: correctedCopy(req, extraction, correctedById),
    correctedPassed,
    truncated: extraction.truncated,
  };
}

/** Rebuilds the copy in its original order and line structure, without left-out statements. */
function correctedCopy(req: ClaimCheckRequest, extraction: Extraction, kept: Map<string, { text: string }>): string {
  if (req.channel === "google_ad" || req.channel === "linkedin_ad") {
    return extraction.statements
      .filter((s) => kept.has(s.id))
      .map((s) => `${s.adField?.endsWith("headline") ? "Headline" : s.adField === "google_description" ? "Description" : "Intro"}: ${kept.get(s.id)!.text}`)
      .join("\n");
  }
  // Keep paragraph breaks of the original.
  const out = new Map<number, string[]>();
  for (const s of extraction.statements) {
    const k = kept.get(s.id);
    if (k) out.set(s.para, [...(out.get(s.para) ?? []), k.text]);
  }
  return [...out.keys()].sort((a, b) => a - b).map((p) => out.get(p)!.join(" ")).join("\n\n");
}

export const GATE_IDS_USED: GateId[] = [
  "G2_references_exist",
  "G3_claims_approved",
  "G4_excerpts_exist",
  "G5_unsupported_assertions",
  "G6_fact_interpretation_separation",
  "G7_regulatory_expert_review",
  "G7b_comparative_support",
  "G7c_product_conformity",
  "G11_number_basis",
  "G12_customer_approval",
  "G13_channel_limits",
  "G17_claim_conditions",
  "G19_planned_marked",
];
