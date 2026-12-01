import { normaliseText, type SourceRecord } from "../domain/knowledge/snapshot";

/**
 * M20 Claim-Check — the buyer's evidence, pasted as text.
 *
 * Sources are separated by a line "---". The first line may be "Title | URL".
 * A marker line "[Competitor: Name]" / "[Wettbewerber: Name]" says the source is
 * about that competitor; "[Customer approval]" / "[Kundenfreigabe]" says it
 * documents a customer's approval to be named. Nothing is fetched.
 */

export interface BuyerSource extends SourceRecord {
  competitorName?: string;
  customerApproval: boolean;
}

const COMPETITOR_MARK = /^\s*\[(?:competitor|wettbewerber|wettbewerb)\s*:\s*([^\]]{2,80})\]\s*$/i;
const APPROVAL_MARK = /^\s*\[(?:customer approval|kundenfreigabe)\]\s*$/i;
const TITLE_LINE = /^\s*([^|\n]{1,160}?)\s*\|\s*(https?:\/\/\S{3,500})\s*$/i;

export function parseEvidence(text: string | undefined, tenantId: string): BuyerSource[] {
  if (!text) return [];
  const blocks = text
    .replace(/\r\n?/g, "\n")
    .split(/^\s*-{3,}\s*$/m)
    .map((b) => b.trim())
    .filter(Boolean)
    .slice(0, 20);
  return blocks.map((block, i) => {
    let lines = block.split("\n");
    let competitorName: string | undefined;
    let customerApproval = false;
    let title = `Beleg ${i + 1}`;
    let url: string | null = null;
    // Header lines (title, markers) come first, in any order.
    for (let guard = 0; guard < 3 && lines.length > 1; guard++) {
      const first = lines[0]!;
      const c = COMPETITOR_MARK.exec(first);
      const t = TITLE_LINE.exec(first);
      if (c) competitorName = c[1]!.trim();
      else if (APPROVAL_MARK.test(first)) customerApproval = true;
      else if (t) {
        title = t[1]!.trim();
        url = t[2]!;
      } else break;
      lines = lines.slice(1);
    }
    return {
      id: `src-${i + 1}`,
      tenantId,
      title,
      url,
      status: "active" as const,
      content: lines.join("\n").trim(),
      isSynthetic: false,
      competitorName,
      customerApproval,
    };
  });
}

/** Sentences of a text, keeping the original wording (used for excerpts and for the copy). */
export function sentences(text: string): string[] {
  return text
    .replace(/\r\n?/g, "\n")
    .split(/\n+/)
    .flatMap((line) => line.split(/(?<=[.!?])\s+(?=[A-ZÄÖÜ0-9„"(])/))
    .map((s) => s.trim())
    .filter((s) => s.length > 0);
}

const STOP = new Set(
  "der die das und oder mit für von bei auf aus ein eine einer eines einem einen ist sind wird werden im in zu zum zur den dem des als auch nicht nur wie so the a an and or of for to in on with by is are be at as it this that our your ihre ihr unser unsere wir sie".split(" "),
);
const tokens = (s: string) =>
  normaliseText(s)
    .split(/[^\p{L}\p{N}%]+/u)
    .filter((t) => t.length > 2 && !STOP.has(t));
const numbers = (s: string) => new Set((s.match(/\d+(?:[.,]\d+)?/g) ?? []).map((n) => n.replace(",", ".")));

/**
 * The source sentence that best supports a statement: every number of the
 * statement must appear in it, and at least 40 % of the statement's content words.
 * Returns the sentence verbatim, so gate G4 finds it in the stored source.
 */
export function bestExcerpt(statement: string, source: SourceRecord): string | null {
  const want = new Set(tokens(statement));
  const nums = numbers(statement);
  if (want.size === 0) return null;
  let best: { s: string; score: number } | null = null;
  for (const s of sentences(source.content)) {
    if (s.length < 12) continue;
    const have = numbers(s);
    if ([...nums].some((n) => !have.has(n))) continue;
    const t = new Set(tokens(s));
    const overlap = [...want].filter((w) => t.has(w)).length / want.size;
    if (overlap >= 0.4 && (!best || overlap > best.score)) best = { s, score: overlap };
  }
  return best?.s ?? null;
}
