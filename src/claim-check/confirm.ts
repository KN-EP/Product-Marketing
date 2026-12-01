import { inputRecord, optionValue, type Language, type ParseResult, type SchemaItem } from "./input";
import { MAX_CONFIRMATIONS, type Extraction } from "./extract";

/**
 * M20 Claim-Check, between the stages — the buyer confirms its assertions
 * (MIP-003 status "awaiting_input" with a job-specific input schema).
 *
 * A confirmed assertion becomes an approved claim of the buyer for this job; the
 * buyer, not the service, stands behind it. Confirmation does not replace
 * evidence: comparisons and conformity statements still need the sources the
 * gates ask for.
 */

export const DECISIONS = ["confirmed", "not_confirmed", "remove"] as const;
export type Decision = (typeof DECISIONS)[number];

const LABELS: Record<Language, Record<Decision, string>> = {
  de: { confirmed: "Freigegeben – stimmt so", not_confirmed: "Nicht freigegeben", remove: "Streichen" },
  en: { confirmed: "Approved – correct as stated", not_confirmed: "Not approved", remove: "Remove" },
};

const REASON_LABEL: Record<Language, Record<string, string>> = {
  de: {
    figure: "Zahl",
    absolute: "absolute Zusage",
    comparative: "Vergleich",
    superlative: "Superlativ",
    regulatory: "Regulatorik",
    conformity: "Konformität",
    capability: "Produktversprechen",
  },
  en: {
    figure: "figure",
    absolute: "absolute promise",
    comparative: "comparison",
    superlative: "superlative",
    regulatory: "regulatory",
    conformity: "conformity",
    capability: "product promise",
  },
};

const short = (s: string, n: number) => (s.length <= n ? s : `${s.slice(0, n - 1)}…`);

export function toConfirm(extraction: Extraction): string[] {
  return extraction.statements.filter((s) => s.assertion).slice(0, MAX_CONFIRMATIONS).map((s) => s.id);
}

export function confirmationSchema(extraction: Extraction, language: Language): SchemaItem[] {
  const ids = new Set(toConfirm(extraction));
  const labels = LABELS[language];
  const items: SchemaItem[] = [
    {
      id: "info",
      type: "none",
      name: language === "de" ? "Aussagen bestätigen" : "Confirm your statements",
      data: {
        description:
          language === "de"
            ? "Bitte geben Sie für jede Aussage an, ob Ihr Unternehmen sie so freigibt. Freigegebene Aussagen gelten in der Prüfung als belegt durch Sie; Vergleiche und Konformitätsaussagen brauchen zusätzlich Quellen."
            : "For each statement, say whether your company approves it as stated. Approved statements count as backed by you; comparisons and conformity statements also need sources.",
      },
    },
  ];
  for (const s of extraction.statements) {
    if (!ids.has(s.id)) continue;
    const why = s.reasons.map((r) => REASON_LABEL[language][r] ?? r).join(", ");
    const found = s.evidence.length + s.competitorEvidence.length;
    items.push({
      id: `c_${s.id}`,
      type: "option",
      name: short(`${s.id.toUpperCase()}: „${s.text}“`, 220),
      data: {
        values: DECISIONS.map((d) => labels[d]),
        description:
          language === "de"
            ? `Erkannt als: ${why}. ${found ? `${found} passende Stelle(n) in Ihren Belegen gefunden.` : "Keine passende Stelle in Ihren Belegen gefunden."}`
            : `Detected as: ${why}. ${found ? `${found} matching passage(s) found in your evidence.` : "No matching passage found in your evidence."}`,
      },
      validations: [
        { validation: "min", value: "1" },
        { validation: "max", value: "1" },
      ],
    });
  }
  items.push({
    id: "authorised",
    type: "boolean",
    name: language === "de" ? "Ich bin berechtigt, diese Aussagen für mein Unternehmen freizugeben." : "I am authorised to approve these statements for my company.",
    data: {
      description:
        language === "de"
          ? "Ohne diese Bestätigung gilt keine Aussage als freigegeben."
          : "Without this confirmation no statement counts as approved.",
    },
  });
  return items;
}

export type Decisions = Record<string, Decision>;

/** Parses /provide_input. Unanswered statements count as not confirmed; unknown fields are rejected. */
export function parseConfirmation(raw: unknown, schema: SchemaItem[]): ParseResult<Decisions> {
  const rec = inputRecord(raw);
  if (!rec) return { ok: false, errors: [{ field: "input_data", message: "input_data must be an object keyed by field id" }] };
  const known = new Map(schema.map((i) => [i.id, i] as const));
  const errors: { field: string; message: string }[] = [];
  for (const k of Object.keys(rec)) if (!known.has(k)) errors.push({ field: k, message: "unknown field" });

  const auth = rec.authorised;
  const authorised = auth === true || auth === "true" || (Array.isArray(auth) && auth[0] === true);
  if (auth !== undefined && typeof auth !== "boolean" && auth !== "true" && auth !== "false" && !Array.isArray(auth)) {
    errors.push({ field: "authorised", message: "must be a boolean" });
  }

  const out: Decisions = {};
  for (const item of schema) {
    if (item.type !== "option") continue;
    const sid = item.id.slice(2);
    const raw = rec[item.id];
    if (raw === undefined || raw === null || (Array.isArray(raw) && raw.length === 0)) {
      out[sid] = "not_confirmed";
      continue;
    }
    const values = item.data?.values ?? [];
    const label = optionValue(raw, values) ?? optionValue(raw, DECISIONS);
    const idx = label === undefined ? -1 : values.indexOf(label);
    const decision: Decision | undefined = idx >= 0 ? DECISIONS[idx] : (DECISIONS as readonly string[]).includes(String(label)) ? (label as Decision) : undefined;
    if (!decision) errors.push({ field: item.id, message: "not one of the offered values" });
    else out[sid] = decision;
  }
  if (errors.length) return { ok: false, errors };
  // Without the authorisation nothing counts as approved; "remove" is still honoured.
  if (!authorised) for (const k of Object.keys(out)) if (out[k] === "confirmed") out[k] = "not_confirmed";
  return { ok: true, value: out };
}
