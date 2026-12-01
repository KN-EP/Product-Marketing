import { randomUUID } from "node:crypto";
import { inputHash, outputHash } from "./hash";
import { LIMITS, parseStartInput, START_SCHEMA, type ClaimCheckRequest, type SchemaItem } from "./input";
import { parseEvidence, type BuyerSource } from "./evidence";
import { extract, type Extraction } from "./extract";
import { confirmationSchema, parseConfirmation, toConfirm, type Decisions } from "./confirm";
import { runCheck } from "./check";
import { renderReport } from "./report";
import type { Sealer } from "./crypto";
import type { PaymentRequest, PaymentService } from "./payment";
import type { Job, JobStore } from "./store";

/**
 * M20 Claim-Check — the MIP-003 agent service.
 *
 *   start_job ─► awaiting_payment ──(funds locked)──► stage 1: extraction
 *        ├─ assertions to confirm ─► awaiting_input ──(provide_input or timeout)──┐
 *        └─ nothing to confirm ───────────────────────────────────────────────────┴► running ─► stage 2: check ─► completed
 *   payment not received by payByTime ─► failed (nothing to refund)
 *   check fails after payment ─► failed + refund authorised at the payment service
 *
 * After the check the buyer's input is deleted; the result is kept for the
 * retention period and then deleted too. Hashes and timings stay.
 */

export interface ClaimCheckConfig {
  available: boolean;
  /** Minutes the buyer has to lock funds after start_job. */
  payWindowMinutes: number;
  /** Hours until the result hash must be on-chain (submitResultTime). */
  submitHours: number;
  /** The check runs without answers this many minutes before submitResultTime. */
  inputGraceMinutes: number;
  retentionHours: number;
  /** Minimum time between two calls to the payment service for the same job. */
  paymentCheckIntervalMs: number;
  /** A job left in "running" longer than this (process died) is picked up again. */
  stuckRunningMs: number;
  sellerVKey?: string;
}

export const DEFAULT_CONFIG: ClaimCheckConfig = {
  available: true,
  payWindowMinutes: 60,
  submitHours: 12,
  inputGraceMinutes: 30,
  retentionHours: 72,
  paymentCheckIntervalMs: 10_000,
  stuckRunningMs: 10 * 60_000,
};

export class ClaimCheckError extends Error {
  constructor(
    readonly status: number,
    readonly code: string,
    message: string,
    readonly details?: unknown,
  ) {
    super(message);
  }
}

interface Payload {
  request: ClaimCheckRequest;
  sources: BuyerSource[];
}
interface Pending {
  extraction: Extraction;
  schema: SchemaItem[];
  /** The buyer's answers, stored before the check runs so a restarted check keeps them. */
  decisions?: Decisions;
}

/** identifier_from_purchaser as the Masumi payment service accepts it. */
const PURCHASER_ID = /^[0-9a-fA-F]{14,26}$/;

export interface ClaimCheckDeps {
  store: JobStore;
  payment: PaymentService;
  sealer: Sealer;
  agentIdentifier: string;
  config?: Partial<ClaimCheckConfig>;
  clock?: () => Date;
  log?: (event: string, fields: Record<string, unknown>) => void;
}

export class ClaimCheckService {
  private readonly cfg: ClaimCheckConfig;
  private readonly now: () => Date;
  private readonly log: NonNullable<ClaimCheckDeps["log"]>;

  constructor(private readonly deps: ClaimCheckDeps) {
    this.cfg = { ...DEFAULT_CONFIG, ...deps.config };
    this.now = deps.clock ?? (() => new Date());
    // Logs carry job ids, states and error classes only — never buyer content.
    this.log = deps.log ?? (() => {});
  }

  // ── GET /availability, GET /input_schema ──

  availability() {
    return this.cfg.available
      ? { status: "available" as const, type: "masumi-agent" as const, message: "Claim-Check by ExtendPartner PM is ready." }
      : { status: "unavailable" as const, type: "masumi-agent" as const, message: "Claim-Check is paused for maintenance." };
  }

  inputSchema() {
    return { input_data: START_SCHEMA };
  }

  // ── POST /start_job ──

