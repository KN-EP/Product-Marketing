import type { Db } from "../server/db/client";
import { log } from "../server/log";
import { Sealer } from "./crypto";
import { HttpPaymentService, type Network } from "./payment";
import { ClaimCheckError, ClaimCheckService } from "./service";
import { PrismaJobStore } from "./store";
import { LIMITS } from "./input";

/**
 * M20 Claim-Check — wiring from environment variables (see .env.example).
 * Disabled unless CLAIM_CHECK_ENABLED=true; then every variable is required.
 */

export function claimCheckEnabled(env: NodeJS.ProcessEnv = process.env): boolean {
  return env.CLAIM_CHECK_ENABLED === "true";
}

export function createClaimCheckService(db: Db, env: NodeJS.ProcessEnv = process.env): ClaimCheckService {
  const need = (k: string) => {
    const v = env[k];
    if (!v) throw new Error(`${k} is not set`);
    return v;
  };
  const network = (env.MASUMI_NETWORK ?? "Preprod") as Network;
  if (network !== "Preprod" && network !== "Mainnet") throw new Error("MASUMI_NETWORK must be Preprod or Mainnet");
  const agentIdentifier = need("CLAIM_CHECK_AGENT_IDENTIFIER");
  const num = (k: string, d: number) => {
    const n = Number(env[k] ?? d);
    return Number.isFinite(n) && n > 0 ? n : d;
  };
  return new ClaimCheckService({
    store: new PrismaJobStore(db),
    payment: new HttpPaymentService({ baseUrl: need("MASUMI_PAYMENT_URL"), token: need("MASUMI_PAYMENT_TOKEN"), network, agentIdentifier }),
    sealer: new Sealer(need("CLAIM_CHECK_DATA_KEY")),
    agentIdentifier,
    config: {
      available: env.CLAIM_CHECK_PAUSED !== "true",
      retentionHours: num("CLAIM_CHECK_RETENTION_HOURS", 72),
      submitHours: num("CLAIM_CHECK_SUBMIT_HOURS", 12),
    },
    log: (event, fields) => log.info(event, fields),
  });
}

/** Maps service errors to MIP-003 JSON responses. Unknown errors are a plain 500 without details. */
export async function mipRoute(fn: () => Promise<unknown>): Promise<Response> {
  try {
    return Response.json(await fn());
  } catch (e) {
    if (e instanceof ClaimCheckError) {
      return Response.json({ status: "error", error: e.code, message: e.message, ...(e.details ? { details: e.details } : {}) }, { status: e.status });
    }
    log.error("claim_check.route_error", { error: e instanceof Error ? e.name : "unknown" });
    return Response.json({ status: "error", error: "internal_error" }, { status: 500 });
  }
}

/** Reads a JSON body with the Claim-Check size limit. */
export async function readMipBody(req: Request): Promise<unknown> {
  const declared = Number(req.headers.get("content-length") ?? "0");
  if (declared > LIMITS.bodyBytes) throw new ClaimCheckError(413, "payload_too_large", `Body exceeds ${LIMITS.bodyBytes} bytes.`);
  const text = await req.text();
  if (Buffer.byteLength(text, "utf8") > LIMITS.bodyBytes) throw new ClaimCheckError(413, "payload_too_large", `Body exceeds ${LIMITS.bodyBytes} bytes.`);
  try {
    return JSON.parse(text);
  } catch {
    throw new ClaimCheckError(400, "invalid_json", "Body is not valid JSON.");
  }
}
