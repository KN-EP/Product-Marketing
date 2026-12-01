import { getClaimCheck } from "@/server/claim-check/runtime";
import { mipRoute, readMipBody } from "@/claim-check/runtime";

/** MIP-003 POST /provide_input — the buyer confirms its statements; then the check runs. */
export async function POST(req: Request) {
  return mipRoute(async () => getClaimCheck().provideInput(await readMipBody(req)));
}
