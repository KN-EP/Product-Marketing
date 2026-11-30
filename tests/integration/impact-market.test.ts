/**
 * M13f + M14b + M16b against a REAL Postgres (TEST_DATABASE_URL), simulated LLM
 * mode only: market signals (record, contact-data guard, impact), the watcher
 * (allow-list, baseline, change → proposed signal, human decision), the
 * market_insight run (gates, idempotency, tenant isolation) and the PMM impact
 * report (computed per tenant, CSV export, pages render).
 */
import { randomBytes, randomUUID } from "node:crypto";
import { getAccessFallbackHTTPStatus, isHTTPAccessFallbackError } from "next/dist/client/components/http-access-fallback/http-access-fallback";
import type { z } from "zod";
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";

const jar = vi.hoisted(() => ({}) as { userId?: string; tenantId?: string });
vi.mock("@/server/auth/session", () => ({
  getSession: async () => {
    const s = {
      userId: jar.userId,
      tenantId: jar.tenantId,
      async save() {
        jar.userId = s.userId;
        jar.tenantId = s.tenantId;
      },
      destroy() {
        delete jar.userId;
        delete jar.tenantId;
      },
    };
    return s;
  },
}));

import MarketPage from "@/app/(app)/market/page";
import ImpactPage from "@/app/(app)/impact/page";
import { exportImpactCsvAction } from "@/app/actions/impact";
import { addCompetitorWatchAction, decideMarketSignalAction, recordMarketSignalAction } from "@/app/actions/market";
import { decideAction } from "@/app/actions/review";
import { startWorkflowAction } from "@/app/actions/workflow";
import { checkCompetitorWatches, decideMarketSignal, recordMarketSignal, type PageFetcher } from "@/server/market/service";
import { pmmImpact } from "@/server/impact/service";
import { DEMO_TENANT_ID, OTHER_TENANT_ID } from "@/demo/fixtures";
import type { Actor, Role } from "@/domain/actor";
import { getDb } from "@/server/db";
import { resetRateLimits } from "@/server/http/rate-limit";
import { SimulatedProvider } from "@/server/llm/simulated";
import type { LlmProvider } from "@/server/llm/types";
import { InProcessOrchestrator } from "@/server/workflow/orchestrator";
import { SEED_IDS, seed } from "../../prisma/seed";
import { approveStrategy } from "./strategy-helpers";

const A = SEED_IDS[DEMO_TENANT_ID];
const B = SEED_IDS[OTHER_TENANT_ID];
const PASSWORD = randomBytes(18).toString("base64url");
const actor = (prefix: "usr_demo" | "usr_other", role: Role): Actor => ({
  kind: "human",
  userId: `${prefix}_${role}`,
  tenantId: prefix === "usr_demo" ? DEMO_TENANT_ID : OTHER_TENANT_ID,
  role,
});
const signInAs = (a: Actor) => {
  jar.userId = a.userId!;
  jar.tenantId = a.tenantId;
};
const EDITOR_A = actor("usr_demo", "editor");
const REVIEWER_A = actor("usr_demo", "reviewer");
const VIEWER_A: Actor = { ...EDITOR_A, role: "viewer" };

const SEEDED_ASSETS = [A.asset, B.asset];
async function resetData() {
  const db = getDb();
  const tenants = { in: [DEMO_TENANT_ID, OTHER_TENANT_ID] };
  await db.marketSignal.deleteMany({ where: { tenantId: tenants, id: { notIn: ["msig_demo_a_release", "msig_demo_sales_feedback"] } } });
  await db.competitorWatch.deleteMany({ where: { tenantId: tenants } });
  await db.approval.deleteMany({ where: { tenantId: tenants, assetVersion: { assetId: { notIn: SEEDED_ASSETS } } } });
  await db.assetVersion.deleteMany({ where: { tenantId: tenants, assetId: { notIn: SEEDED_ASSETS } } });
  await db.asset.deleteMany({ where: { tenantId: tenants, id: { notIn: SEEDED_ASSETS } } });
  await db.workflowRun.deleteMany({ where: { tenantId: tenants } });
}

const orchestrator = (provider: () => LlmProvider = () => new SimulatedProvider()) => new InProcessOrchestrator({ db: getDb(), provider });

async function render(page: () => Promise<unknown>): Promise<{ rendered: true } | { status: number }> {
  try {
    await page();
    return { rendered: true };
  } catch (e) {
    if (isHTTPAccessFallbackError(e)) return { status: getAccessFallbackHTTPStatus(e) };
    throw e;
  }
}

