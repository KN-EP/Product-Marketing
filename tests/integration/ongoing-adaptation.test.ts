/**
 * M13c + M13d against a REAL Postgres (TEST_DATABASE_URL), simulated LLM mode
 * only: ongoing product communication deliverables and the adaptation of an
 * APPROVED deliverable (repurpose and/or localise) — source checks, server-
 * written provenance, gate G18, idempotency per source/language, edits keep
 * the provenance, tenant isolation.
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

import CampaignPage from "@/app/(app)/campaigns/[id]/page";
import AssetPage from "@/app/(app)/assets/[id]/page";
import { createDraftVersionAction, decideAction, exportMarkdownAction, submitForReviewAction } from "@/app/actions/review";
import { startWorkflowAction } from "@/app/actions/workflow";
import { SIMULATED_ONE_PAGER_CORRECTED } from "@/demo/enablement-fixtures";
import { DEMO_TENANT_ID, OTHER_TENANT_ID } from "@/demo/fixtures";
import type { Actor, Role } from "@/domain/actor";
import { getDb } from "@/server/db";
import { resetRateLimits } from "@/server/http/rate-limit";
import { SimulatedProvider } from "@/server/llm/simulated";
import type { GenerateOptions, LlmProvider, LlmResult, OutputSpec, RenderedPrompt } from "@/server/llm/types";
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
  await db.approval.deleteMany({ where: { tenantId: tenants, assetVersion: { assetId: { notIn: SEEDED_ASSETS } } } });
  await db.assetVersion.deleteMany({ where: { tenantId: tenants, assetId: { notIn: SEEDED_ASSETS } } });
  await db.asset.deleteMany({ where: { tenantId: tenants, id: { notIn: SEEDED_ASSETS } } });
  await db.workflowRun.deleteMany({ where: { tenantId: tenants } });
}

class Recording implements LlmProvider {
  readonly mode = "simulated" as const;
  readonly external = false;
  readonly modelId = "recording";
  readonly maxTokens = 0;
  readonly prompts: RenderedPrompt[] = [];
  private readonly sim = new SimulatedProvider();
  generate<S extends z.ZodType>(spec: OutputSpec<S>, prompt: RenderedPrompt, opts: GenerateOptions): Promise<LlmResult<z.infer<S>>> {
    this.prompts.push(prompt);
    return this.sim.generate(spec, prompt, opts);
  }
}

const orchestrator = (provider: () => LlmProvider = () => new SimulatedProvider()) => new InProcessOrchestrator({ db: getDb(), provider });

async function runAsset(deliverableType: string, provider?: () => LlmProvider, extra: Record<string, string> = {}) {
  const o = orchestrator(provider);
  const { run } = await o.start(EDITOR_A, { kind: "campaign_asset", campaignId: A.campaign, deliverableType, requestNonce: randomUUID(), ...extra } as never);
  const done = await o.execute(EDITOR_A, run.id);
  return { run: done, details: await o.get(EDITOR_A, run.id) };
}

async function render(page: () => Promise<unknown>): Promise<{ rendered: true } | { status: number }> {
  try {
    await page();
    return { rendered: true };
  } catch (e) {
    if (isHTTPAccessFallbackError(e)) return { status: getAccessFallbackHTTPStatus(e) };
    throw e;
  }
}
const p = (id: string) => ({ params: Promise.resolve({ id }) });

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

describe("campaign_asset: ongoing product communication (M13c)", () => {
  it("newsletter, roadmap update, onboarding guide and messaging update are generated, gated and linked to the campaign", async () => {
    await approveStrategy(EDITOR_A, A.campaign);
    for (const t of ["product_newsletter", "roadmap_update", "onboarding_guide", "messaging_update"]) {
      const { run, details } = await runAsset(t);
      expect(run.status, t).toBe("completed");
      expect(details.outputs[0], t).toMatchObject({ assetType: t, gatesPassed: true });
    }
    signInAs(EDITOR_A);
    expect(await render(() => CampaignPage(p(A.campaign)))).toEqual({ rendered: true });
  });
});

describe("campaign_asset: adaptation of an approved deliverable (M13d)", () => {
  async function approvedSolutionBrief() {
    await approveStrategy(EDITOR_A, A.campaign);
    const out = (await runAsset("solution_brief")).details.outputs[0]!;
    signInAs(REVIEWER_A);
    expect(await decideAction({ assetId: out.assetId, versionId: out.versionId, decision: "approved", expertReviewAcknowledged: true })).toMatchObject({ ok: true });
    return out;
  }

  it("repurposes and localises: same claims, requested type and language, provenance written by the server, gates pass", async () => {
    const src = await approvedSolutionBrief();
    const rec = new Recording();
    const { run, details } = await runAsset("product_newsletter", () => rec, { sourceAssetId: src.assetId, language: "de" });
    expect(run.status).toBe("completed");
    const out = details.outputs[0]!;
    expect(out).toMatchObject({ assetType: "product_newsletter", gatesPassed: true });
    expect(rec.prompts[0]!.user).toContain('<adaptation_source type="solution_brief"');
    expect(rec.prompts[0]!.user).toMatch(/^target_language: de$/m);
    const v = await getDb().assetVersion.findUniqueOrThrow({ where: { id: out.versionId } });
    const content = v.content as { language: string; adaptedFrom: { sourceAssetId: string; sourceVersionId: string; targetLanguage: string; claimIds: string[] } };
    expect(content.language).toBe("de");
    expect(content.adaptedFrom).toMatchObject({ sourceAssetId: src.assetId, sourceVersionId: src.versionId, targetLanguage: "de" });
    expect(content.adaptedFrom.claimIds.length).toBeGreaterThan(0);

    // A human edit cannot drop or widen the server-written provenance.
    signInAs(EDITOR_A);
    const edited = { ...(v.content as object), adaptedFrom: { ...content.adaptedFrom, claimIds: ["clm_doc_pack"] } };
    const r = (await createDraftVersionAction(out.assetId, edited, "human_edit")) as { ok: boolean; data?: { versionId: string } };
    expect(r.ok).toBe(true);
    const v2 = await getDb().assetVersion.findUniqueOrThrow({ where: { id: r.data!.versionId } });
    expect((v2.content as { adaptedFrom: unknown }).adaptedFrom).toEqual(content.adaptedFrom);
  });

  it("idempotent per source and language: same → same run; other language → new run", async () => {
    const src = await approvedSolutionBrief();
    const o = orchestrator();
    const a = await o.start(EDITOR_A, { kind: "campaign_asset", campaignId: A.campaign, deliverableType: "one_pager", sourceAssetId: src.assetId, language: "de" });
    await o.execute(EDITOR_A, a.run.id);
    expect((await o.start(EDITOR_A, { kind: "campaign_asset", campaignId: A.campaign, deliverableType: "one_pager", sourceAssetId: src.assetId, language: "de" })).run.id).toBe(a.run.id);
    const b = await o.start(EDITOR_A, { kind: "campaign_asset", campaignId: A.campaign, deliverableType: "one_pager", sourceAssetId: src.assetId, language: "en" });
    expect(b.run.id).not.toBe(a.run.id);
    await o.execute(EDITOR_A, b.run.id);
    const plain = await o.start(EDITOR_A, { kind: "campaign_asset", campaignId: A.campaign, deliverableType: "one_pager" });
    expect(plain.run.id).not.toBe(a.run.id);
  });

  it("refuses a source that is not approved (409), not adaptable (409) or another tenant's (404)", async () => {
    await approveStrategy(EDITOR_A, A.campaign);
    const draft = (await runAsset("solution_brief")).details.outputs[0]!;
    signInAs(EDITOR_A);
    expect(await startWorkflowAction({ kind: "campaign_asset", campaignId: A.campaign, deliverableType: "one_pager", sourceAssetId: draft.assetId, requestNonce: randomUUID() })).toMatchObject({
      ok: false,
      status: 409,
      error: "source_not_approved",
    });
    const strategy = await getDb().asset.findFirstOrThrow({ where: { tenantId: DEMO_TENANT_ID, type: "gtm_strategy_brief", campaignId: A.campaign } });
    expect(await startWorkflowAction({ kind: "campaign_asset", campaignId: A.campaign, deliverableType: "one_pager", sourceAssetId: strategy.id, requestNonce: randomUUID() })).toMatchObject({
      ok: false,
      status: 409,
      error: "source_not_adaptable",
    });
    expect(await startWorkflowAction({ kind: "campaign_asset", campaignId: A.campaign, deliverableType: "one_pager", sourceAssetId: B.asset, requestNonce: randomUUID() })).toMatchObject({
      ok: false,
      status: 404,
    });
  });
});
