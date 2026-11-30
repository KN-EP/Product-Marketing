import { z } from "zod";
import type { Actor } from "../../domain/actor";
import { computePmmImpact, type PmmImpact } from "../../domain/impact/pmm-impact";
import { computeKpiResults } from "../../domain/kpis/analysis";
import { computeWinLossStats } from "../../domain/research/win-loss";
import type { Db } from "../db/client";
import { tenantDb } from "../db/tenant-scope";
import { HttpError } from "../errors";

export const ImpactQuery = z.strictObject({ since: z.string().regex(/^\d{4}-\d{2}-\d{2}$/).optional() });

const day = (d: Date | null) => (d ? d.toISOString().slice(0, 10) : null);

/**
 * M13f: the PMM impact report for the actor's tenant. Every role that can see
 * the workspace can read it (it contains counts and durations, no content).
 */
export async function pmmImpact(actor: Actor, db: Db, raw: unknown = {}, now: Date = new Date()): Promise<PmmImpact> {
  const q = ImpactQuery.safeParse(raw ?? {});
  if (!q.success) throw new HttpError(400, "invalid_input", "Invalid period.");
  const tdb = tenantDb(actor, db);
  const asOf = now.toISOString().slice(0, 10);
  const [assets, interviews, launchDecisions, campaigns] = await Promise.all([
    tdb.impact.assets(),
    tdb.impact.interviews(),
    tdb.impact.launchDecisions(),
    tdb.impact.campaigns(),
  ]);
  const campaignKpis = await Promise.all(
    campaigns.map(async (c) => ({
      campaignId: c.id,
      campaignName: c.name,
      results: computeKpiResults(await tdb.kpis.listForCampaign(c.id), { startsOn: day(c.startsOn), endsOn: day(c.endsOn) }, asOf),
    })),
  );
  const winLoss = interviews.length
    ? computeWinLossStats(interviews.map((i) => ({ ...i, competitorName: i.competitor?.name ?? null })))
    : null;
  return computePmmImpact({
    asOf,
    since: q.data.since ?? null,
    assets: assets.map((a) => ({
      id: a.id,
      type: a.type,
      createdAt: a.createdAt,
      versions: a.versions.map((v) => ({ id: v.id, versionNumber: v.versionNumber, createdAt: v.createdAt, generationMode: v.generationMode, gatesPassed: v.gatesPassed })),
      approvals: a.versions.flatMap((v) => v.approvals),
    })),
    winLoss,
    launchDecisions,
    campaignKpis,
  });
}