const COMP_A = A.competitors[0]!;
const signal = (extra: Record<string, unknown> = {}) => ({
  kind: "competitor_messaging",
  competitorId: COMP_A,
  title: "[SYNTHETIC] Competitor A changes its homepage claim",
  summary: "[SYNTHETIC] The homepage now leads with an AI inventory message.",
  excerpt: "Competitor A homepage (synthetic): one inventory for every AI system in your company.",
  observedOn: "2026-11-28",
  ...extra,
});

beforeAll(async () => {
  await seed(getDb(), { password: PASSWORD });
});
afterAll(async () => {
  await resetData();
  await getDb().$disconnect();
});
beforeEach(async () => {
  resetRateLimits();
  delete jar.userId;
  delete jar.tenantId;
  await resetData();
});

describe("market signals (M14b)", () => {
  it("an editor records a signal: excerpt stored as source, impact computed, audited", async () => {
    signInAs(EDITOR_A);
    const r = (await recordMarketSignalAction(signal())) as { ok: boolean; data: { signalId: string; impact: { competitorId: string; evidenceToRecheck: string[] } } };
    expect(r.ok).toBe(true);
    expect(r.data.impact.competitorId).toBe(COMP_A);
    const row = await getDb().marketSignal.findUniqueOrThrow({ where: { id: r.data.signalId }, include: { source: true } });
    expect(row).toMatchObject({ tenantId: DEMO_TENANT_ID, status: "confirmed" });
    expect(row.source.content).toContain("one inventory for every AI system");
    expect(await getDb().auditEvent.count({ where: { tenantId: DEMO_TENANT_ID, entityId: row.id, action: "market.signal_recorded" } })).toBe(1);
  });

  it("refuses contact data (400), a foreign competitor (404), injected keys (400) and viewers (403)", async () => {
    signInAs(EDITOR_A);
    expect(await recordMarketSignalAction(signal({ kind: "sales_feedback", competitorId: "", excerpt: "Feedback from max.mustermann@example.com about the register and pricing." }))).toMatchObject({ ok: false, status: 400, error: "contact_data" });
    expect(await recordMarketSignalAction(signal({ competitorId: B.competitors[0] }))).toMatchObject({ ok: false, status: 404 });
    expect(await recordMarketSignalAction(signal({ tenantId: OTHER_TENANT_ID }))).toMatchObject({ ok: false, status: 400 });
    await expect(recordMarketSignal(VIEWER_A, getDb(), signal())).rejects.toMatchObject({ status: 403 });
  });
});

describe("competitor watcher (M16b)", () => {
  const pages: string[] = [];
  const fetcher: PageFetcher = async () => ({ status: 200, contentType: "text/html; charset=utf-8", body: pages.at(-1)! });

  it("allow-list, baseline, unchanged, change → proposed signal → a person confirms (impact) — never twice", async () => {
    signInAs(EDITOR_A);
    expect(await addCompetitorWatchAction({ competitorId: COMP_A, url: "https://evil.example/page", label: "Elsewhere" })).toMatchObject({ ok: false, status: 400, error: "not_allowed" });
    expect(await addCompetitorWatchAction({ competitorId: B.competitors[0], url: "https://competitor-a.example/pricing", label: "Pricing" })).toMatchObject({ ok: false, status: 404 });
    const w = (await addCompetitorWatchAction({ competitorId: COMP_A, url: "https://competitor-a.example/pricing", label: "Pricing" })) as { ok: boolean; data: { watchId: string } };
    expect(w.ok).toBe(true);
    expect(await addCompetitorWatchAction({ competitorId: COMP_A, url: "https://competitor-a.example/pricing", label: "Pricing" })).toMatchObject({ ok: false, status: 409 });

    pages.push("<html><body><h1>Pricing</h1><p>Starter plan for small teams</p></body></html>");
    expect((await checkCompetitorWatches(EDITOR_A, getDb(), fetcher)).map((r) => r.outcome)).toEqual(["baseline"]);
    expect((await checkCompetitorWatches(EDITOR_A, getDb(), fetcher)).map((r) => r.outcome)).toEqual(["unchanged"]);
    pages.push("<html><body><h1>Pricing</h1><p>Starter plan for small teams</p><p>New: AI inventory add-on included in every plan</p></body></html>");
    const [changed] = await checkCompetitorWatches(EDITOR_A, getDb(), fetcher);
    expect(changed).toMatchObject({ outcome: "changed" });
    const proposed = await getDb().marketSignal.findUniqueOrThrow({ where: { id: changed!.signalId! }, include: { source: true } });
    expect(proposed).toMatchObject({ status: "proposed", watchId: w.data.watchId, recordedById: null, impact: null });
    expect(proposed.summary).toContain("AI inventory add-on included in every plan");

    // Proposed signals are not used by the insight run until confirmed.
    const before = await getDb().marketSignal.count({ where: { tenantId: DEMO_TENANT_ID, status: "confirmed" } });
    expect(await decideMarketSignalAction({ signalId: proposed.id, decision: "confirm" })).toMatchObject({ ok: true, data: { status: "confirmed" } });
    expect(await getDb().marketSignal.count({ where: { tenantId: DEMO_TENANT_ID, status: "confirmed" } })).toBe(before + 1);
    expect((await getDb().marketSignal.findUniqueOrThrow({ where: { id: proposed.id } })).impact).toMatchObject({ competitorId: COMP_A });
    expect(await decideMarketSignalAction({ signalId: proposed.id, decision: "dismiss" })).toMatchObject({ ok: false, status: 409 });

    signInAs(actor("usr_other", "editor"));
    expect(await decideMarketSignalAction({ signalId: proposed.id, decision: "dismiss" })).toMatchObject({ ok: false, status: 404 });
    await expect(checkCompetitorWatches(VIEWER_A, getDb(), fetcher)).rejects.toMatchObject({ status: 403 });
    await expect(decideMarketSignal(VIEWER_A, getDb(), { signalId: proposed.id, decision: "dismiss" })).rejects.toMatchObject({ status: 403 });
  });

  it("a fetch error or non-HTML page is recorded on the watch, nothing is proposed", async () => {
    signInAs(EDITOR_A);
    await addCompetitorWatchAction({ competitorId: COMP_A, url: "https://competitor-a.example/feed", label: "Feed" });
    const res = await checkCompetitorWatches(EDITOR_A, getDb(), async () => ({ status: 200, contentType: "application/pdf", body: "%PDF" }));
    expect(res[0]).toMatchObject({ outcome: "error" });
    expect(await getDb().marketSignal.count({ where: { tenantId: DEMO_TENANT_ID, status: "proposed" } })).toBe(0);
  });
});

