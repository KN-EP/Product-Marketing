/**
 * SYNTHETIC simulated output of the market insight agent (M14b) and the demo's
 * synthetic market signals. The simulated brief is built from the signals in
 * the prompt: one insight per signal (quoting the first line of the signal's
 * source verbatim, so gates G4 and G20 pass) and recommendations that only name
 * assets from the computed impact. Nothing here describes a real company.
 */

type Kind = "fact" | "interpretation" | "hypothesis" | "suggestion";
const S = (text: string, kind: Kind, extra: Partial<{ evidence: { sourceId: string; excerpt: string }[] }> = {}) => ({
  text,
  kind,
  claimIds: [],
  evidence: [],
  competitorEvidenceIds: [],
  regulatory: false,
  comparative: false,
  ...extra,
});

interface PromptSignal {
  id: string;
  kind: string;
  title: string;
  competitor: string | null;
  sourceId: string;
}

function sourceFirstLine(user: string, sourceId: string): string | null {
  const m = user.match(new RegExp(`<source id="${sourceId.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}"[^>]*>\\n([^\\n]+)`));
  const line = m?.[1]?.trim();
  return line ? line.slice(0, 300) : null;
}

export function simulatedMarketInsight(user: string): unknown {
  const m = user.match(/<market_signals[^>]*>\n([\s\S]*?)\n<\/market_signals>/);
  const data = m ? (JSON.parse(m[1]!) as { signals: PromptSignal[]; impact: { affectedAssets: { assetId: string; title: string }[]; evidenceToRecheck: string[] } }) : null;
  const signals = data?.signals ?? [];
  const first = signals[0];
  const insights = signals.slice(0, 6).map((s) => {
    const excerpt = sourceFirstLine(user, s.sourceId);
    return {
      heading: `${s.competitor ?? "Market"}: ${s.title}`.slice(0, 160),
      statement: excerpt
        ? S(`Per the recorded signal: ${excerpt}`, "interpretation", { evidence: [{ sourceId: s.sourceId, excerpt }] })
        : S(`Recorded signal: ${s.title} — excerpt to be checked.`, "hypothesis"),
      signalIds: [s.id],
    };
  });
  const affected = (data?.impact.affectedAssets ?? []).slice(0, 3).map((a) => a.assetId);
  return {
    schemaVersion: "market_insight_brief.v1",
    title: "[SYNTHETIC] Market & competitive insight brief",
    summary: S(
      signals.length === 1
        ? "One confirmed signal in the period — an observation, not yet a trend."
        : `${signals.length} confirmed signals in the period; see the insights for what each one says.`,
      "interpretation",
    ),
    insights: insights.length ? insights : [{ heading: "No signals", statement: S("No confirmed signals.", "interpretation"), signalIds: ["none"] }],
    recommendations: first
      ? [
          {
            area: affected.length ? "battlecard" : "talking_points",
            statement: S(
              affected.length
                ? "Review the affected battlecard and talking points against the new signal before the next customer conversation; re-check the competitor evidence it cites."
                : "Brief sales on the signal and collect how customers react before changing the positioning.",
              "suggestion",
            ),
            signalIds: [first.id],
            affectedAssetIds: affected,
          },
          { area: "product_feedback", statement: S("Share the signal with product management as input for the next roadmap review.", "suggestion"), signalIds: [first.id], affectedAssetIds: [] },
        ]
      : [{ area: "talking_points", statement: S("Record signals first.", "suggestion"), signalIds: ["none"], affectedAssetIds: [] }],
    openQuestions: ["Does sales see the same pattern in open opportunities?"],
    approvalChecklist: ["Every insight names its signal", "No competitor capability or price stated beyond the signal excerpt", "Battlecard changes reviewed by product marketing"],
  };
}

/** Demo tenant: two synthetic signals about the synthetic competitor A (seeded). */
export const DEMO_SIGNALS = [
  {
    id: "msig_demo_a_release",
    kind: "competitor_release" as const,
    title: "[SYNTHETIC] Competitor A announces an AI inventory add-on",
    summary: "[SYNTHETIC] Competitor A's release notes announce an add-on that lists AI systems per department.",
    excerpt: "Competitor A release notes (synthetic): the new inventory add-on lists AI systems per department and exports them as a spreadsheet.",
    observedOffsetDays: -10,
  },
  {
    id: "msig_demo_sales_feedback",
    kind: "sales_feedback" as const,
    title: "[SYNTHETIC] Prospects ask how the register differs from a spreadsheet",
    summary: "[SYNTHETIC] Three account executives report the same question in first meetings.",
    excerpt: "Sales feedback (synthetic, pseudonymised): in first meetings prospects ask how the register differs from the spreadsheet they already keep.",
    observedOffsetDays: -5,
  },
];
