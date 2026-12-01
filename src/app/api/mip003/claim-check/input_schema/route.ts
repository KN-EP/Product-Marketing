import { getClaimCheck } from "@/server/claim-check/runtime";
import { mipRoute } from "@/claim-check/runtime";

/** MIP-003 GET /input_schema. */
export async function GET() {
  return mipRoute(async () => getClaimCheck().inputSchema());
}
