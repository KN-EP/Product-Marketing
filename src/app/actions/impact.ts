"use server";

import { impactCsv } from "@/domain/impact/pmm-impact";
import { getDb } from "@/server/db";
import { runAction } from "@/server/http/action";
import { pmmImpact } from "@/server/impact/service";

/** M13f: the PMM impact report as CSV (counts and durations only, computed from the records). */
export async function exportImpactCsvAction(input: unknown) {
  return runAction(async (actor) => ({ csv: impactCsv(await pmmImpact(actor, getDb(), input)) }));
}
