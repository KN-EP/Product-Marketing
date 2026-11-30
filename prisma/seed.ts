/**
 * Seed: SYNTHETIC demo data only.
 *
 * - "Nordlicht Demo (fiktiv)" from src/demo/fixtures.ts (synthetic; not a
 *   real company's product and implies no approval by any company).
 * - A second synthetic tenant, used to prove tenant isolation.
 * - editor / reviewer / admin per tenant. Passwords: DEMO_USER_PASSWORD.
 *
 * Idempotent (upserts on fixed ids). Runs as the DML-only app role via
 * DATABASE_URL — the seed needs no DDL rights.
 */
import "dotenv/config";
import { createHash } from "node:crypto";
import { pathToFileURL } from "node:url";
import {
  DEMO_CLAIMS,
  DEMO_COMPETITOR_EVIDENCE,
  DEMO_SOURCES,
  DEMO_TENANT_ID,
  DEMO_TENANT_NAME,
  FOREIGN_CLAIM,
  OTHER_TENANT_ID,
  SIMULATED_MESSAGING_FRAMEWORK,
} from "../src/demo/fixtures";
import { buildSnapshot, type ClaimRecord, type SourceRecord } from "../src/domain/knowledge/snapshot";
import { DEMO_INTERVIEWS } from "../src/demo/research-fixtures";
import { DEMO_LAUNCHES } from "../src/demo/launch-fixtures";
import { DEMO_WATCHES } from "../src/demo/regulatory-fixtures";
import { DEMO_SIGNALS } from "../src/demo/market-fixtures";
import { runQualityGates } from "../src/domain/quality-gates/gates";
import type { Role } from "../src/domain/actor";
import { createPrismaClient, type Db } from "../src/server/db/client";
import { hashPassword } from "../src/server/auth/password";

/** [SYNTHETIC] features of the demo AI Governance product and the claims they group. */
export const DEMO_FEATURES = [
  {
    id: "ftr_demo_register",
    name: "[SYNTHETIC] AI system register",
    description: "[SYNTHETIC] Central inventory of AI systems in use.",
    claimIds: ["clm_register"],
  },
  {
    id: "ftr_demo_risk_ownership",
    name: "[SYNTHETIC] Risk category and ownership",
    description: "[SYNTHETIC] Risk category and responsible owner per AI system.",
    claimIds: ["clm_risk_owner", "clm_automated_classification"],
  },
  {
    id: "ftr_demo_doc_pack",
    name: "[SYNTHETIC] Documentation pack",
    description: "[SYNTHETIC] Exportable documentation pack per AI system.",
    claimIds: ["clm_doc_pack"],
  },
  {
    id: "ftr_demo_audit_trail",
    name: "[SYNTHETIC] Approval audit trail",
    description: "[SYNTHETIC] Approvals recorded with reviewer identity and timestamp.",
    claimIds: ["clm_audit_trail"],
  },
] as const;

export const OTHER_TENANT_NAME = "Other Demo Tenant – Synthetic";
const ROLES: Role[] = ["editor", "reviewer", "admin"];

export const SEED_TENANTS = [
  { id: DEMO_TENANT_ID, slug: "nordlicht-demo", name: DEMO_TENANT_NAME, emailDomain: "nordlicht-demo.example", userPrefix: "usr_demo" },
  { id: OTHER_TENANT_ID, slug: "other-demo", name: OTHER_TENANT_NAME, emailDomain: "other-demo.example", userPrefix: "usr_other" },
] as const;

/** Seeded ids the isolation and workflow tests refer to. */
export const SEED_IDS = {
  [DEMO_TENANT_ID]: {
    asset: "ast_demo_messaging",
    claim: DEMO_CLAIMS[0]!.id,
    source: DEMO_SOURCES[0]!.id,
    product: "prd_demo_ai_governance",
    persona: "per_demo_ciso",
    regulatoryTrigger: "rtr_demo_eu_ai_act",
    competitors: ["cmp_a", "cmp_b", "cmp_c"],
    campaign: "cmpg_demo_ai_inventory",
    release: "rel_demo_2_4",
    interview: "wli_demo_a",
    launch: "lnc_demo_ai_monitoring",
    watch: "rwt_demo_high_risk_date",
  },
  [OTHER_TENANT_ID]: {
    asset: "ast_other_brief",
    claim: FOREIGN_CLAIM.id,
    source: "src_other_note",
    product: "prd_other_demo",
    persona: "per_other_buyer",
    regulatoryTrigger: "rtr_other",
    competitors: ["cmp_other_1", "cmp_other_2", "cmp_other_3"],
    campaign: "cmpg_other_demo",
    release: "rel_other_demo",
    interview: "wli_other_a",
    launch: "lnc_other_demo",
    watch: "rwt_other_demo",
  },
} as const;