  async startJob(body: unknown) {
    if (!this.cfg.available) throw new ClaimCheckError(503, "unavailable", "Claim-Check is paused.");
    const b = (body ?? {}) as { identifier_from_purchaser?: unknown; input_data?: unknown };
    const purchaser = b.identifier_from_purchaser;
    if (typeof purchaser !== "string" || !PURCHASER_ID.test(purchaser)) {
      throw new ClaimCheckError(400, "invalid_input", "identifier_from_purchaser must be a hex string of 14–26 characters.");
    }
    const parsed = parseStartInput(b.input_data);
    if (!parsed.ok) throw new ClaimCheckError(400, "invalid_input", "input_data does not match the input schema.", parsed.errors);

    const hash = inputHash(purchaser, b.input_data);
    const existing = await this.deps.store.findByPurchase(purchaser, hash);
    if (existing) return this.startResponse(existing);

    const now = this.now();
    const payment = await this.deps.payment.createPayment({
      inputHash: hash,
      identifierFromPurchaser: purchaser,
      payByTime: new Date(now.getTime() + this.cfg.payWindowMinutes * 60_000),
      submitResultTime: new Date(now.getTime() + this.cfg.submitHours * 3_600_000),
    });
    if (payment.inputHash && payment.inputHash.toLowerCase() !== hash) {
      throw new ClaimCheckError(502, "payment_mismatch", "The payment service recorded a different input hash.");
    }
    const sources = parseEvidence(parsed.value.evidence, "claim-check");
    const ms = (s: string | null | undefined) => (s ? new Date(Number(s)) : null);
    const job = await this.deps.store.create({
      id: randomUUID(),
      identifierFromPurchaser: purchaser,
      inputHash: hash,
      blockchainIdentifier: payment.blockchainIdentifier,
      agentIdentifier: payment.agentIdentifier ?? this.deps.agentIdentifier,
      payByTime: ms(payment.payByTime) ?? new Date(now.getTime() + this.cfg.payWindowMinutes * 60_000),
      submitResultTime: ms(payment.submitResultTime)!,
      unlockTime: ms(payment.unlockTime),
      externalDisputeUnlockTime: ms(payment.externalDisputeUnlockTime),
      amounts: (payment.RequestedFunds ?? []).map((f) => ({ amount: String(f.amount), unit: f.unit })),
      sellerVKey: payment.SmartContractWallet?.walletVkey ?? this.cfg.sellerVKey ?? null,
      payload: this.deps.sealer.seal({ request: parsed.value, sources } satisfies Payload),
    });
    this.log("claim_check.started", { jobId: job.id });
    return this.startResponse(job);
  }

  private startResponse(job: Job) {
    const t = (d: Date | null) => (d ? d.getTime() : null);
    return {
      status: "success" as const,
      job_id: job.id,
      blockchainIdentifier: job.blockchainIdentifier,
      paybytime: t(job.payByTime),
      submitResultTime: t(job.submitResultTime),
      unlockTime: t(job.unlockTime),
      externalDisputeUnlockTime: t(job.externalDisputeUnlockTime),
      agentIdentifier: job.agentIdentifier,
      sellerVKey: job.sellerVKey,
      identifierFromPurchaser: job.identifierFromPurchaser,
      amounts: job.amounts,
      input_hash: job.inputHash,
    };
  }

  // ── GET /status ──

  async status(jobId: string) {
    const job = await this.deps.store.get(jobId);
    if (!job) throw new ClaimCheckError(404, "not_found", "Job not found.");
    const current = await this.advance(job);
    return this.statusResponse(current);
  }

  private statusResponse(job: Job) {
    const base = { job_id: job.id, status: job.status };
    switch (job.status) {
      case "awaiting_payment":
        return { ...base, paybytime: job.payByTime.getTime(), message: "Waiting for the payment to be locked on-chain." };
      case "awaiting_input": {
        const pending = job.pending ? this.deps.sealer.open<Pending>(job.pending) : null;
        return {
          ...base,
          message: "Please confirm your statements.",
          input_data: pending?.schema ?? [],
        };
      }
      case "running":
        return { ...base, message: "Checking." };
      case "completed":
        return {
          ...base,
          message: job.result ? "Check completed." : "Check completed; the report was deleted after the retention period.",
          result: job.result ? this.deps.sealer.open<string>(job.result) : "",
          result_hash: job.resultHash,
        };
      case "failed":
        return { ...base, message: publicFailure(job.message) };
    }
  }

  // ── POST /provide_input ──

