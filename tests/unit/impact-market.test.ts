/**
 * M13f + M14b + M16b unit tests (no DB): the PMM impact computation, market
 * signal input and impact analysis, the watcher helpers (page text, added
 * lines, allow-list), the market insight brief schema, gate G20, the prompt
 * and the pipeline that writes signals and impact from the server.
 */
import { describe, expect, it } from "vitest";
import { DEMO_CLAIMS, DEMO_COMPETITOR_EVIDENCE, DEMO_SOURCES, DEMO_TENANT_ID } from "@/demo/fixtures";
import { simulatedMarketInsight } from "@/demo/market-fixtures";
import { buildSnapshot } from "@/domain/knowledge/snapshot";
import { computePmmImpact, impactCsv, percentile, type ImpactAsset } from "@/domain/impact/pmm-impact";
import { addedLines, analyseSignalImpact, pageText, RecordSignalInput, watchAllowed } from "@/domain/market/signals";
import { runQualityGates } from "@/domain/quality-gates/gates";
import { MarketInsightBriefDraftV1, MarketInsightBriefV1 } from "@/domain/schemas/market";
import type { AgentInput } from "@/server/agents";
import { SimulatedProvider } from "@/server/llm/simulated";
import { AGENT_MARKET_PROMPT, PROMPT_TEMPLATES, renderPrompt } from "@/server/prompts";
import { MARKET_PROMPT_VERSIONS, StartWorkflowInput } from "@/server/workflow/input";
import { CostBudget } from "@/server/workflow/limits";
import { marketSignalsSnapshot } from "@/server/workflow/orchestrator";
import { runMarketInsightPipeline } from "@/server/workflow/pipeline";

const h = (n: number) => new Date(Date.UTC(2026, 10, 1, n));
const v = (id: string, n: number, at: Date, passed = true, mode = "simulated") => ({ id, versionNumber: n, createdAt: at, generationMode: mode, gatesPassed: passed });

describe("M13f PMM impact", () => {
  const assets: ImpactAsset[] = [
    // approved on v1 after 4 h
    { id: "a1", type: "one_pager", createdAt: h(0), versions: [v("a1v1", 1, h(0))], approvals: [{ assetVersionId: "a1v1", decision: "approved", createdAt: h(4) }] },
    // blocked v1, changes requested, human edit v2 approved after 10 h
    {
      id: "a2",
      type: "competitive_battlecard",
      createdAt: h(0),
      versions: [v("a2v1", 1, h(0), false), v("a2v2", 2, h(6), true, "human_edit")],
      approvals: [
        { assetVersionId: "a2v1", decision: "changes_requested", createdAt: h(2) },
        { assetVersionId: "a2v2", decision: "approved", createdAt: h(10) },
      ],
    },
    // waiting
    { id: "a3", type: "roadmap_update", createdAt: h(1), versions: [v("a3v1", 1, h(1))], approvals: [] },
    // internal input brief is ignored
    { id: "a4", type: "product_intelligence_brief", createdAt: h(0), versions: [v("a4v1", 1, h(0))], approvals: [] },
  ];
  const r = computePmmImpact({
    asOf: "2026-11-30",
    since: null,
    assets,
    winLoss: { interviews: 6, excludedWithoutConsent: 1, won: 3, lost: 1, churned: 1, noDecision: 1, winRatePct: 75, reasons: [], competitors: [], segments: [] },
    launchDecisions: { go: 2, noGo: 1 },
    campaignKpis: [{ campaignId: "c", campaignName: "C", results: [{ status: "on_track" }, { status: "at_risk" }] as never }],
  });

  it("counts, speed and quality come from versions and approvals only", () => {
    expect(r.deliverables).toMatchObject({ created: 3, approved: 2, inReview: 1 });
    expect(r.speed).toEqual({ medianHoursToApproval: 4, p75HoursToApproval: 10, sample: 2 });
    expect(r.quality).toEqual({ firstPassApprovalPct: 50, medianVersionsToApproval: 1, changesRequested: 1, gateBlockedVersions: 1, humanEditedApprovedPct: 50 });
    expect(r.deliverables.approvedByGroup.map((g) => g.group).sort()).toEqual(["foundation", "sales_toolkit"]);
    expect(r.winLoss).toEqual({ interviews: 6, won: 3, lost: 1, winRatePct: 75 });
    expect(r.kpis).toMatchObject({ campaigns: 1, onTrack: 1, atRisk: 1 });
  });

  it("filters by period and exports a CSV with a definition per metric", () => {
    expect(computePmmImpact({ asOf: "2026-11-30", since: "2026-12-01", assets, winLoss: null, launchDecisions: { go: 0, noGo: 0 }, campaignKpis: [] }).deliverables.created).toBe(0);
    const csv = impactCsv(r);
    expect(csv.split("\n")[1]).toBe("metric,value,definition");
    expect(csv).toContain("Median time to approval,4 h,");
    expect(csv).toMatch(/no attribution/);
  });

  it("percentile is nearest-rank and null for empty input", () => {
    expect(percentile([], 50)).toBeNull();
    expect(percentile([5, 1, 3], 50)).toBe(3);
    expect(percentile([1, 2, 3, 4], 75)).toBe(3);
  });
});

