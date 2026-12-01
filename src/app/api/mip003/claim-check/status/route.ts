import { getClaimCheck } from "@/server/claim-check/runtime";
import { ClaimCheckError } from "@/claim-check/service";
import { mipRoute } from "@/claim-check/runtime";

/** MIP-003 GET /status?job_id= — the job's own state only; job ids are random UUIDs. */
export async function GET(req: Request) {
  return mipRoute(async () => {
    const service = getClaimCheck();
    const jobId = new URL(req.url).searchParams.get("job_id");
    if (!jobId) throw new ClaimCheckError(400, "invalid_input", "job_id is required.");
    return service.status(jobId);
  });
}
