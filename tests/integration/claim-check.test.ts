/**
 * M20 Claim-Check against a REAL Postgres (TEST_DATABASE_URL): the Prisma job
 * store (compare-and-set, worker query, deletion of buyer content) and the five
 * MIP-003 routes end to end with a simulated Masumi payment service. Jobs carry
 * no tenant data; a job is reachable by its random id only.
 */
import { randomBytes } from "node:crypto";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { createPrismaClient } from "@/server/db/client";
import { resetRateLimits } from "@/server/http/rate-limit";
import { setClaimCheckForTests } from "@/server/claim-check/runtime";
import { Sealer } from "@/claim-check/crypto";
import { ClaimCheckService } from "@/claim-check/service";
import { PrismaJobStore } from "@/claim-check/store";
import { outputHash } from "@/claim-check/hash";
import type { CreatePaymentInput, OnChainState, PaymentRequest, PaymentService } from "@/claim-check/payment";
import * as startJob from "@/app/api/mip003/claim-check/start_job/route";
import * as status from "@/app/api/mip003/claim-check/status/route";
import * as provideInput from "@/app/api/mip003/claim-check/provide_input/route";
import * as availability from "@/app/api/mip003/claim-check/availability/route";
import * as inputSchema from "@/app/api/mip003/claim-check/input_schema/route";

const db = createPrismaClient(process.env.DATABASE_URL!);

class FakePayment implements PaymentService {
  states = new Map<string, OnChainState | null>();
  submitted: string[] = [];
  async createPayment(input: CreatePaymentInput): Promise<PaymentRequest> {
    const id = `bc-${randomBytes(8).toString("hex")}`;
    this.states.set(id, null);
    return {
      blockchainIdentifier: id,
      agentIdentifier: "agent".padEnd(60, "x"),
      inputHash: input.inputHash,
      resultHash: null,
      onChainState: null,
      payByTime: String(input.payByTime.getTime()),
      submitResultTime: String(input.submitResultTime.getTime()),
      unlockTime: String(input.submitResultTime.getTime() + 3_600_000),
      externalDisputeUnlockTime: String(input.submitResultTime.getTime() + 7_200_000),
      RequestedFunds: [{ amount: "5000000", unit: "usdm" }],
    };
  }
  async getPayment(id: string) {
    return { blockchainIdentifier: id, onChainState: this.states.get(id) ?? null } as PaymentRequest;
  }
  async submitResult(id: string, hash: string) {
    this.submitted.push(hash);
    return { blockchainIdentifier: id } as PaymentRequest;
  }
  async authorizeRefund(id: string) {
    return { blockchainIdentifier: id } as PaymentRequest;
  }
}

let now = new Date();
let payment: FakePayment;
const purchaser = () => randomBytes(8).toString("hex");
const input = {
  text: "Unsere Plattform reduziert den Aufwand für Audits um 40 %. Sie ist schneller als Vendor A. Fordern Sie eine Demo an!",
  channel: ["website"],
  language: ["de"],
  competitors: "Vendor A",
};
const post = (body: unknown, ip = "203.0.113.7") =>
  new Request("http://localhost/api/mip003/claim-check/x", { method: "POST", headers: { "content-type": "application/json", "x-forwarded-for": ip }, body: JSON.stringify(body) });
const get = (q = "") => new Request(`http://localhost/api/mip003/claim-check/status${q}`);

beforeAll(async () => {
  await db.claimCheckJob.deleteMany();
  process.env.CLAIM_CHECK_ENABLED = "true";
});
afterAll(async () => {
  setClaimCheckForTests(undefined);
  delete process.env.CLAIM_CHECK_ENABLED;
  await db.$disconnect();
});
beforeEach(() => {
  now = new Date();
  payment = new FakePayment();
  resetRateLimits();
  setClaimCheckForTests(
    new ClaimCheckService({ store: new PrismaJobStore(db), payment, sealer: new Sealer(randomBytes(32).toString("base64")), agentIdentifier: "agent".padEnd(60, "x"), clock: () => now, config: { paymentCheckIntervalMs: 0 } }),
  );
});

