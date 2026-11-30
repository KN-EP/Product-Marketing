import type { MarketInsightBrief } from "../schemas/market";

/**
 * M14b gate for the market insight brief. Supporting control only: it never
 * verifies that an interpretation is right.
 *
 * G20 — signal basis: every insight and recommendation names at least one
 * signal from the server-written snapshot (unknown ids are critical); every
 * affected asset a recommendation names comes from the computed impact; a
 * recommendation is never a fact; an insight (unless labelled hypothesis) cites
 * the verbatim excerpt of at least one of its own signals. What a competitor
 * or a customer says is their statement, not a verified fact (G5 blocks facts
 * without an approved claim anyway).
 */
type Add = (gate: "G20_signal_basis" | "G2_references_exist", severity: "critical" | "warning" | "info", path: string, message: string) => void;

export function runMarketGates(data: MarketInsightBrief, add: Add): void {
  const signals = new Map(data.signals.map((s) => [s.id, s] as const));
  const affected = new Set(data.impact.affectedAssets.map((a) => a.assetId));

  data.insights.forEach((ins, i) => {
    const path = `$.insights[${i}]`;
    for (const id of ins.signalIds) if (!signals.has(id)) add("G20_signal_basis", "critical", path, `Unknown or unconfirmed signal: ${id}`);
    if (ins.statement.kind !== "hypothesis") {
      const own = new Set(ins.signalIds.map((id) => signals.get(id)?.sourceId).filter(Boolean));
      const cited = ins.statement.evidence.some((e) => own.has(e.sourceId));
      if (!cited) add("G20_signal_basis", "critical", `${path}.statement`, "An insight must quote the excerpt of one of its signals (or be labelled as hypothesis)");
    }
  });

  data.recommendations.forEach((r, i) => {
    const path = `$.recommendations[${i}]`;
    for (const id of r.signalIds) if (!signals.has(id)) add("G20_signal_basis", "critical", path, `Unknown or unconfirmed signal: ${id}`);
    for (const id of r.affectedAssetIds) {
      if (!affected.has(id)) add("G2_references_exist", "critical", `${path}.affectedAssetIds`, `Asset ${id} is not in the computed impact`);
    }
    if (r.statement.kind === "fact") add("G20_signal_basis", "critical", `${path}.statement`, "A recommendation is a suggestion, never a fact");
  });

  const used = new Set([...data.insights, ...data.recommendations].flatMap((x) => x.signalIds));
  const unused = data.signals.filter((s) => !used.has(s.id));
  if (unused.length) add("G20_signal_basis", "info", "$.signals", `${unused.length} confirmed signal(s) not used: ${unused.map((s) => s.id).slice(0, 5).join(", ")}`);
}