describe("M14b market signals", () => {
  it("input: competitor kinds need a competitor; https only; strict", () => {
    const ok = { kind: "competitor_release", competitorId: "c1", title: "New add-on", summary: "Competitor launched an add-on.", excerpt: "The new add-on lists AI systems per department.", observedOn: "2026-11-20" };
    expect(RecordSignalInput.safeParse(ok).success).toBe(true);
    expect(RecordSignalInput.safeParse({ ...ok, competitorId: "" }).success).toBe(false);
    expect(RecordSignalInput.safeParse({ ...ok, kind: "market_trend", competitorId: "" }).success).toBe(true);
    expect(RecordSignalInput.safeParse({ ...ok, sourceUrl: "http://x.example" }).success).toBe(false);
    expect(RecordSignalInput.safeParse({ ...ok, tenantId: "t" }).success).toBe(false);
  });

  it("impact: assets citing evidence about the competitor or naming it; approved evidence to re-check", () => {
    const st = (text: string, cev: string[] = []) => ({ text, kind: "fact", claimIds: [], evidence: [], competitorEvidenceIds: cev, kpiRefs: [], regulatory: false, comparative: false });
    const impact = analyseSignalImpact({
      competitor: { id: "cmp_a", name: "Competitor A" },
      competitorEvidence: [
        { id: "e1", competitorId: "cmp_a", state: "approved" },
        { id: "e2", competitorId: "cmp_a", state: "draft" },
        { id: "e3", competitorId: "cmp_b", state: "approved" },
      ],
      assets: [
        { assetId: "x1", title: "Battlecard", state: "approved", versions: [{ versionId: "v", content: { a: st("Unlike them…", ["e1"]) } }] },
        { assetId: "x2", title: "Deck", state: "draft", versions: [{ versionId: "v", content: { a: st("Customers compare us with Competitor A.") } }] },
        { assetId: "x3", title: "Other", state: "draft", versions: [{ versionId: "v", content: { a: st("Competitor AB is unrelated.", ["e3"]) } }] },
      ],
    });
    expect(impact.affectedAssets.map((a) => [a.assetId, a.reasons])).toEqual([
      ["x1", ["cites_competitor_evidence"]],
      ["x2", ["names_competitor"]],
    ]);
    expect(impact.evidenceToRecheck).toEqual(["e1"]);
    expect(analyseSignalImpact({ competitor: null, competitorEvidence: [], assets: [] }).affectedAssets).toEqual([]);
  });

  it("watcher helpers: visible text, added lines, allow-list on the competitor's own website", () => {
    const t = pageText("<html><head><style>x{}</style><script>alert(1)</script></head><body><h1>Pricing</h1><p>Starter &amp; Pro</p><!-- c --></body></html>");
    expect(t).toBe("Pricing\nStarter & Pro");
    expect(addedLines("Line one is here\nLine two is here", "Line one is here\nA brand new line\nLine two is here")).toEqual(["A brand new line"]);
    expect(watchAllowed("https://www.competitor-a.example/pricing", "https://competitor-a.example")).toBe(true);
    expect(watchAllowed("https://docs.competitor-a.example/x", "competitor-a.example")).toBe(true);
    expect(watchAllowed("https://evil.example/competitor-a.example", "https://competitor-a.example")).toBe(false);
    expect(watchAllowed("http://competitor-a.example/", "https://competitor-a.example")).toBe(false);
    expect(watchAllowed("https://169.254.169.254/latest", "https://competitor-a.example")).toBe(false);
    expect(watchAllowed("https://competitor-a.example:8443/", "https://competitor-a.example")).toBe(false);
    expect(watchAllowed("https://competitor-a.example/", null)).toBe(false);
  });
});