/** Persona, regulatory trigger and competitors so each tenant can start a run. */
async function upsertRunContext(
  db: Db,
  tenantId: keyof typeof SEED_IDS,
  data: { persona: { name: string; role: string; market: string }; trigger: { name: string; jurisdiction: string; summary: string; sourceIds: string[] }; competitorNames: string[] },
) {
  const ids = SEED_IDS[tenantId];
  const persona = { ...data.persona, goals: ["[SYNTHETIC] goal"], concerns: ["[SYNTHETIC] concern"], isSynthetic: true };
  await db.persona.upsert({ where: { id: ids.persona }, create: { id: ids.persona, tenantId, ...persona }, update: persona });
  await db.regulatoryTrigger.upsert({
    where: { id: ids.regulatoryTrigger },
    create: { id: ids.regulatoryTrigger, tenantId, ...data.trigger },
    update: data.trigger,
  });
  for (const [i, id] of ids.competitors.entries()) {
    const c = { name: data.competitorNames[i]!, isPlaceholder: true };
    await db.competitor.upsert({ where: { id }, create: { id, tenantId, ...c }, update: c });
  }
}

/** Campaign window around today: `before` days ago until `after` days ahead (YYYY-MM-DD, UTC). */
export function seedWindow(before: number, after: number, now = new Date()): { startsOn: string; endsOn: string } {
  const day = (offset: number) => new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), now.getUTCDate() + offset)).toISOString().slice(0, 10);
  return { startsOn: day(-before), endsOn: day(after) };
}

/** A synthetic campaign briefing per tenant (M8): the starting point of the campaign_gtm run. */
async function upsertCampaign(
  db: Db,
  tenantId: keyof typeof SEED_IDS,
  data: {
    name: string;
    type: "demand_generation" | "conversion" | "retention" | "loyalty" | "sales_enablement";
    objective: string;
    market: string;
    communicationChannels: string[];
    salesChannels: string[];
    startsOn?: string;
    endsOn?: string;
    budgetEur?: number;
  },
) {
  const ids = SEED_IDS[tenantId];
  const c = {
    name: data.name,
    type: data.type,
    objective: data.objective,
    productId: ids.product,
    personaId: ids.persona,
    market: data.market,
    communicationChannels: data.communicationChannels,
    salesChannels: data.salesChannels,
    startsOn: data.startsOn ? new Date(`${data.startsOn}T00:00:00Z`) : null,
    endsOn: data.endsOn ? new Date(`${data.endsOn}T00:00:00Z`) : null,
    budgetEur: data.budgetEur ?? null,
    isSynthetic: true,
  };
  await db.campaign.upsert({ where: { id: ids.campaign }, create: { id: ids.campaign, tenantId, ...c }, update: c });
}

/** A synthetic planned release per tenant (M12): the starting point of the release_communication run. */
async function upsertRelease(
  db: Db,
  tenantId: keyof typeof SEED_IDS,
  data: {
    name: string;
    version: string;
    type: "major_release" | "feature_update" | "maintenance_update" | "security_update" | "deprecation";
    plannedOn?: string;
    summary: string;
    changes: string[];
    audiences: string[];
    communicationChannels: string[];
    salesChannels: string[];
  },
) {
  const ids = SEED_IDS[tenantId];
  const r = { ...data, productId: ids.product, plannedOn: data.plannedOn ? new Date(`${data.plannedOn}T00:00:00Z`) : null, isSynthetic: true };
  await db.release.upsert({ where: { id: ids.release }, create: { id: ids.release, tenantId, ...r }, update: r });
}

/**
 * M14: synthetic win/loss interviews. Notes (only with granted consent) are a
 * confidential source of kind "interview". The upsert also restores consent
 * and notes after a demo withdrawal.
 */
