import { z } from "zod";

/**
 * M20 Claim-Check — what a buyer sends (MIP-003 /input_schema and /start_job).
 *
 * The buyer sends marketing copy, the channel, the language and — optionally —
 * the evidence it has (pasted source texts) and the competitors it names. The
 * service never fetches URLs: everything it checks against is what the buyer
 * sent in this job.
 */

export const CHANNELS = [
  "website",
  "linkedin_post",
  "linkedin_ad",
  "google_ad",
  "newsletter",
  "one_pager",
  "case_study",
  "press_release",
  "other",
] as const;
export type Channel = (typeof CHANNELS)[number];

export const CHANNEL_LABEL: Record<Channel, { de: string; en: string }> = {
  website: { de: "Website / Produktseite", en: "Website / product page" },
  linkedin_post: { de: "LinkedIn-Beitrag", en: "LinkedIn post" },
  linkedin_ad: { de: "LinkedIn-Anzeige", en: "LinkedIn ad" },
  google_ad: { de: "Google-Anzeige", en: "Google ad" },
  newsletter: { de: "Newsletter", en: "Newsletter" },
  one_pager: { de: "One-Pager / Datenblatt", en: "One-pager / data sheet" },
  case_study: { de: "Referenz / Case Study", en: "Case study" },
  press_release: { de: "Pressemitteilung", en: "Press release" },
  other: { de: "Sonstiges", en: "Other" },
};

export const LANGUAGES = ["de", "en"] as const;
export type Language = (typeof LANGUAGES)[number];

export const LIMITS = {
  textChars: 12_000,
  evidenceChars: 30_000,
  competitorsChars: 500,
  customerNameChars: 120,
  /** Body of /start_job and /provide_input (the API-wide proxy limit is 64 KB). */
  bodyBytes: 60 * 1024,
} as const;

/** MIP-003 input schema item. */
export interface SchemaItem {
  id: string;
  type: "string" | "textarea" | "number" | "boolean" | "option" | "none";
  name?: string;
  data?: { description?: string; values?: string[]; placeholder?: string };
  validations?: { validation: "min" | "max" | "format" | "optional"; value: string }[];
}

/** Served at GET /input_schema. Field ids are the keys of input_data. */
export const START_SCHEMA: SchemaItem[] = [
  {
    id: "text",
    type: "textarea",
    name: "Text to check / Zu prüfender Text",
    data: {
      description:
        "The marketing copy as it would be published. For ads, prefix lines with 'Headline:', 'Description:' or 'Intro:'. / Der Text so, wie er veröffentlicht würde. Bei Anzeigen Zeilen mit 'Headline:', 'Description:' oder 'Intro:' beginnen.",
    },
    validations: [
      { validation: "min", value: "40" },
      { validation: "max", value: String(LIMITS.textChars) },
    ],
  },
  {
    id: "channel",
    type: "option",
    name: "Channel / Kanal",
    data: { values: [...CHANNELS], description: "Where the text will appear. / Wo der Text erscheint." },
    validations: [
      { validation: "min", value: "1" },
      { validation: "max", value: "1" },
    ],
  },
  {
    id: "language",
    type: "option",
    name: "Report language / Sprache des Berichts",
    data: { values: [...LANGUAGES] },
    validations: [
      { validation: "min", value: "1" },
      { validation: "max", value: "1" },
    ],
  },
  {
    id: "evidence",
    type: "textarea",
    name: "Evidence / Belege (optional)",
    data: {
      description:
        "Paste the source texts that support your statements (data sheets, test reports, certificates, customer approvals). Separate sources with a line '---'. First line may be 'Title | URL'. Mark a source about a competitor with '[Competitor: Name]' and a customer's approval with '[Customer approval]'. / Quelltexte einfügen, die Ihre Aussagen belegen. Quellen mit einer Zeile '---' trennen. Erste Zeile optional 'Titel | URL'. Quelle über einen Wettbewerber mit '[Wettbewerber: Name]', Kundenfreigabe mit '[Kundenfreigabe]' markieren.",
    },
    validations: [
      { validation: "optional", value: "true" },
      { validation: "max", value: String(LIMITS.evidenceChars) },
    ],
  },
  {
    id: "competitors",
    type: "string",
    name: "Competitors named / Genannte Wettbewerber (optional)",
    data: { description: "Comma-separated. / Kommagetrennt.", placeholder: "Vendor A, Vendor B" },
    validations: [
      { validation: "optional", value: "true" },
      { validation: "max", value: String(LIMITS.competitorsChars) },
    ],
  },
  {
    id: "customer_name",
    type: "string",
    name: "Customer named in a case study / Genannter Referenzkunde (optional)",
    data: { description: "Only for case studies. / Nur bei Referenzen." },
    validations: [
      { validation: "optional", value: "true" },
      { validation: "max", value: String(LIMITS.customerNameChars) },
    ],
  },
];

