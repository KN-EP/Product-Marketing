import type { Finding, GateId } from "../domain/quality-gates/gates";
import type { BuyerSource } from "./evidence";
import type { CheckResult, StatementResult, Verdict } from "./check";
import { CHANNEL_LABEL, type ClaimCheckRequest, type Language } from "./input";

/**
 * M20 Claim-Check — the result the buyer receives (MIP-003 "result", a Markdown
 * string). Its sha256 (with the purchaser identifier, MIP-004) is what the
 * service submits on-chain, so the string is built once and stored as is.
 */

const T = {
  de: {
    title: "Claim-Check – Prüfbericht",
    channel: "Kanal",
    checked: "Geprüft",
    statements: "Aussagen",
    summary: "Ergebnis",
    ok: "in Ordnung",
    review: "prüfen",
    change: "geändert",
    removed: "entfernt / gestrichen",
    expert: "Mindestens eine Aussage berührt Recht oder Regulierung – bitte fachlich (z. B. juristisch) prüfen lassen, bevor Sie veröffentlichen.",
    disclaimer:
      "Die Prüfung ist regelbasiert und automatisch. Sie prüft, ob Aussagen belegt, freigegeben und richtig gekennzeichnet sind und ob zitierte Stellen in Ihren Belegen stehen – nicht, ob eine Aussage inhaltlich wahr ist. Sie ersetzt keine Rechtsberatung.",
    perStatement: "Aussagen im Einzelnen",
    corrected: "Korrigierte Fassung",
    correctedNote: "Enthält nur Aussagen, die die Prüfung bestehen; absolute Zusagen sind entschärft. Bitte Übergänge redaktionell glätten.",
    correctedFail: "Die korrigierte Fassung besteht die automatische Prüfung nicht vollständig (siehe allgemeine Hinweise).",
    correctedEmpty: "Keine Aussage besteht die Prüfung ohne weitere Belege oder Freigaben – es gibt deshalb keine korrigierte Fassung.",
    missing: "Was noch fehlt",
    general: "Allgemeine Hinweise",
    evidence: "Beleg",
    competitor: "Wettbewerbsbeleg",
    yourDecision: "Ihre Angabe",
    suggestion: "Vorschlag",
    leftOut: "In der korrigierten Fassung weggelassen.",
    truncated: "Der Text war länger als 120 Aussagen; geprüft wurden die ersten 120.",
    footer: "Ihre Eingaben wurden nach der Prüfung gelöscht. Dieser Bericht wird nach Ablauf der Aufbewahrungsfrist ebenfalls gelöscht; es bleiben nur Prüfsummen.",
    decision: { confirmed: "freigegeben", not_confirmed: "nicht freigegeben", remove: "streichen", not_asked: "nicht abgefragt", no_answer: "keine Antwort", not_assertion: "keine Tatsachenaussage" },
    verdict: { ok: "✅ in Ordnung", review: "🟡 prüfen", change: "✏️ geändert", removed: "⛔ entfernt" } as Record<Verdict, string>,
  },
  en: {
    title: "Claim-Check – report",
    channel: "Channel",
    checked: "Checked",
    statements: "statements",
    summary: "Result",
    ok: "fine",
    review: "to review",
    change: "changed",
    removed: "left out / removed",
    expert: "At least one statement touches law or regulation – have it reviewed by an expert (e.g. legal) before you publish.",
    disclaimer:
      "The check is rule-based and automatic. It checks whether statements are backed, approved and labelled correctly and whether quoted passages are in your evidence – not whether a statement is true. It is not legal advice.",
    perStatement: "Statement by statement",
    corrected: "Corrected copy",
    correctedNote: "Contains only statements that pass the check; absolute promises are softened. Please smooth the transitions editorially.",
    correctedFail: "The corrected copy does not fully pass the automatic check (see general notes).",
    correctedEmpty: "No statement passes without further evidence or approval – so there is no corrected copy.",
    missing: "What is still missing",
    general: "General notes",
    evidence: "Evidence",
    competitor: "Competitor evidence",
    yourDecision: "Your answer",
    suggestion: "Suggestion",
    leftOut: "Left out of the corrected copy.",
    truncated: "The text had more than 120 statements; the first 120 were checked.",
    footer: "Your input was deleted after the check. This report will also be deleted after the retention period; only checksums remain.",
    decision: { confirmed: "approved", not_confirmed: "not approved", remove: "remove", not_asked: "not asked", no_answer: "no answer", not_assertion: "not a statement of fact" },
    verdict: { ok: "✅ fine", review: "🟡 review", change: "✏️ changed", removed: "⛔ left out" } as Record<Verdict, string>,
  },
} as const;

