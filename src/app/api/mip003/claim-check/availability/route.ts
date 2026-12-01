import { getClaimCheck } from "@/server/claim-check/runtime";
import { mipRoute } from "@/claim-check/runtime";

/** MIP-003 GET /availability. */
export async function GET() {
  return mipRoute(async () => getClaimCheck().availability());
}