/**
 * input_data as MIP-003 sends it. Current Masumi clients send an object keyed by
 * field id; older ones a list of { key, value }. Both are accepted. Option fields
 * may arrive as the value, a list of values, or a list of indices into `values`.
 */
export type RawInputData = Record<string, unknown> | { key: string; value: unknown }[];

export function inputRecord(raw: unknown): Record<string, unknown> | null {
  if (Array.isArray(raw)) {
    const out: Record<string, unknown> = {};
    for (const x of raw) {
      if (!x || typeof x !== "object" || typeof (x as { key?: unknown }).key !== "string") return null;
      out[(x as { key: string }).key] = (x as { value?: unknown }).value;
    }
    return out;
  }
  return raw && typeof raw === "object" ? (raw as Record<string, unknown>) : null;
}

/** Resolves an option answer to one of `values` (value, [value], index or [index]). */
export function optionValue<T extends string>(raw: unknown, values: readonly T[]): T | undefined {
  const one = Array.isArray(raw) ? (raw.length === 1 ? raw[0] : undefined) : raw;
  if (typeof one === "number" && Number.isInteger(one)) return values[one];
  if (typeof one === "string") {
    if ((values as readonly string[]).includes(one)) return one as T;
    if (/^\d+$/.test(one)) return values[Number(one)];
  }
  return undefined;
}

const optText = (max: number) =>
  z
    .string()
    .max(max)
    .optional()
    .transform((s) => (s && s.trim() ? s.trim() : undefined));

export const ClaimCheckRequest = z.object({
  text: z.string().trim().min(40).max(LIMITS.textChars),
  channel: z.enum(CHANNELS),
  language: z.enum(LANGUAGES),
  evidence: optText(LIMITS.evidenceChars),
  competitors: optText(LIMITS.competitorsChars),
  customerName: optText(LIMITS.customerNameChars),
});
export type ClaimCheckRequest = z.infer<typeof ClaimCheckRequest>;

export type ParseResult<T> = { ok: true; value: T } | { ok: false; errors: { field: string; message: string }[] };

export function parseStartInput(raw: unknown): ParseResult<ClaimCheckRequest> {
  const rec = inputRecord(raw);
  if (!rec) return { ok: false, errors: [{ field: "input_data", message: "input_data must be an object keyed by field id" }] };
  const known = new Set(START_SCHEMA.map((f) => f.id));
  const unknown = Object.keys(rec).filter((k) => !known.has(k));
  if (unknown.length) return { ok: false, errors: unknown.map((k) => ({ field: k, message: "unknown field" })) };
  const parsed = ClaimCheckRequest.safeParse({
    text: rec.text,
    channel: optionValue(rec.channel, CHANNELS) ?? rec.channel,
    language: optionValue(rec.language, LANGUAGES) ?? rec.language,
    evidence: rec.evidence ?? undefined,
    competitors: rec.competitors ?? undefined,
    customerName: rec.customer_name ?? undefined,
  });
  if (!parsed.success) {
    return { ok: false, errors: parsed.error.issues.map((i) => ({ field: String(i.path[0] ?? "input_data"), message: i.message })) };
  }
  return { ok: true, value: parsed.data };
}