async function upsertInterviews(db: Db, tenantId: string) {
  for (const i of DEMO_INTERVIEWS.filter((x) => x.tenantId === tenantId)) {
    if (i.source) {
      const data = {
        kind: "interview" as const,
        classification: "confidential" as const,
        title: i.source.title,
        url: null,
        status: "active" as const,
        content: i.source.content,
        contentHash: sha256(i.source.content),
        isSynthetic: true,
      };
      await db.source.upsert({ where: { id: i.source.id }, create: { id: i.source.id, tenantId, ...data }, update: data });
    }
    const data = {
      productId: i.productId,
      accountLabel: i.accountLabel,
      segment: i.segment,
      outcome: i.outcome,
      decidedOn: new Date(`${seedWindow(30, 0).startsOn}T00:00:00Z`),
      competitorId: i.competitorId,
      reasons: i.reasons,
      primaryReason: i.primaryReason,
      consentStatus: i.consentStatus,
      consentRecordedAt: i.consentStatus === "requested" ? null : new Date(`${seedWindow(30, 0).startsOn}T00:00:00Z`),
      sourceId: i.source?.id ?? null,
      isSynthetic: true,
    };
    await db.winLossInterview.upsert({ where: { id: i.id }, create: { id: i.id, tenantId, ...data }, update: data });
  }
}

/** M15: a synthetic staged launch per tenant; dates relative to the seed date. */
async function upsertLaunches(db: Db, tenantId: string) {
  for (const l of DEMO_LAUNCHES.filter((x) => x.tenantId === tenantId)) {
    const on = (offset: number | null) => (offset === null ? null : new Date(`${seedWindow(0, offset).endsOn}T00:00:00Z`));
    const data = {
      productId: l.productId,
      releaseId: null,
      name: l.name,
      tier: l.tier,
      summary: l.summary,
      pricingModel: l.pricingModel,
      targetSegments: l.targetSegments,
      earlyAccessOn: on(l.offsets.earlyAccessOn),
      generalAvailabilityOn: on(l.offsets.generalAvailabilityOn),
      customerLaunchOn: on(l.offsets.customerLaunchOn),
      marketLaunchOn: on(l.offsets.marketLaunchOn),
      externalReferences: l.externalReferences,
      internalPilot: l.internalPilot,
      isSynthetic: true,
    };
    await db.launch.upsert({ where: { id: l.id }, create: { id: l.id, tenantId, ...data }, update: data });
  }
}

/**
 * M14b: two synthetic confirmed market signals for the demo tenant (each with
 * its excerpt as a source) and a synthetic website for competitor A, so the
 * market loop and the watcher allow-list can be shown without real data.
 */
async function upsertMarketSignals(db: Db, tenantId: string) {
  const competitorId = SEED_IDS[DEMO_TENANT_ID].competitors[0]!;
  await db.competitor.update({ where: { id: competitorId }, data: { website: "https://competitor-a.example" } });
  const recheck = DEMO_COMPETITOR_EVIDENCE.filter((e) => e.competitorId === competitorId && e.state === "approved").map((e) => e.id).sort();
  const today = new Date(Date.UTC(new Date().getUTCFullYear(), new Date().getUTCMonth(), new Date().getUTCDate()));
  for (const sig of DEMO_SIGNALS) {
    const sourceId = `src_${sig.id}`;
    const src = {
      kind: "interview" as const,
      title: `Signal: ${sig.title}`,
      url: null,
      publisher: null,
      classification: "internal" as const,
      status: "active" as const,
      content: sig.excerpt,
      contentHash: createHash("sha256").update(sig.excerpt).digest("hex"),
      retrievedAt: today,
      isSynthetic: true,
    };
    await db.source.upsert({ where: { id: sourceId }, create: { id: sourceId, tenantId, ...src }, update: src });
    const isCompetitor = sig.kind === "competitor_release";
    const observedOn = new Date(today.getTime() + sig.observedOffsetDays * 86_400_000);
    const data = {
      kind: sig.kind,
      status: "confirmed" as const,
      competitorId: isCompetitor ? competitorId : null,
      title: sig.title,
      summary: sig.summary,
      observedOn,
      sourceId,
      impact: isCompetitor ? { competitorId, affectedAssets: [], evidenceToRecheck: recheck } : { competitorId: null, affectedAssets: [], evidenceToRecheck: [] },
      recordedById: null,
    };
    await db.marketSignal.upsert({ where: { id: sig.id }, create: { id: sig.id, tenantId, ...data }, update: data });
  }
}

