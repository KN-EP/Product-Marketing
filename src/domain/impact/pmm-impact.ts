import { ENABLEMENT_CATALOG, isEnablementType } from "../schemas/enablement";
import type { KpiResult } from "../schemas/performance";
import type { WinLossStats } from "../schemas/research";

/**
 * M13f — measurable contribution of product marketing. Deterministic: every
 * number is computed here from the approval log, the asset versions, the
 * consented win/loss interviews, the human launch decisions and the imported
 * KPI measurements. No model is involved, so nothing here can be invented.
 * Like all reports it shows what was recorded in the Street, not what caused
 * a market result (no attribution).
 */

export interface ImpactVersion {
  id: string;
  versionNumber: number;
  createdAt: Date;
  generationMode: string;
  gatesPassed: boolean;
}
export interface ImpactApproval {
  assetVersionId: string;
  decision: "approved" | "changes_requested" | "rejected" | string;
  createdAt: Date;
}
export interface ImpactAsset {
  id: string;
  type: string;
  createdAt: Date;
  versions: readonly ImpactVersion[];
  approvals: readonly ImpactApproval[];
}
export interface PmmImpactInput {
  asOf: string;
  /** Only assets created on or after this day (YYYY-MM-DD); null = all. */
  since: string | null;
  assets: readonly ImpactAsset[];
  winLoss: WinLossStats | null;
  launchDecisions: { go: number; noGo: number };
  campaignKpis: readonly { campaignId: string; campaignName: string; results: readonly KpiResult[] }[];
}

export type DeliverableGroup =
  | "foundation"
  | "strategy"
  | "campaign"
  | "assets"
  | "sales_toolkit"
  | "ongoing_comms"
  | "release_launch"
  | "research_market"
  | "performance";

export const GROUP_LABEL: Record<DeliverableGroup, string> = {
  foundation: "Messaging, battlecards, regulatory briefs",
  strategy: "Use cases & GTM strategy",
  campaign: "Campaign packages",
  assets: "Product & conversion assets",
  sales_toolkit: "Sales toolkit & training",
  ongoing_comms: "Ongoing product communication",
  release_launch: "Release & launch",
  research_market: "Win/loss, market & regulatory briefs",
  performance: "Performance reviews",
};

const FIXED: Record<string, DeliverableGroup> = {
  messaging_framework: "foundation",
  competitive_battlecard: "foundation",
  regulatory_gtm_brief: "foundation",
  use_case_map: "strategy",
  gtm_strategy_brief: "strategy",
  campaign_plan: "campaign",
  content_matrix: "campaign",
  sales_play: "campaign",
  release_communication_plan: "release_launch",
  launch_plan: "release_launch",
  win_loss_synthesis: "research_market",
  regulatory_change_brief: "research_market",
  market_insight_brief: "research_market",
  performance_review: "performance",
};

export function groupOf(type: string): DeliverableGroup | null {
  if (isEnablementType(type)) return ENABLEMENT_CATALOG[type].group;
  return FIXED[type] ?? null;
}

const HOUR = 3_600_000;
const round1 = (v: number) => Math.round(v * 10) / 10;
const pct = (part: number, whole: number) => (whole === 0 ? null : Math.round((part / whole) * 100));

/** Nearest-rank percentile of a sorted copy; null for an empty list. */
export function percentile(values: readonly number[], p: number): number | null {
  if (values.length === 0) return null;
  const xs = [...values].sort((a, b) => a - b);
  const rank = Math.max(1, Math.ceil((p / 100) * xs.length));
  return xs[rank - 1]!;
}

export interface PmmImpact {
  asOf: string;
  since: string | null;
  deliverables: {
    created: number;
    approved: number;
    inReview: number;
    approvedByGroup: { group: DeliverableGroup; label: string; approved: number }[];
  };
  speed: {
    /** Hours from the first version to the first approval, approved deliverables only. */
    medianHoursToApproval: number | null;
    p75HoursToApproval: number | null;
    sample: number;
  };
  quality: {
    /** Approved on version 1, in percent of approved deliverables. */
    firstPassApprovalPct: number | null;
    medianVersionsToApproval: number | null;
    changesRequested: number;
    /** Versions the automated gates blocked before anything was approved. */
    gateBlockedVersions: number;
    /** Approved versions a person edited, in percent of approved deliverables. */
    humanEditedApprovedPct: number | null;
  };
  winLoss: { interviews: number; won: number; lost: number; winRatePct: number | null } | null;
  launches: { go: number; noGo: number };
  kpis: { campaigns: number; onTrack: number; atRisk: number; offTrack: number; noData: number };
}