/** What a finding means for the buyer and what to do about it. */
const EXPLAIN: Record<string, { de: string; en: string }> = {
  fact_no_claim: {
    de: "Tatsachenaussage ohne Freigabe – freigeben (falls belegt) oder als Einschätzung formulieren.",
    en: "Statement of fact without approval – approve it (if backed) or phrase it as an opinion.",
  },
  absolute: {
    de: "Absolute Zusage („immer“, „garantiert“, „100 %“) ohne freigegebenen Beleg.",
    en: "Absolute promise (\"always\", \"guaranteed\", \"100 %\") without an approved basis.",
  },
  interpretation: { de: "Einschätzung ohne Beleg – ein Beleg macht sie stärker.", en: "Opinion without evidence – evidence makes it stronger." },
  regulatory_review: { de: "Regulatorische oder rechtliche Aussage – fachliche Prüfung nötig.", en: "Regulatory or legal statement – needs expert review." },
  regulatory_fact: {
    de: "Regulatorische Tatsachenaussage ohne Quelle – Gesetzes- oder Normtext als Beleg anhängen.",
    en: "Regulatory statement of fact without a source – attach the law or standard as evidence.",
  },
  conformity: {
    de: "Konformitätsaussage über Ihr Produkt ohne Nachweis für das Produkt (Zertifikat, Prüfbericht). Der Gesetzestext allein reicht nicht.",
    en: "Conformity statement about your product without proof for the product (certificate, test report). The law text alone is not enough.",
  },
  comparative: {
    de: "Vergleich mit dem Wettbewerb ohne Beleg – Quelle über den Wettbewerber anhängen oder Vergleich streichen.",
    en: "Comparison with competitors without evidence – attach a source about the competitor or drop the comparison.",
  },
  comparative_named: { de: "Genannter Wettbewerber ohne Beleg über genau diesen Wettbewerber.", en: "Named competitor without evidence about that competitor." },
  superlative: { de: "Superlativ ohne Vergleichsbasis – umformulieren oder belegen.", en: "Superlative without a basis for comparison – rephrase or back it." },
  number: { de: "Zahl ohne Grundlage – Beleg anhängen und freigeben.", en: "Figure without a basis – attach evidence and approve it." },
  excerpt: { de: "Die zitierte Stelle steht nicht in Ihrem Beleg.", en: "The quoted passage is not in your evidence." },
  customer: {
    de: "Kunde wird ohne dokumentierte Freigabe genannt – anonymisieren oder Freigabe als Beleg „[Kundenfreigabe]“ anhängen.",
    en: "Customer is named without documented approval – anonymise or attach the approval as \"[Customer approval]\" evidence.",
  },
  channel: { de: "Zeichenlimit des Kanals.", en: "Character limit of the channel." },
  conditions: { de: "Zahl ohne ihre Einschränkung („bis zu“) oder Bedingung.", en: "Figure without its limit (\"up to\") or condition." },
  planned: { de: "Künftiges als sicher angekündigt – als „geplant“ kennzeichnen.", en: "Future item announced as certain – mark it as planned." },
};

function explainKey(f: Finding): string | null {
  const m = f.message;
  switch (f.gate as GateId) {
    case "G5_unsupported_assertions":
      return /Absolute/i.test(m) ? "absolute" : /Interpretation/i.test(m) ? "interpretation" : "fact_no_claim";
    case "G7_regulatory_expert_review":
      return /without a cited source/i.test(m) ? "regulatory_fact" : "regulatory_review";
    case "G7c_product_conformity":
      return "conformity";
    case "G7b_comparative_support":
      return /Superlative/i.test(m) ? "superlative" : /names /i.test(m) ? "comparative_named" : "comparative";
    case "G11_number_basis":
      return "number";
    case "G4_excerpts_exist":
      return /synthetic/i.test(m) ? null : "excerpt";
    case "G12_customer_approval":
      return "customer";
    case "G13_channel_limits":
      return "channel";
    case "G17_claim_conditions":
      return "conditions";
    case "G19_planned_marked":
      return "planned";
    default:
      return null;
  }
}

export function explain(f: Finding, lang: Language): string {
  const key = explainKey(f);
  const base = key ? EXPLAIN[key]![lang] : f.message;
  // Channel limits carry the actual numbers; keep them.
  return f.gate === "G13_channel_limits" ? `${base} (${f.message})` : base;
}