/** M16: watched regulatory items (the source text and claim states are restored by upsertKnowledge). */
async function upsertWatches(db: Db, tenantId: string) {
  for (const w of DEMO_WATCHES.filter((x) => x.tenantId === tenantId)) {
    const data = {
      name: w.name,
      jurisdiction: w.jurisdiction,
      topic: w.topic,
      sourceId: w.sourceId,
      regulatoryTriggerId: w.regulatoryTriggerId,
      currentDeadline: w.currentDeadline ? new Date(`${w.currentDeadline}T00:00:00Z`) : null,
      isSynthetic: true,
    };
    await db.regulatoryWatch.upsert({ where: { id: w.id }, create: { id: w.id, tenantId, ...data }, update: data });
  }
}

export function seedUserEmail(tenantIndex: 0 | 1, role: Role): string {
  return `${role}@${SEED_TENANTS[tenantIndex].emailDomain}`;
}

const sha256 = (s: string) => createHash("sha256").update(s).digest("hex");
const json = <T>(v: T) => JSON.parse(JSON.stringify(v));

const OTHER_SOURCE: SourceRecord = {
  id: "src_other_note",
  tenantId: OTHER_TENANT_ID,
  title: "[SYNTHETIC] Other tenant — internal product note (demo)",
  url: null,
  status: "active",
  isSynthetic: true,
  content: "SYNTHETIC DEMO SOURCE. This record belongs to the second demo tenant and exists only to test isolation.",
};

async function upsertKnowledge(
  db: Db,
  tenantId: string,
  productId: string,
  sources: SourceRecord[],
  claims: ClaimRecord[],
  featureOf: Record<string, string> = {},
) {
  for (const s of sources) {
    const data = {
      kind: "synthetic_demo" as const,
      title: s.title,
      url: s.url,
      status: s.status,
      content: s.content,
      contentHash: sha256(s.content),
      isSynthetic: true,
    };
    await db.source.upsert({ where: { id: s.id }, create: { id: s.id, tenantId, ...data }, update: data });
  }
  for (const c of claims) {
    const data = { productId, featureId: featureOf[c.id] ?? null, text: c.text, category: c.category, state: c.state, isSynthetic: true };
    await db.claim.upsert({ where: { id: c.id }, create: { id: c.id, tenantId, ...data }, update: data });
    for (const [i, e] of c.evidence.entries()) {
      const id = `${c.id}_ev${i}`;
      const ev = { claimId: c.id, sourceId: e.sourceId, excerpt: e.excerpt, locator: e.locator ?? null };
      await db.claimEvidence.upsert({ where: { id }, create: { id, tenantId, ...ev }, update: ev });
    }
  }
}

async function upsertAsset(
  db: Db,
  tenantId: string,
  asset: { id: string; title: string; content: unknown; report: ReturnType<typeof runQualityGates> },
) {
  const versionId = `${asset.id}_v1`;
  const state = asset.report.passed ? "pending_review" : "draft";
  await db.asset.upsert({
    where: { id: asset.id },
    create: { id: asset.id, tenantId, type: "messaging_framework", title: asset.title, state },
    update: { title: asset.title, state },
  });
  // AssetVersion is immutable: create once, never update.
  const existing = await db.assetVersion.findFirst({ where: { id: versionId, tenantId } });
  if (!existing) {
    await db.assetVersion.create({
      data: {
        id: versionId,
        tenantId,
        assetId: asset.id,
        versionNumber: 1,
        schemaVersion: "messaging_framework.v1",
        content: json(asset.content),
        gateReport: json(asset.report),
        gatesPassed: asset.report.passed,
        generationMode: "simulated",
      },
    });
  }
  await db.asset.update({ where: { id: asset.id }, data: { currentVersionId: versionId } });
}

