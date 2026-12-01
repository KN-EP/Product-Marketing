/**
 * npm run claim-check:worker   (M20 — run as its own process next to the app)
 *
 * Advances Claim-Check jobs: watches payments, runs checks whose buyer did not
 * answer in time, submits result hashes, authorises refunds and deletes buyer
 * content after the retention period. Logs job ids and counts only.
 */
import "dotenv/config";
import { createPrismaClient } from "../src/server/db/client";
import { claimCheckEnabled, createClaimCheckService } from "../src/claim-check/runtime";

const INTERVAL_MS = Number(process.env.CLAIM_CHECK_WORKER_INTERVAL_MS ?? 15_000);

async function main() {
  if (!claimCheckEnabled()) {
    console.log("Claim-Check is disabled (CLAIM_CHECK_ENABLED != true).");
    return;
  }
  const url = process.env.DATABASE_URL;
  if (!url) throw new Error("DATABASE_URL is not set");
  const db = createPrismaClient(url);
  const service = createClaimCheckService(db);
  const once = process.argv.includes("--once");
  let stop = false;
  for (const s of ["SIGINT", "SIGTERM"] as const) process.on(s, () => (stop = true));
  try {
    do {
      const { seen } = await service.tick();
      if (seen) console.log(`claim-check tick: ${seen} job(s)`);
      if (!once) await new Promise((r) => setTimeout(r, INTERVAL_MS));
    } while (!once && !stop);
  } finally {
    await db.$disconnect();
  }
}

main().catch((e) => {
  console.error(e instanceof Error ? e.message : "claim-check worker failed");
  process.exit(1);
});