  async provideInput(body: unknown) {
    const b = (body ?? {}) as { job_id?: unknown; input_data?: unknown };
    if (typeof b.job_id !== "string") throw new ClaimCheckError(400, "invalid_input", "job_id is required.");
    const job = await this.deps.store.get(b.job_id);
    if (!job) throw new ClaimCheckError(404, "not_found", "Job not found.");
    if (job.status !== "awaiting_input" || !job.pending) {
      throw new ClaimCheckError(409, "not_awaiting_input", `Job is ${job.status}.`);
    }
    const pending = this.deps.sealer.open<Pending>(job.pending);
    const decisions = parseConfirmation(b.input_data, pending.schema);
    if (!decisions.ok) throw new ClaimCheckError(400, "invalid_input", "input_data does not match the requested input.", decisions.errors);
    const running = await this.deps.store.update(job, {
      status: "running",
      pending: this.deps.sealer.seal({ ...pending, decisions: decisions.value } satisfies Pending),
    });
    if (!running) throw new ClaimCheckError(409, "conflict", "The job changed meanwhile; check /status.");
    await this.complete(running);
    return { status: "success" as const };
  }

  // ── State machine (called by /status and by the worker) ──

  async advance(job: Job): Promise<Job> {
    const now = this.now();
    const paymentCallAllowed = !job.lastPaymentCheckAt || now.getTime() - job.lastPaymentCheckAt.getTime() >= this.cfg.paymentCheckIntervalMs;
    try {
      switch (job.status) {
        case "awaiting_payment":
          return paymentCallAllowed ? await this.checkPayment(job, now) : job;
        case "awaiting_input":
          if (now.getTime() >= job.submitResultTime.getTime() - this.cfg.inputGraceMinutes * 60_000) {
            const running = await this.deps.store.update(job, { status: "running", message: "input_timeout" });
            return running ? await this.complete(running) : ((await this.deps.store.get(job.id)) ?? job);
          }
          return job;
        case "running":
          if (now.getTime() - job.updatedAt.getTime() >= this.cfg.stuckRunningMs) {
            const again = await this.deps.store.update(job, { message: "restarted" });
            return again ? await this.complete(again) : job;
          }
          return job;
        case "completed": {
          let j = job;
          if (j.resultHash && !j.resultSubmittedAt && paymentCallAllowed) j = await this.submit(j, now);
          return await this.purgeIfDue(j, now);
        }
        case "failed": {
          let j = job;
          if (j.refundDue && !j.refundRequestedAt && paymentCallAllowed) j = await this.refund(j, now);
          return await this.purgeIfDue(j, now);
        }
      }
    } catch (e) {
      this.log("claim_check.advance_error", { jobId: job.id, status: job.status, error: e instanceof Error ? e.name : "unknown" });
      return job;
    }
  }

  private async checkPayment(job: Job, now: Date): Promise<Job> {
    let payment: PaymentRequest | null = null;
    try {
      payment = await this.deps.payment.getPayment(job.blockchainIdentifier);
    } catch (e) {
      this.log("claim_check.payment_unreachable", { jobId: job.id, error: e instanceof Error ? e.name : "unknown" });
      return (await this.deps.store.update(job, { lastPaymentCheckAt: now })) ?? job;
    }
    if (payment?.onChainState === "FundsLocked") return this.stageOne(job);
    const expired = now.getTime() > job.payByTime.getTime() + 5 * 60_000;
    if (expired || payment?.onChainState === "FundsOrDatumInvalid") {
      this.log("claim_check.payment_missing", { jobId: job.id, state: payment?.onChainState ?? null });
      return (
        (await this.deps.store.update(job, {
          status: "failed",
          message: payment?.onChainState === "FundsOrDatumInvalid" ? "payment_invalid" : "payment_not_received",
          payload: null,
          completedAt: now,
          lastPaymentCheckAt: now,
        })) ?? job
      );
    }
    return (await this.deps.store.update(job, { lastPaymentCheckAt: now })) ?? job;
  }

  /** Funds are locked: extract the statements and ask the buyer to confirm them (or check right away). */
  private async stageOne(job: Job): Promise<Job> {
    const now = this.now();
    let payload: Payload;
    try {
      payload = this.deps.sealer.open<Payload>(job.payload!);
    } catch {
      return this.fail(job, "check_failed");
    }
    const extraction = extract(payload.request, payload.sources);
    if (toConfirm(extraction).length === 0) {
      const running = await this.deps.store.update(job, { status: "running", lastPaymentCheckAt: now, pending: this.deps.sealer.seal({ extraction, schema: [] } satisfies Pending) });
      return running ? this.complete(running) : ((await this.deps.store.get(job.id)) ?? job);
    }
    const schema = confirmationSchema(extraction, payload.request.language);
    const next = await this.deps.store.update(job, {
      status: "awaiting_input",
      lastPaymentCheckAt: now,
      pending: this.deps.sealer.seal({ extraction, schema } satisfies Pending),
    });
    this.log("claim_check.awaiting_input", { jobId: job.id, statements: extraction.statements.length });
    return next ?? ((await this.deps.store.get(job.id)) ?? job);
  }

