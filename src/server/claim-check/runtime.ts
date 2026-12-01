import "server-only";
import { getDb } from "../db";
import { claimCheckEnabled, createClaimCheckService } from "../../claim-check/runtime";
import { ClaimCheckError, type ClaimCheckService } from "../../claim-check/service";

const g = globalThis as unknown as { __claimCheck?: ClaimCheckService };

/** The process-wide Claim-Check service; 404 when the feature is off (the endpoints then do not exist). */
export function getClaimCheck(): ClaimCheckService {
  if (!claimCheckEnabled()) throw new ClaimCheckError(404, "not_found", "Not found.");
  return (g.__claimCheck ??= createClaimCheckService(getDb()));
}

/** Tests only. */
export function setClaimCheckForTests(service: ClaimCheckService | undefined): void {
  g.__claimCheck = service;
}
