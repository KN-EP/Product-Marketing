"use server";

import { getDb } from "@/server/db";
import { runAction } from "@/server/http/action";
import { enforceRateLimit } from "@/server/http/rate-limit";
import { addCompetitorWatch, checkCompetitorWatches, decideMarketSignal, recordMarketSignal } from "@/server/market/service";

/** Record an observed market signal (editors, M14b). Foreign competitor id → 404. */
export async function recordMarketSignalAction(input: unknown) {
  return runAction((actor) => {
    enforceRateLimit("radarWrite", `${actor.tenantId}:${actor.userId}`);
    return recordMarketSignal(actor, getDb(), input);
  });
}

/** Confirm or dismiss a signal the watcher proposed (editors, M14b). */
export async function decideMarketSignalAction(input: unknown) {
  return runAction((actor) => {
    enforceRateLimit("radarWrite", `${actor.tenantId}:${actor.userId}`);
    return decideMarketSignal(actor, getDb(), input);
  });
}

/** Watch an allow-listed page on a competitor's own website (editors, M16b). */
export async function addCompetitorWatchAction(input: unknown) {
  return runAction((actor) => {
    enforceRateLimit("radarWrite", `${actor.tenantId}:${actor.userId}`);
    return addCompetitorWatch(actor, getDb(), input);
  });
}

/** Check the watched pages now (editors, M16b); the scheduled job does the same. */
export async function checkCompetitorWatchesAction() {
  return runAction(async (actor) => {
    enforceRateLimit("radarWrite", `${actor.tenantId}:${actor.userId}`);
    return { results: await checkCompetitorWatches(actor, getDb()) };
  });
}
