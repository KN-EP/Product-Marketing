import type { Db } from "../server/db/client";

/**
 * M20 Claim-Check — job storage. Not tenant data: a job belongs to an anonymous
 * buyer on the Masumi network and is addressed by its random job id only.
 * Buyer content (payload, pending, result) is stored sealed (crypto.ts) and set
 * to null when it is no longer needed; hashes and timings stay for disputes.
 *
 * Every update is a compare-and-set on `version`, so the worker, a /status call
 * and a /provide_input call can never both advance the same job.
 */

export const JOB_STATUSES = ["awaiting_payment", "awaiting_input", "running", "completed", "failed"] as const;
export type JobStatus = (typeof JOB_STATUSES)[number];

export interface Job {
  id: string;
  identifierFromPurchaser: string;
  inputHash: string;
  blockchainIdentifier: string;
  agentIdentifier: string;
  status: JobStatus;
  payByTime: Date;
  submitResultTime: Date;
  unlockTime: Date | null;
  externalDisputeUnlockTime: Date | null;
  amounts: { amount: string; unit: string }[];
  sellerVKey: string | null;
  /** Sealed { request, sources }. Null after the check. */
  payload: string | null;
  /** Sealed { extraction, schema } while awaiting input. */
  pending: string | null;
  /** Sealed result string. Null after the retention period. */
  result: string | null;
  resultHash: string | null;
  resultSubmittedAt: Date | null;
  /** The check failed after the buyer paid: a refund has to be authorised. */
  refundDue: boolean;
  refundRequestedAt: Date | null;
  /** Short, non-sensitive status message (never buyer content). */
  message: string | null;
  lastPaymentCheckAt: Date | null;
  completedAt: Date | null;
  purgedAt: Date | null;
  version: number;
  createdAt: Date;
  updatedAt: Date;
}

export type NewJob = Omit<
  Job,
  | "status"
  | "pending"
  | "result"
  | "resultHash"
  | "resultSubmittedAt"
  | "refundDue"
  | "refundRequestedAt"
  | "message"
  | "lastPaymentCheckAt"
  | "completedAt"
  | "purgedAt"
  | "version"
  | "createdAt"
  | "updatedAt"
>;

export type JobPatch = Partial<Omit<Job, "id" | "version" | "createdAt" | "updatedAt">>;

export interface JobStore {
  create(job: NewJob): Promise<Job>;
  get(id: string): Promise<Job | null>;
  findByPurchase(identifierFromPurchaser: string, inputHash: string): Promise<Job | null>;
  /** Compare-and-set: applies the patch only if the stored version still equals job.version. */
  update(job: Job, patch: JobPatch): Promise<Job | null>;
  /** Jobs the worker has to look at: open jobs, unsubmitted results, content past retention. */
  due(now: Date, retentionMs: number, limit: number): Promise<Job[]>;
}

const isDue = (j: Job, now: Date, retentionMs: number) =>
  j.status === "awaiting_payment" ||
  j.status === "awaiting_input" ||
  j.status === "running" ||
  (j.status === "completed" && j.resultHash !== null && j.resultSubmittedAt === null && j.submitResultTime > now) ||
  (j.status === "failed" && j.refundDue && j.refundRequestedAt === null) ||
  ((j.result !== null || j.payload !== null || j.pending !== null) &&
    (j.status === "completed" || j.status === "failed") &&
    j.completedAt !== null &&
    j.completedAt.getTime() + retentionMs <= now.getTime());

export class MemoryJobStore implements JobStore {
  readonly jobs = new Map<string, Job>();
  constructor(private readonly clock: () => Date = () => new Date()) {}

  async create(job: NewJob): Promise<Job> {
    const now = this.clock();
    const j: Job = {
      ...job,
      status: "awaiting_payment",
      pending: null,
      result: null,
      resultHash: null,
      resultSubmittedAt: null,
      refundDue: false,
      refundRequestedAt: null,
      message: null,
      lastPaymentCheckAt: null,
      completedAt: null,
      purgedAt: null,
      version: 0,
      createdAt: now,
      updatedAt: now,
    };
    for (const x of this.jobs.values()) {
      if (x.blockchainIdentifier === j.blockchainIdentifier || (x.identifierFromPurchaser === j.identifierFromPurchaser && x.inputHash === j.inputHash)) {
        throw new Error("unique constraint");
      }
    }
    this.jobs.set(j.id, j);
    return { ...j };
  }
  async get(id: string) {
    const j = this.jobs.get(id);
    return j ? { ...j } : null;
  }
  async findByPurchase(identifierFromPurchaser: string, inputHash: string) {
    for (const j of this.jobs.values()) if (j.identifierFromPurchaser === identifierFromPurchaser && j.inputHash === inputHash) return { ...j };
    return null;
  }
  async update(job: Job, patch: JobPatch) {
    const cur = this.jobs.get(job.id);
    if (!cur || cur.version !== job.version) return null;
    const next: Job = { ...cur, ...patch, version: cur.version + 1, updatedAt: this.clock() };
    this.jobs.set(job.id, next);
    return { ...next };
  }
  async due(now: Date, retentionMs: number, limit: number) {
    return [...this.jobs.values()].filter((j) => isDue(j, now, retentionMs)).slice(0, limit).map((j) => ({ ...j }));
  }
}

type Row = Omit<Job, "amounts"> & { amounts: unknown };
const fromRow = (r: Row): Job => ({ ...r, amounts: (r.amounts as Job["amounts"]) ?? [] });

export class PrismaJobStore implements JobStore {
  constructor(private readonly db: Db) {}

  async create(job: NewJob): Promise<Job> {
    return fromRow(await this.db.claimCheckJob.create({ data: { ...job, amounts: job.amounts } }));
  }
  async get(id: string) {
    // Job ids are UUIDs; anything else cannot exist (and must not reach the database as a malformed uuid).
    if (!/^[0-9a-f-]{36}$/i.test(id)) return null;
    const r = await this.db.claimCheckJob.findUnique({ where: { id } });
    return r ? fromRow(r) : null;
  }
  async findByPurchase(identifierFromPurchaser: string, inputHash: string) {
    const r = await this.db.claimCheckJob.findUnique({ where: { identifierFromPurchaser_inputHash: { identifierFromPurchaser, inputHash } } });
    return r ? fromRow(r) : null;
  }
  async update(job: Job, patch: JobPatch) {
    const { amounts, ...rest } = patch;
    const n = await this.db.claimCheckJob.updateMany({
      where: { id: job.id, version: job.version },
      data: { ...rest, ...(amounts ? { amounts } : {}), version: { increment: 1 } },
    });
    return n.count === 1 ? this.get(job.id) : null;
  }
  async due(now: Date, retentionMs: number, limit: number) {
    const cutoff = new Date(now.getTime() - retentionMs);
    const rows = await this.db.claimCheckJob.findMany({
      where: {
        OR: [
          { status: { in: ["awaiting_payment", "awaiting_input", "running"] } },
          { status: "completed", resultHash: { not: null }, resultSubmittedAt: null, submitResultTime: { gt: now } },
          { status: "failed", refundDue: true, refundRequestedAt: null },
          {
            status: { in: ["completed", "failed"] },
            completedAt: { lte: cutoff },
            OR: [{ result: { not: null } }, { payload: { not: null } }, { pending: { not: null } }],
          },
        ],
      },
      orderBy: { updatedAt: "asc" },
      take: limit,
    });
    return rows.map(fromRow);
  }
}