describe("M14b market insight brief", () => {
  const kb = buildSnapshot({
    tenantId: DEMO_TENANT_ID,
    sources: [...DEMO_SOURCES, { id: "src_sig", tenantId: DEMO_TENANT_ID, title: "Signal: x", content: "Competitor A now lists AI systems per department.", status: "active", isSynthetic: true, kind: "interview" } as never],
    claims: DEMO_CLAIMS,
    competitorEvidence: DEMO_COMPETITOR_EVIDENCE,
  });
  const snap = marketSignalsSnapshot("2026-11-30", [
    { id: "sig1", kind: "competitor_release", title: "Add-on", observedOn: new Date("2026-11-20T00:00:00Z"), sourceId: "src_sig", competitor: { name: "Competitor A" }, impact: { competitorId: "cmp_a", affectedAssets: [{ assetId: "ast1", title: "Battlecard", state: "approved", reasons: ["names_competitor"] }], evidenceToRecheck: ["cev_a_no_register"] } },
    { id: "sig2", kind: "sales_feedback", title: "Spreadsheet question", observedOn: new Date("2026-11-25T00:00:00Z"), sourceId: "src_sig", competitor: null, impact: null },
  ]);
  const base: AgentInput = {
    snapshot: kb,
    brief: { productName: "Market & competition", notes: "period_days: 90" },
    policy: { tenantId: DEMO_TENANT_ID, externalModelsApproved: true, maxExternalModelClass: "internal" },
    sourceClassifications: ["internal"],
    marketSignals: snap,
  };

  it("snapshot merges impact per asset and lists each signal once", () => {
    expect(snap.signals.map((s) => s.id)).toEqual(["sig1", "sig2"]);
    expect(snap.impact).toEqual({ affectedAssets: [{ assetId: "ast1", title: "Battlecard", reasons: ["names_competitor"] }], evidenceToRecheck: ["cev_a_no_register"] });
  });

  it("the prompt is registered, versioned and carries the signals block", () => {
    expect(PROMPT_TEMPLATES).toContain(AGENT_MARKET_PROMPT);
    expect(MARKET_PROMPT_VERSIONS).toEqual({ "agent-mi.market-insight-brief": "1.0.0" });
    const u = renderPrompt(AGENT_MARKET_PROMPT, { snapshot: kb, brief: base.brief, marketSignals: snap }).user;
    expect(u).toContain('<market_signals as_of="2026-11-30">');
    expect(StartWorkflowInput.safeParse({ kind: "market_insight" }).success).toBe(true);
    expect(StartWorkflowInput.safeParse({ kind: "market_insight", periodDays: 3 }).success).toBe(false);
  });

  it("pipeline: simulated brief + server-written signals and impact passes all gates", async () => {
    const sim = new SimulatedProvider();
    const p = await runMarketInsightPipeline({ ...base, marketSignals: snap }, sim, new CostBudget(1, sim));
    const out = MarketInsightBriefV1.parse(p.results[0]!.output);
    expect(out.signals).toEqual(snap.signals);
    expect(out.recommendations[0]!.affectedAssetIds).toEqual(["ast1"]);
    const r = runQualityGates("market_insight_brief", out, kb);
    expect(r.findings.filter((f) => f.severity === "critical")).toEqual([]);
  });

  it("G20: unknown signals, invented affected assets, fact recommendations and unquoted fact insights are blocked", () => {
    const draft = MarketInsightBriefDraftV1.parse(simulatedMarketInsight(renderPrompt(AGENT_MARKET_PROMPT, { snapshot: kb, brief: base.brief, marketSignals: snap }).user));
    const stored = { ...draft, asOf: snap.asOf, signals: snap.signals, impact: snap.impact };
    const bad = structuredClone(stored);
    bad.insights[0]!.signalIds = ["sig_x"];
    bad.insights[1]!.statement = { ...bad.insights[1]!.statement, kind: "interpretation", evidence: [] };
    bad.recommendations[0]!.affectedAssetIds = ["ast_invented"];
    bad.recommendations[1]!.statement = { ...bad.recommendations[1]!.statement, kind: "fact" };
    const gates = runQualityGates("market_insight_brief", bad, kb).findings.filter((f) => f.severity === "critical").map((f) => `${f.gate}@${f.path}`);
    expect(gates).toEqual(
      expect.arrayContaining([
        "G20_signal_basis@$.insights[0]",
        "G20_signal_basis@$.insights[1].statement",
        "G2_references_exist@$.recommendations[0].affectedAssetIds",
        "G20_signal_basis@$.recommendations[1].statement",
      ]),
    );
  });
});
