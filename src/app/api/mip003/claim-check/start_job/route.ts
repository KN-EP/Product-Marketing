import { enforceRateLimit } from "@/server/http/rate-limit";
import { HttpError } from "@/server/errors";
import { getClaimCheck } from "@/server/claim-check/runtime";
import { ClaimCheckError } from "@/claim-check/service";
import { mipRoute, readMipBody } from "@/claim-check/runtime";

/** MIP-003 POST /start_job — creates the payment request and the job. Public (Masumi buyers), rate-limited per IP. */
export async function POST(req: Request) {
  return mipRoute(async () => {
    const service = getClaimCheck();
    const ip = req.headers.get("x-forwarded-for")?.split(",")[0]?.trim() || req.headers.get("x-real-ip") || "local";
    try {
      enforceRateLimit("claimCheckStart", ip);
    } catch (e) {
      if (e instanceof HttpError) throw new ClaimCheckError(429, "rate_limited", e.message);
      throw e;
    }
    return service.startJob(await readMipBody(req));
  });
}