describe("M20 Claim-Check MIP-003 routes", () => {
  it("availability and input schema", async () => {
    expect(await (await availability.GET()).json()).toMatchObject({ status: "available", type: "masumi-agent" });
    const schema = await (await inputSchema.GET()).json();
    expect(schema.input_data.map((i: { id: string }) => i.id)).toContain("evidence");
  });

  it("full flow: start → pay → confirm → completed; buyer content deleted; hash submitted", async () => {
    const id = purchaser();
    const res = await startJob.POST(post({ identifier_from_purchaser: id, input_data: input }));
    expect(res.status).toBe(200);
    const started = await res.json();
    expect(started).toMatchObject({ status: "success", identifierFromPurchaser: id, amounts: [{ amount: "5000000", unit: "usdm" }] });

    const row = await db.claimCheckJob.findUniqueOrThrow({ where: { id: started.job_id } });
    expect(row.payload).toMatch(/^v1:/);
    expect(row.payload).not.toContain("Audits");

    expect(await (await status.GET(get(`?job_id=${started.job_id}`))).json()).toMatchObject({ status: "awaiting_payment" });
    payment.states.set(started.blockchainIdentifier, "FundsLocked");
    const waiting = await (await status.GET(get(`?job_id=${started.job_id}`))).json();
    expect(waiting.status).toBe("awaiting_input");
    expect(waiting.input_data.map((i: { id: string }) => i.id)).toEqual(["info", "c_s1", "c_s2", "authorised"]);

    const bad = await provideInput.POST(post({ job_id: started.job_id, input_data: { c_s7: 0 } }));
    expect(bad.status).toBe(400);
    const ok = await provideInput.POST(post({ job_id: started.job_id, input_data: { c_s1: [0], c_s2: [0], authorised: true } }));
    expect(await ok.json()).toEqual({ status: "success" });

    const done = await (await status.GET(get(`?job_id=${started.job_id}`))).json();
    expect(done.status).toBe("completed");
    expect(done.result).toContain("G7b"); // comparison without competitor evidence
    expect(done.result_hash).toBe(outputHash(id, done.result));
    expect(payment.submitted).toEqual([done.result_hash]);
    const after = await db.claimCheckJob.findUniqueOrThrow({ where: { id: started.job_id } });
    expect([after.payload, after.pending, after.status]).toEqual([null, null, "completed"]);
    expect(after.resultSubmittedAt).not.toBeNull();
  });

  it("validation, unknown jobs, idempotency and the rate limit", async () => {
    expect((await startJob.POST(post({ identifier_from_purchaser: "zz", input_data: input }))).status).toBe(400);
    expect((await status.GET(get("?job_id=not-a-uuid"))).status).toBe(404);
    expect((await status.GET(get("?job_id=00000000-0000-4000-8000-000000000000"))).status).toBe(404);
    expect((await status.GET(get())).status).toBe(400);

    const id = purchaser();
    const a = await (await startJob.POST(post({ identifier_from_purchaser: id, input_data: input }))).json();
    const b = await (await startJob.POST(post({ identifier_from_purchaser: id, input_data: input }))).json();
    expect(b.job_id).toBe(a.job_id);

    let limited = 0;
    for (let i = 0; i < 25; i++) if ((await startJob.POST(post({ identifier_from_purchaser: "zz", input_data: {} }, "198.51.100.9"))).status === 429) limited++;
    expect(limited).toBeGreaterThan(0);
  });

  it("is off unless CLAIM_CHECK_ENABLED=true", async () => {
    setClaimCheckForTests(undefined);
    process.env.CLAIM_CHECK_ENABLED = "false";
    try {
      expect((await availability.GET()).status).toBe(404);
    } finally {
      process.env.CLAIM_CHECK_ENABLED = "true";
    }
  });
});

describe("M20 Prisma job store", () => {
  it("compare-and-set refuses a stale version; the worker query finds open and expired jobs", async () => {
    const store = new PrismaJobStore(db);
    const job = await store.create({
      id: crypto.randomUUID(),
      identifierFromPurchaser: purchaser(),
      inputHash: "ab".repeat(32),
      blockchainIdentifier: `bc-${randomBytes(8).toString("hex")}`,
      agentIdentifier: "a".repeat(60),
      payByTime: new Date(now.getTime() + 60_000),
      submitResultTime: new Date(now.getTime() + 3_600_000),
      unlockTime: null,
      externalDisputeUnlockTime: null,
      amounts: [],
      sellerVKey: null,
      payload: "v1:x",
    });
    const moved = await store.update(job, { status: "failed", completedAt: new Date(now.getTime() - 100 * 3_600_000) });
    expect(moved?.version).toBe(1);
    expect(await store.update(job, { status: "running" })).toBeNull();
    const due = await store.due(now, 72 * 3_600_000, 500);
    expect(due.map((j) => j.id)).toContain(job.id); // payload past retention → to be purged
    await store.update(moved!, { payload: null });
    expect((await store.due(now, 72 * 3_600_000, 500)).map((j) => j.id)).not.toContain(job.id);
  });
});