describe("market_insight run (M14b)", () => {
  it("builds the brief from confirmed signals; gates pass; idempotent until a new signal; other tenant 409", async () => {
    const o = orchestrator();
    const { run } = await o.start(EDITOR_A, { kind: "market_insight" });
    const done = await o.execute(EDITOR_A, run.id);
    expect(done.status).toBe("completed");
    const out = (await o.get(EDITOR_A, run.id)).outputs[0]!;
    expect(out).toMatchObject({ assetType: "market_insight_brief", gatesPassed: true });
    const v = await getDb().assetVersion.findUniqueOrThrow({ where: { id: out.versionId } });
    expect((v.content as { signals: { id: string }[] }).signals.map((s) => s.id).sort()).toEqual(["msig_demo_a_release", "msig_demo_sales_feedback"]);

    expect((await o.start(EDITOR_A, { kind: "market_insight" })).run.id).toBe(run.id);
    signInAs(EDITOR_A);
    await recordMarketSignalAction(signal());
    const again = await o.start(EDITOR_A, { kind: "market_insight" });
    expect(again.run.id).not.toBe(run.id);
    await o.execute(EDITOR_A, again.run.id);

    signInAs(actor("usr_other", "editor"));
    expect(await startWorkflowAction({ kind: "market_insight", requestNonce: randomUUID() })).toMatchObject({ ok: false, status: 409, error: "no_signals" });
    expect(await startWorkflowAction({ kind: "market_insight", competitorId: COMP_A, requestNonce: randomUUID() })).toMatchObject({ ok: false, status: 404 });

    signInAs(EDITOR_A);
    expect(await render(() => MarketPage())).toEqual({ rendered: true });
  });
});

describe("PMM impact (M13f)", () => {
  it("computed per tenant from approvals; CSV export; the page renders", async () => {
    await approveStrategy(EDITOR_A, A.campaign);
    const a = await pmmImpact(EDITOR_A, getDb());
    expect(a.deliverables.approved).toBeGreaterThanOrEqual(1);
    expect(a.speed.sample).toBe(a.deliverables.approved);
    const b = await pmmImpact(actor("usr_other", "editor"), getDb());
    expect(b.deliverables.approved).toBe(0);

    signInAs(REVIEWER_A);
    const csv = (await exportImpactCsvAction({})) as { ok: boolean; data: { csv: string } };
    expect(csv.ok).toBe(true);
    expect(csv.data.csv).toContain("Deliverables approved,");
    expect(await exportImpactCsvAction({ since: "30.11.2026" })).toMatchObject({ ok: false, status: 400 });
    expect(await render(() => ImpactPage({ searchParams: Promise.resolve({ since: "2026-01-01" }) }))).toEqual({ rendered: true });
  });
});