const icon = (f: Finding) => (f.severity === "critical" ? "⛔" : f.severity === "warning" ? "🟡" : "ℹ️");
const quote = (s: string) => s.replace(/\s+/g, " ").trim();

function dedupe(fs: Finding[], lang: Language): { sev: Finding["severity"]; text: string; gate: string }[] {
  const seen = new Set<string>();
  const out: { sev: Finding["severity"]; text: string; gate: string }[] = [];
  for (const f of fs) {
    const text = explain(f, lang);
    if (seen.has(text)) continue;
    seen.add(text);
    out.push({ sev: f.severity, text, gate: f.gate.split("_")[0]! });
  }
  return out;
}

function statementBlock(s: StatementResult, sources: BuyerSource[], lang: Language): string {
  const t = T[lang];
  const lines = [`**${s.id.toUpperCase()}** · ${t.verdict[s.verdict]} · ${t.yourDecision}: ${t.decision[s.decision]}`, "", `> ${quote(s.text)}`];
  for (const f of dedupe(s.findings, lang)) lines.push(`- ${icon({ severity: f.sev } as Finding)} ${f.text} _(${f.gate})_`);
  for (const e of s.evidence) {
    const src = sources.find((x) => x.id === e.sourceId);
    lines.push(`- ${t.evidence}: ${src?.title ?? e.sourceId} – „${quote(e.excerpt)}“`);
  }
  for (const e of s.competitorEvidence) {
    const src = sources.find((x) => x.id === e.sourceId);
    lines.push(`- ${t.competitor} (${e.competitorName}): ${src?.title ?? e.sourceId} – „${quote(e.excerpt)}“`);
  }
  if (s.softened && s.corrected) lines.push(`- ${t.suggestion}: „${quote(s.corrected)}“`);
  if (s.corrected === null && s.verdict !== "removed") lines.push(`- ${t.leftOut}`);
  if (s.verdict === "removed" && s.decision !== "remove") lines.push(`- ${t.leftOut}`);
  return lines.join("\n");
}

export function renderReport(req: ClaimCheckRequest, result: CheckResult, sources: BuyerSource[], checkedAt: Date): string {
  const lang = req.language;
  const t = T[lang];
  const count = (v: Verdict) => result.statements.filter((s) => s.verdict === v).length;
  const out: string[] = [
    `# ${t.title}`,
    "",
    `${t.channel}: ${CHANNEL_LABEL[req.channel][lang]} · ${t.checked}: ${checkedAt.toISOString().slice(0, 10)} · ${result.statements.length} ${t.statements} · ${result.gateVersion}`,
    "",
    `**${t.summary}:** ${count("ok")} ${t.ok} · ${count("review")} ${t.review} · ${count("change")} ${t.change} · ${count("removed")} ${t.removed}`,
    "",
  ];
  if (result.requiresExpertReview) out.push(`> ⚖️ ${t.expert}`, "");
  if (result.truncated) out.push(`> ${t.truncated}`, "");
  out.push(`_${t.disclaimer}_`, "");

  out.push(`## ${t.corrected}`, "");
  if (result.correctedText.trim()) {
    out.push(`_${result.correctedPassed ? t.correctedNote : t.correctedFail}_`, "", "```text", result.correctedText, "```", "");
  } else {
    out.push(t.correctedEmpty, "");
  }

  const open = result.statements.filter((s) => s.findings.some((f) => f.severity === "critical"));
  if (open.length) {
    out.push(`## ${t.missing}`, "");
    for (const s of open) {
      const crit = dedupe(s.findings.filter((f) => f.severity === "critical"), lang).map((f) => f.text);
      out.push(`- **${s.id.toUpperCase()}** „${quote(s.text).slice(0, 120)}${s.text.length > 120 ? "…" : ""}“ – ${crit.join(" ")}`);
    }
    out.push("");
  }

  if (result.general.length) {
    out.push(`## ${t.general}`, "");
    for (const f of dedupe(result.general, lang)) out.push(`- ${icon({ severity: f.sev } as Finding)} ${f.text} _(${f.gate})_`);
    out.push("");
  }

  out.push(`## ${t.perStatement}`, "");
  for (const s of result.statements) out.push(statementBlock(s, sources, lang), "");

  out.push("---", `_${t.footer}_`);
  return out.join("\n");
}