export function computePmmImpact(input: PmmImpactInput): PmmImpact {
  const since = input.since ? Date.parse(`${input.since}T00:00:00Z`) : null;
  const assets = input.assets.filter((a) => groupOf(a.type) && (since === null || a.createdAt.getTime() >= since));

  const hours: number[] = [];
  const versionsToApproval: number[] = [];
  let firstPass = 0;
  let humanEdited = 0;
  let changesRequested = 0;
  let gateBlocked = 0;
  let inReview = 0;
  const byGroup = new Map<DeliverableGroup, number>();

  for (const a of assets) {
    const versions = [...a.versions].sort((x, y) => x.versionNumber - y.versionNumber);
    const byId = new Map(versions.map((v) => [v.id, v] as const));
    const approvals = [...a.approvals].sort((x, y) => x.createdAt.getTime() - y.createdAt.getTime());
    changesRequested += approvals.filter((d) => d.decision === "changes_requested").length;
    const firstApproval = approvals.find((d) => d.decision === "approved" && byId.has(d.assetVersionId));
    const cutoff = firstApproval ? byId.get(firstApproval.assetVersionId)!.versionNumber : Infinity;
    gateBlocked += versions.filter((v) => !v.gatesPassed && v.versionNumber <= cutoff).length;
    if (!firstApproval) {
      if (approvals.length === 0 && versions.length > 0) inReview += 1;
      continue;
    }
    const approvedVersion = byId.get(firstApproval.assetVersionId)!;
    const first = versions[0]!;
    hours.push(round1(Math.max(0, firstApproval.createdAt.getTime() - first.createdAt.getTime()) / HOUR));
    versionsToApproval.push(approvedVersion.versionNumber);
    if (approvedVersion.versionNumber === 1) firstPass += 1;
    if (approvedVersion.generationMode === "human_edit") humanEdited += 1;
    const g = groupOf(a.type)!;
    byGroup.set(g, (byGroup.get(g) ?? 0) + 1);
  }

  const approved = hours.length;
  const kpiResults = input.campaignKpis.flatMap((c) => c.results);
  const count = (s: string) => kpiResults.filter((r) => r.status === s).length;

  return {
    asOf: input.asOf,
    since: input.since,
    deliverables: {
      created: assets.length,
      approved,
      inReview,
      approvedByGroup: (Object.keys(GROUP_LABEL) as DeliverableGroup[])
        .map((group) => ({ group, label: GROUP_LABEL[group], approved: byGroup.get(group) ?? 0 }))
        .filter((g) => g.approved > 0),
    },
    speed: { medianHoursToApproval: percentile(hours, 50), p75HoursToApproval: percentile(hours, 75), sample: approved },
    quality: {
      firstPassApprovalPct: pct(firstPass, approved),
      medianVersionsToApproval: percentile(versionsToApproval, 50),
      changesRequested,
      gateBlockedVersions: gateBlocked,
      humanEditedApprovedPct: pct(humanEdited, approved),
    },
    winLoss: input.winLoss
      ? { interviews: input.winLoss.interviews, won: input.winLoss.won, lost: input.winLoss.lost, winRatePct: input.winLoss.winRatePct }
      : null,
    launches: input.launchDecisions,
    kpis: {
      campaigns: input.campaignKpis.filter((c) => c.results.length > 0).length,
      onTrack: count("on_track"),
      atRisk: count("at_risk"),
      offTrack: count("off_track"),
      noData: count("no_data"),
    },
  };
}

/** One row per metric with its definition — the CSV export and the page share it. */
export function impactRows(r: PmmImpact): { metric: string; value: string; definition: string }[] {
  const v = (x: number | null, unit = "") => (x === null ? "—" : `${x}${unit}`);
  return [
    { metric: "Deliverables created", value: String(r.deliverables.created), definition: "Reviewable deliverables generated in the period (internal input briefs excluded)." },
    { metric: "Deliverables approved", value: String(r.deliverables.approved), definition: "Deliverables with at least one human approval." },
    { metric: "Waiting for a first decision", value: String(r.deliverables.inReview), definition: "Deliverables without any review decision yet." },
    { metric: "Median time to approval", value: v(r.speed.medianHoursToApproval, " h"), definition: "From the first version to the first approval, approved deliverables only." },
    { metric: "75th percentile time to approval", value: v(r.speed.p75HoursToApproval, " h"), definition: "Three quarters of the approved deliverables were approved within this time." },
    { metric: "Approved on the first version", value: v(r.quality.firstPassApprovalPct, " %"), definition: "Share of approved deliverables whose version 1 was approved." },
    { metric: "Median versions to approval", value: v(r.quality.medianVersionsToApproval), definition: "Correction loops: the version number that was approved." },
    { metric: "Changes requested", value: String(r.quality.changesRequested), definition: "Review decisions that asked for changes." },
    { metric: "Versions blocked by the gates", value: String(r.quality.gateBlockedVersions), definition: "Versions with a critical gate finding before approval — errors caught before anything left the house." },
    { metric: "Approved after a human edit", value: v(r.quality.humanEditedApprovedPct, " %"), definition: "Share of approved deliverables whose approved version a person edited." },
    { metric: "Win rate (consented interviews)", value: r.winLoss ? v(r.winLoss.winRatePct, " %") : "—", definition: "Won / (won + lost) over interviews with granted consent; from the win/loss station." },
    { metric: "Launch decisions go / no-go", value: `${r.launches.go} / ${r.launches.noGo}`, definition: "Human launch decisions recorded with the computed readiness." },
    { metric: "Campaign KPIs on track / at risk / off track", value: `${r.kpis.onTrack} / ${r.kpis.atRisk} / ${r.kpis.offTrack}`, definition: "Imported KPI measurements against target and pace (station 11), all campaigns." },
  ];
}

export function impactCsv(r: PmmImpact): string {
  const esc = (s: string) => (/[",\n;]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s);
  const head = `# PMM impact as of ${r.asOf}${r.since ? ` since ${r.since}` : ""} — computed from the Street's records, no attribution`;
  return [head, "metric,value,definition", ...impactRows(r).map((x) => [x.metric, x.value, x.definition].map(esc).join(","))].join("\n") + "\n";
}