  /** Stage 2 for a job in "running": check, store the report, delete the input, submit the result hash. */
  private async complete(job: Job): Promise<Job> {
    const now = this.now();
    let report: string;
    try {
      const payload = this.deps.sealer.open<Payload>(job.payload!);
      const pending = job.pending ? this.deps.sealer.open<Pending>(job.pending) : null;
      const extraction = pending?.extraction ?? extract(payload.request, payload.sources);
      const asked = (pending?.schema ?? []).filter((i) => i.type === "option").map((i) => i.id.slice(2));
      const result = runCheck(payload.request, extraction, payload.sources, pending?.decisions ?? {}, now, asked);
      report = renderReport(payload.request, result, payload.sources, now);
    } catch (e) {
      this.log("claim_check.check_failed", { jobId: job.id, error: e instanceof Error ? e.name : "unknown" });
      return this.fail(job, "check_failed");
    }
    const resultHash = outputHash(job.identifierFromPurchaser, report);
    const done = await this.deps.store.update(job, {
      status: "completed",
      result: this.deps.sealer.seal(report),
      resultHash,
      payload: null,
      pending: null,
      completedAt: now,
    });
    if (!done) return (await this.deps.store.get(job.id)) ?? job;
    this.log("claim_check.completed", { jobId: job.id });
    return this.submit(done, now);
  }

  private async submit(job: Job, now: Date): Promise<Job> {
    if (now.getTime() > job.submitResultTime.getTime()) {
      // Too late for the contract; the buyer can reclaim the funds. Keep the report for the buyer anyway.
      return (await this.deps.store.update(job, { message: "submit_deadline_missed", resultSubmittedAt: null, lastPaymentCheckAt: now })) ?? job;
    }
    try {
      await this.deps.payment.submitResult(job.blockchainIdentifier, job.resultHash!);
      return (await this.deps.store.update(job, { resultSubmittedAt: now, lastPaymentCheckAt: now })) ?? job;
    } catch (e) {
      this.log("claim_check.submit_failed", { jobId: job.id, error: e instanceof Error ? e.name : "unknown" });
      return (await this.deps.store.update(job, { lastPaymentCheckAt: now })) ?? job;
    }
  }

  private async fail(job: Job, reason: string): Promise<Job> {
    const now = this.now();
    const failed = await this.deps.store.update(job, {
      status: "failed",
      message: reason,
      refundDue: true,
      payload: null,
      pending: null,
      completedAt: now,
    });
    return failed ? this.refund(failed, now) : ((await this.deps.store.get(job.id)) ?? job);
  }

  private async refund(job: Job, now: Date): Promise<Job> {
    try {
      await this.deps.payment.authorizeRefund(job.blockchainIdentifier);
      this.log("claim_check.refund_authorised", { jobId: job.id });
      return (await this.deps.store.update(job, { refundRequestedAt: now, lastPaymentCheckAt: now })) ?? job;
    } catch (e) {
      this.log("claim_check.refund_failed", { jobId: job.id, error: e instanceof Error ? e.name : "unknown" });
      return (await this.deps.store.update(job, { lastPaymentCheckAt: now })) ?? job;
    }
  }

  private async purgeIfDue(job: Job, now: Date): Promise<Job> {
    const due = job.completedAt && job.completedAt.getTime() + this.cfg.retentionHours * 3_600_000 <= now.getTime();
    if (!due || (job.result === null && job.payload === null && job.pending === null)) return job;
    return (await this.deps.store.update(job, { result: null, payload: null, pending: null, purgedAt: now })) ?? job;
  }

  /** Worker tick: advances every job that needs attention. */
  async tick(limit = 50): Promise<{ seen: number }> {
    const now = this.now();
    const jobs = await this.deps.store.due(now, this.cfg.retentionHours * 3_600_000, limit);
    for (const j of jobs) await this.advance(j);
    return { seen: jobs.length };
  }
}

function publicFailure(code: string | null): string {
  switch (code) {
    case "payment_not_received":
      return "No payment was received in time. Nothing was charged.";
    case "payment_invalid":
      return "The payment was invalid. Nothing was checked.";
    case "check_failed":
      return "The check could not be completed. A refund was authorised.";
    default:
      return "The job failed.";
  }
}

export { LIMITS };
