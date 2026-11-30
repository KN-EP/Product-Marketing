/**
 * npm run watch:check   (M16b — schedule it, e.g. daily via cron/systemd timer)
 *
 * Checks every active competitor watch of every tenant. The first check stores
 * a baseline; a change becomes a PROPOSED market signal that a person confirms
 * or dismisses in "Market & competition". Only https pages on the competitor's
 * own website are fetched (allow-list). Prints counts only — never URLs of
 * other tenants' pages, page text or connection strings.
 */
import "dotenv/config";
import type { Actor } from "../src/domain/actor";
import { createPrismaClient } from "../src/server/db/client";
import { checkCompetitorWatches } from "../src/server/market/service";

async function main() {
  const url = process.env.DATABASE_URL;
  if (!url) throw new Error("DATABASE_URL is not set");
  const db = createPrismaClient(url);
  try {
    const tenants = await db.competitorWatch.groupBy({ by: ["tenantId"], where: { active: true } });
    const totals = { baseline: 0, unchanged: 0, changed: 0, error: 0, skipped: 0 };
    for (const { tenantId } of tenants) {
      const system: Actor = { kind: "system", userId: null, tenantId, role: "editor" };
      for (const r of await checkCompetitorWatches(system, db)) totals[r.outcome] += 1;
    }
    console.log(`Watches checked for ${tenants.length} tenant(s): ${JSON.stringify(totals)}`);
  } finally {
    await db.$disconnect();
  }
}

main().catch((e) => {
  console.error(e instanceof Error ? e.message : "watch check failed");
  process.exit(1);
});