export async function seed(db: Db, opts: { password: string }): Promise<void> {
  if (opts.password.length < 12) throw new Error("DEMO_USER_PASSWORD must be at least 12 characters");
  const passwordHash = await hashPassword(opts.password);

  for (const [i, t] of SEED_TENANTS.entries()) {
    await db.tenant.upsert({
      where: { id: t.id },
      create: { id: t.id, slug: t.slug, name: t.name, isDemo: true },
      update: { slug: t.slug, name: t.name, isDemo: true },
    });
    for (const role of ROLES) {
      const id = `${t.userPrefix}_${role}`;
      const email = seedUserEmail(i as 0 | 1, role);
      const name = `[SYNTHETIC] ${t.name} ${role}`;
      await db.user.upsert({ where: { id }, create: { id, email, name, passwordHash }, update: { email, name, passwordHash } });
      await db.membership.upsert({
        where: { tenantId_userId: { tenantId: t.id, userId: id } },
        create: { id: `mem_${id}`, tenantId: t.id, userId: id, role },
        update: { role },
      });
    }
  }

  // ── Tenant A: Nordlicht Demo (fiktiv) (fixtures) ──
  const demoProduct = "prd_demo_ai_governance";
  const productData = {
    name: "[SYNTHETIC] AI Governance module (demo)",
    area: "AI governance",
    description: "Synthetic demo product. Does not describe a real company's product.",
    isSynthetic: true,
  };
  await db.product.upsert({
    where: { id: demoProduct },
    create: { id: demoProduct, tenantId: DEMO_TENANT_ID, ...productData },
    update: productData,
  });
  // Synthetic product features; every demo claim belongs to one of them.
  for (const f of DEMO_FEATURES) {
    const data = { productId: demoProduct, name: f.name, description: f.description, isSynthetic: true };
    await db.productFeature.upsert({ where: { id: f.id }, create: { id: f.id, tenantId: DEMO_TENANT_ID, ...data }, update: data });
  }
  await upsertKnowledge(
    db,
    DEMO_TENANT_ID,
    demoProduct,
    DEMO_SOURCES,
    DEMO_CLAIMS,
    Object.fromEntries(DEMO_FEATURES.flatMap((f) => f.claimIds.map((c) => [c, f.id]))),
  );

  await upsertRunContext(db, DEMO_TENANT_ID, {
    persona: { name: "[SYNTHETIC] CISO, German mid-sized company", role: "CISO", market: "DACH mid-market" },
    trigger: {
      name: "[SYNTHETIC] EU AI Act — demo summary",
      jurisdiction: "EU",
      summary: "[SYNTHETIC] Demo summary only; replace with verified excerpts of Regulation (EU) 2024/1689.",
      sourceIds: ["src_demo_regulatory_summary"],
    },
    competitorNames: ["Competitor A (placeholder)", "Competitor B (placeholder)", "Competitor C (placeholder)"],
  });
  await upsertCampaign(db, DEMO_TENANT_ID, {
    name: "[SYNTHETIC] AI inventory campaign — CISOs DACH",
    type: "demand_generation",
    objective:
      "[SYNTHETIC] Start qualified conversations with CISOs in German mid-sized companies who need an overview of the AI systems in use.",
    market: "DACH mid-market",
    communicationChannels: ["LinkedIn", "Email", "Webinar"],
    salesChannels: ["direct_sales", "customer_success"],
    // Relative to the seed date, so the KPI analysis (as of today) always falls inside the campaign.
    ...seedWindow(28, 28),
    budgetEur: 15000,
  });
  await upsertRelease(db, DEMO_TENANT_ID, {
    name: "[SYNTHETIC] Review reminders and bulk export",
    version: "2.4",
    type: "feature_update",
    plannedOn: seedWindow(0, 21).endsOn,
    summary: "[SYNTHETIC] Owner reminders for due AI system reviews and a bulk export of documentation packs.",
    changes: ["[SYNTHETIC] Owner reminders for due reviews", "[SYNTHETIC] Bulk export of documentation packs"],
    audiences: ["internal_sales", "internal_support", "existing_customers", "partners_resellers"],
    communicationChannels: ["Email", "In-product notice", "Partner newsletter"],
    salesChannels: ["customer_success", "partner_reseller"],
  });
  await upsertInterviews(db, DEMO_TENANT_ID);
  await upsertLaunches(db, DEMO_TENANT_ID);
  await upsertWatches(db, DEMO_TENANT_ID);
  for (const e of DEMO_COMPETITOR_EVIDENCE) {
    const data = { competitorId: e.competitorId, sourceId: e.sourceId, assertion: e.assertion, excerpt: e.excerpt, state: e.state };
    await db.competitorEvidence.upsert({ where: { id: e.id }, create: { id: e.id, tenantId: DEMO_TENANT_ID, ...data }, update: data });
  }
  await upsertMarketSignals(db, DEMO_TENANT_ID);

  const demoKb = buildSnapshot({
    tenantId: DEMO_TENANT_ID,
    sources: DEMO_SOURCES,
    claims: DEMO_CLAIMS,
    competitorEvidence: DEMO_COMPETITOR_EVIDENCE,
  });
  await upsertAsset(db, DEMO_TENANT_ID, {
    id: SEED_IDS[DEMO_TENANT_ID].asset,
    title: "[SYNTHETIC] Messaging framework — AI Governance module (simulated)",
    content: SIMULATED_MESSAGING_FRAMEWORK,
    report: runQualityGates("messaging_framework", SIMULATED_MESSAGING_FRAMEWORK, demoKb),
  });

  // ── Tenant B: second synthetic tenant (isolation) ──
  const otherProduct = "prd_other_demo";
  const otherProductData = {
    name: "[SYNTHETIC] Other demo product",
    area: "Synthetic",
    description: "Synthetic record for tenant-isolation tests.",
    isSynthetic: true,
  };
  await db.product.upsert({
    where: { id: otherProduct },
    create: { id: otherProduct, tenantId: OTHER_TENANT_ID, ...otherProductData },
    update: otherProductData,
  });
  await upsertKnowledge(db, OTHER_TENANT_ID, otherProduct, [OTHER_SOURCE], [{ ...FOREIGN_CLAIM, text: "[SYNTHETIC] Foreign tenant claim" }]);
  await upsertRunContext(db, OTHER_TENANT_ID, {
    persona: { name: "[SYNTHETIC] Other tenant buyer", role: "Buyer", market: "Synthetic" },
    trigger: { name: "[SYNTHETIC] Other trigger", jurisdiction: "N/A", summary: "[SYNTHETIC] Isolation test record.", sourceIds: ["src_other_note"] },
    competitorNames: ["[SYNTHETIC] Other competitor 1", "[SYNTHETIC] Other competitor 2", "[SYNTHETIC] Other competitor 3"],
  });
  await upsertCampaign(db, OTHER_TENANT_ID, {
    name: "[SYNTHETIC] Other tenant campaign",
    type: "retention",
    objective: "[SYNTHETIC] Isolation test record for campaigns.",
    market: "Synthetic",
    communicationChannels: ["Email"],
    salesChannels: [],
  });
  await upsertRelease(db, OTHER_TENANT_ID, {
    name: "[SYNTHETIC] Other tenant release",
    version: "1.0",
    type: "maintenance_update",
    summary: "[SYNTHETIC] Isolation test record for releases.",
    changes: ["[SYNTHETIC] Isolation test change"],
    audiences: ["existing_customers"],
    communicationChannels: ["Email"],
    salesChannels: [],
  });
  await upsertInterviews(db, OTHER_TENANT_ID);
  await upsertLaunches(db, OTHER_TENANT_ID);
  await upsertWatches(db, OTHER_TENANT_ID);
  const otherKb = buildSnapshot({ tenantId: OTHER_TENANT_ID, sources: [OTHER_SOURCE], claims: [FOREIGN_CLAIM] });
  const otherContent = { ...SIMULATED_MESSAGING_FRAMEWORK, pillars: [], objections: [] };
  await upsertAsset(db, OTHER_TENANT_ID, {
    id: SEED_IDS[OTHER_TENANT_ID].asset,
    title: "[SYNTHETIC] Other tenant messaging draft (simulated)",
    content: otherContent,
    report: runQualityGates("messaging_framework", otherContent, otherKb),
  });
}

async function main() {
  const url = process.env.DATABASE_URL;
  const password = process.env.DEMO_USER_PASSWORD;
  if (!url) throw new Error("DATABASE_URL is not set");
  if (!password) throw new Error("DEMO_USER_PASSWORD is not set (see .env.example)");
  const db = createPrismaClient(url);
  try {
    await seed(db, { password });
    console.log("Seed complete: 2 synthetic demo tenants, 3 users each.");
  } finally {
    await db.$disconnect();
  }
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  main().catch((e: unknown) => {
    console.error("Seed failed:", e instanceof Error ? e.message : "unknown error");
    process.exit(1);
  });
}
