/**
 * M20 Claim-Check (Masumi MIP-003 agent): hashing (MIP-004 / RFC 8785), input
 * parsing, evidence, extraction, confirmation, the check over the Street's
 * quality gates, the report, and the job state machine against a simulated
 * Masumi payment service.
 */
import { createHash, randomBytes } from "node:crypto";
import { beforeEach, describe, expect, it } from "vitest";
import { canonicalJson, inputHash, outputHash } from "@/claim-check/hash";
import { parseStartInput, START_SCHEMA, type ClaimCheckRequest } from "@/claim-check/input";
import { bestExcerpt, parseEvidence } from "@/claim-check/evidence";
import { extract, MAX_CONFIRMATIONS } from "@/claim-check/extract";
import { confirmationSchema, parseConfirmation } from "@/claim-check/confirm";
import { runCheck } from "@/claim-check/check";
import { renderReport } from "@/claim-check/report";
import { Sealer } from "@/claim-check/crypto";
import { ClaimCheckError, ClaimCheckService } from "@/claim-check/service";
import { MemoryJobStore } from "@/claim-check/store";
import { HttpPaymentService, type CreatePaymentInput, type OnChainState, type PaymentRequest, type PaymentService } from "@/claim-check/payment";

const sha = (s: string) => createHash("sha256").update(s, "utf8").digest("hex");
const req = (over: Partial<ClaimCheckRequest> = {}): ClaimCheckRequest => {
  const p = parseStartInput({ text: "x".repeat(40), channel: "website", language: "de" });
  if (!p.ok) throw new Error(JSON.stringify(p.errors));
  return { ...p.value, ...over };
};

describe("M20 hashing (MIP-004, RFC 8785)", () => {
  it("canonicalises JSON: sorted keys, no whitespace, ES numbers", () => {
    expect(canonicalJson({ b: 2, a: [1, "x", { d: true, c: null }] })).toBe('{"a":[1,"x",{"c":null,"d":true}],"b":2}');
    expect(canonicalJson({ n: [1.0, 0.1, 1e21, -0, 100] })).toBe('{"n":[1,0.1,1e+21,0,100]}');
    expect(canonicalJson({ "é": 1, z: 2, A: 3 })).toBe('{"A":3,"z":2,"é":1}');
    expect(canonicalJson({ s: 'quote " and \n' })).toBe('{"s":"quote \\" and \\n"}');
    expect(canonicalJson({ a: undefined, b: 1 })).toBe('{"b":1}');
    expect(() => canonicalJson({ x: Number.NaN })).toThrow();
  });

  it("input hash = sha256(identifier;JCS(input_data)), output hash = sha256(identifier;result)", () => {
    const data = { text: "Hallo", channel: "website" };
    expect(inputHash("abc123def45678", data)).toBe(sha('abc123def45678;{"channel":"website","text":"Hallo"}'));
    expect(inputHash("abc123def45678", { channel: "website", text: "Hallo" })).toBe(inputHash("abc123def45678", data));
    expect(outputHash("abc123def45678", "# Report")).toBe(sha("abc123def45678;# Report"));
  });
});

describe("M20 input", () => {
  const base = { text: "Unsere Lösung senkt die Kosten deutlich und schnell für alle.", channel: "website", language: "de" };

  it("accepts option answers as value, [value], index or [index], and the key/value list form", () => {
    for (const channel of ["website", ["website"], 0, [0], "0"]) expect(parseStartInput({ ...base, channel }).ok).toBe(true);
    const list = Object.entries(base).map(([key, value]) => ({ key, value }));
    expect(parseStartInput(list)).toMatchObject({ ok: true, value: { channel: "website" } });
  });

  it("rejects unknown fields, short text and unknown channels", () => {
    expect(parseStartInput({ ...base, extra: 1 })).toMatchObject({ ok: false, errors: [{ field: "extra" }] });
    expect(parseStartInput({ ...base, text: "kurz" })).toMatchObject({ ok: false });
    expect(parseStartInput({ ...base, channel: "tiktok" })).toMatchObject({ ok: false });
  });

  it("serves an input schema whose ids are exactly the accepted fields", () => {
    expect(START_SCHEMA.map((f) => f.id)).toEqual(["text", "channel", "language", "evidence", "competitors", "customer_name"]);
  });
});

describe("M20 evidence and extraction", () => {
  const evidence = `Testbericht Q3 | https://example.com/test
Im Test reduzierte die Plattform den Aufwand für Audits um 40 % bei 12 Kunden.
---
[Wettbewerber: Vendor A]
Vendor A braucht für die Einrichtung im Schnitt drei Tage.
---
[Kundenfreigabe]
Die Muster GmbH stimmt der Nennung als Referenz zu.`;

  it("parses sources with title, URL and markers", () => {
    const s = parseEvidence(evidence, "claim-check");
    expect(s.map((x) => [x.id, x.title, x.url, x.competitorName ?? null, x.customerApproval])).toEqual([
      ["src-1", "Testbericht Q3", "https://example.com/test", null, false],
      ["src-2", "Beleg 2", null, "Vendor A", false],
      ["src-3", "Beleg 3", null, null, true],
    ]);
    expect(s[0]!.content.startsWith("Im Test")).toBe(true);
  });

  it("finds a verbatim supporting sentence only when every number matches", () => {
    const [src] = parseEvidence(evidence, "claim-check");
    expect(bestExcerpt("Unsere Plattform reduziert den Aufwand für Audits um 40 %.", src!)).toMatch(/^Im Test reduzierte/);
    expect(bestExcerpt("Unsere Plattform reduziert den Aufwand für Audits um 50 %.", src!)).toBeNull();
  });

  it("marks figures, promises, comparisons and regulatory statements as assertions; calls to action are not", () => {
    const r = req({
      text: "Unsere Plattform reduziert den Aufwand für Audits um 40 %. Sie ist DSGVO-konform. Wir sind schneller als Vendor A. Fordern Sie eine Demo an!",
      competitors: "Vendor A",
    });
    const ex = extract(r, parseEvidence(evidence, "claim-check"));
    expect(ex.statements.map((s) => [s.id, s.assertion, s.kind])).toEqual([
      ["s1", true, "fact"],
      ["s2", true, "fact"],
      ["s3", true, "fact"],
      ["s4", false, "suggestion"],
    ]);
    expect(ex.statements[0]!.evidence).toHaveLength(1);
    expect(ex.statements[1]!.reasons).toContain("conformity");
    expect(ex.statements[2]!.reasons).toContain("comparative");
  });

  it("treats ad copy line by line with the ad field from the prefix", () => {
    const ex = extract(req({ channel: "google_ad", text: "Headline: Audits 40 % schneller fertig\nDescription: Weniger Aufwand für Ihr Compliance-Team mit unserer Plattform." }), []);
    expect(ex.statements.map((s) => s.adField)).toEqual(["google_headline", "google_description"]);
  });
});

describe("M20 confirmation", () => {
  const ex = extract(req({ text: "Wir senken Kosten um 30 %. Wir sparen 2 Stunden am Tag. Rufen Sie uns an." }), []);
  const schema = confirmationSchema(ex, "de");

  it("asks for assertions only, plus the authorisation", () => {
    expect(schema.map((i) => `${i.id}:${i.type}`)).toEqual(["info:none", "c_s1:option", "c_s2:option", "authorised:boolean"]);
  });

  it("parses labels and indices; without authorisation nothing is approved, remove still counts", () => {
    expect(parseConfirmation({ c_s1: [0], c_s2: "Streichen", authorised: true }, schema)).toEqual({ ok: true, value: { s1: "confirmed", s2: "remove" } });
    expect(parseConfirmation({ c_s1: 0, c_s2: [2] }, schema)).toEqual({ ok: true, value: { s1: "not_confirmed", s2: "remove" } });
    expect(parseConfirmation({}, schema)).toEqual({ ok: true, value: { s1: "not_confirmed", s2: "not_confirmed" } });
    expect(parseConfirmation({ c_s9: 0 }, schema)).toMatchObject({ ok: false, errors: [{ field: "c_s9" }] });
    expect(parseConfirmation({ c_s1: 7 }, schema)).toMatchObject({ ok: false, errors: [{ field: "c_s1" }] });
  });

  it("asks for at most MAX_CONFIRMATIONS statements", () => {
    const many = extract(req({ text: Array.from({ length: 40 }, (_, i) => `Wir sparen ${i + 1} Stunden.`).join(" ") }), []);
    expect(confirmationSchema(many, "en").filter((i) => i.type === "option")).toHaveLength(MAX_CONFIRMATIONS);
  });
});

describe("M20 check over the Street's gates", () => {
  const evidence = `Testbericht | https://example.com/t
Im Test reduzierte die Plattform den Aufwand für Audits um 40 % bei 12 Kunden.
---
[Wettbewerber: Vendor A]
Vendor A ist bei der Einrichtung langsamer als die Plattform.`;
  const r = req({
    text: "Unsere Plattform reduziert den Aufwand für Audits um 40 %. Sie ist garantiert DSGVO-konform.\nUnsere Plattform ist bei der Einrichtung schneller als Vendor A. Wir sind immer für Sie da.\nFordern Sie jetzt eine Demo an!",
    evidence,
    competitors: "Vendor A",
  });
  const sources = parseEvidence(evidence, "claim-check");
  const ex = extract(r, sources);

  it("passes confirmed, backed statements; leaves out what still fails; softens absolutes", () => {
    const res = runCheck(r, ex, sources, { s1: "confirmed", s2: "confirmed", s3: "confirmed", s4: "not_confirmed" });
    const v = Object.fromEntries(res.statements.map((s) => [s.id, s.verdict]));
    expect(v).toEqual({ s1: "ok", s2: "removed", s3: "ok", s4: "change", s5: "ok" });
    // G7c: a conformity statement needs a compliance claim WITH evidence for the product.
    expect(res.statements[1]!.findings.map((f) => f.gate)).toContain("G7c_product_conformity");
    expect(res.statements[3]!.corrected).toBe("Wir sind in der Regel für Sie da.");
    expect(res.correctedText).toBe(
      "Unsere Plattform reduziert den Aufwand für Audits um 40 %.\n\nUnsere Plattform ist bei der Einrichtung schneller als Vendor A. Wir sind in der Regel für Sie da.\n\nFordern Sie jetzt eine Demo an!",
    );
    expect(res.correctedPassed).toBe(true);
    expect(res.requiresExpertReview).toBe(true);
  });

  it("without confirmation the comparison and the figure are left out", () => {
    const res = runCheck(r, ex, sources, {});
    expect(res.statements.find((s) => s.id === "s1")!.findings.map((f) => f.gate)).toContain("G5_unsupported_assertions");
    expect(res.statements.find((s) => s.id === "s3")!.findings.map((f) => f.gate)).toContain("G7b_comparative_support");
    expect(res.correctedText).not.toContain("40 %");
    expect(res.correctedText).not.toContain("Vendor A");
  });

  it("checks channel limits for ads (G13) and customer approval for case studies (G12)", () => {
    const ad = req({ channel: "google_ad", text: "Headline: Mehr Zeit für das Wesentliche in Ihrem Team\nDescription: Planen Sie Ihre Woche." });
    const adRes = runCheck(ad, extract(ad, []), [], {});
    expect(adRes.statements[0]!.findings.map((f) => f.gate)).toContain("G13_channel_limits");

    const cs = req({ channel: "case_study", customerName: "Muster GmbH", text: "Die Muster GmbH nutzt unsere Lösung seit Jahren mit Erfolg im Einkauf." });
    expect(runCheck(cs, extract(cs, []), [], {}).general.map((f) => f.gate)).toContain("G12_customer_approval");
    const ok = parseEvidence("[Kundenfreigabe]\nDie Muster GmbH stimmt der Nennung als Referenz zu.", "claim-check");
    expect(runCheck(cs, extract(cs, ok), ok, {}).general.map((f) => f.gate)).not.toContain("G12_customer_approval");
  });

  it("renders a report in the requested language with the corrected copy", () => {
    const res = runCheck(r, ex, sources, { s1: "confirmed" });
    const de = renderReport(r, res, sources, new Date("2026-11-30T10:00:00Z"));
    expect(de).toContain("# Claim-Check – Prüfbericht");
    expect(de).toContain("## Korrigierte Fassung");
    expect(de).toContain("nicht, ob eine Aussage inhaltlich wahr ist");
    const en = renderReport({ ...r, language: "en" }, res, sources, new Date("2026-11-30T10:00:00Z"));
    expect(en).toContain("## Corrected copy");
  });
});

// ── Job state machine against a simulated payment service ──

class FakePayment implements PaymentService {
  states = new Map<string, OnChainState | null>();
  created: CreatePaymentInput[] = [];
  submitted: { id: string; hash: string }[] = [];
  refunded: string[] = [];
  failSubmit = false;
  hashOverride?: string;
  private n = 0;

  async createPayment(input: CreatePaymentInput): Promise<PaymentRequest> {
    this.created.push(input);
    const id = `bc-${++this.n}-${"a".repeat(40)}`;
    this.states.set(id, null);
    return {
      blockchainIdentifier: id,
      agentIdentifier: "agent".padEnd(60, "x"),
      inputHash: this.hashOverride ?? input.inputHash,
      resultHash: null,
      onChainState: null,
      payByTime: String(input.payByTime.getTime()),
      submitResultTime: String(input.submitResultTime.getTime()),
      unlockTime: String(input.submitResultTime.getTime() + 6 * 3_600_000),
      externalDisputeUnlockTime: String(input.submitResultTime.getTime() + 12 * 3_600_000),
      RequestedFunds: [{ amount: "5000000", unit: "usdm-unit" }],
      SmartContractWallet: { walletVkey: "vkey-1" },
    };
  }
  async getPayment(id: string) {
    if (!this.states.has(id)) return null;
    return { blockchainIdentifier: id, onChainState: this.states.get(id) ?? null } as PaymentRequest;
  }
  async submitResult(id: string, hash: string) {
    if (this.failSubmit) throw new Error("down");
    this.submitted.push({ id, hash });
    this.states.set(id, "ResultSubmitted");
    return { blockchainIdentifier: id } as PaymentRequest;
  }
  async authorizeRefund(id: string) {
    this.refunded.push(id);
    return { blockchainIdentifier: id } as PaymentRequest;
  }
}

describe("M20 job flow (MIP-003)", () => {
  let now: Date;
  let payment: FakePayment;
  let store: MemoryJobStore;
  let service: ClaimCheckService;
  const key = randomBytes(32).toString("base64");
  const purchaser = "a1b2c3d4e5f60718";
  const input = {
    text: "Unsere Plattform reduziert den Aufwand für Audits um 40 %. Fordern Sie jetzt eine Demo an!",
    channel: "website",
    language: "de",
    evidence: "Im Test reduzierte die Plattform den Aufwand für Audits um 40 % bei 12 Kunden.",
  };
  const tick = (ms: number) => (now = new Date(now.getTime() + ms));

  beforeEach(() => {
    now = new Date("2026-12-01T09:00:00Z");
    payment = new FakePayment();
    store = new MemoryJobStore(() => now);
    service = new ClaimCheckService({ store, payment, sealer: new Sealer(key), agentIdentifier: "agent".padEnd(60, "x"), clock: () => now });
  });

  it("start → awaiting_payment → funds locked → awaiting_input → provide_input → completed, result hash on-chain", async () => {
    const started = await service.startJob({ identifier_from_purchaser: purchaser, input_data: input });
    expect(started).toMatchObject({ status: "success", input_hash: inputHash(purchaser, input), sellerVKey: "vkey-1", amounts: [{ amount: "5000000", unit: "usdm-unit" }] });
    expect(payment.created[0]!.inputHash).toBe(inputHash(purchaser, input));
    expect(await service.status(started.job_id)).toMatchObject({ status: "awaiting_payment" });

    payment.states.set(started.blockchainIdentifier, "FundsLocked");
    tick(11_000);
    const waiting = await service.status(started.job_id);
    expect(waiting.status).toBe("awaiting_input");
    const schema = (waiting as { input_data: { id: string }[] }).input_data;
    expect(schema.map((i) => i.id)).toEqual(["info", "c_s1", "authorised"]);

    expect(await service.provideInput({ job_id: started.job_id, input_data: { c_s1: [0], authorised: true } })).toEqual({ status: "success" });
    const done = (await service.status(started.job_id)) as { status: string; result: string; result_hash: string };
    expect(done.status).toBe("completed");
    expect(done.result).toContain("Unsere Plattform reduziert den Aufwand für Audits um 40 %.");
    expect(done.result_hash).toBe(outputHash(purchaser, done.result));
    expect(payment.submitted).toEqual([{ id: started.blockchainIdentifier, hash: done.result_hash }]);

    // Input deleted after the check; only hashes and the sealed report remain.
    const stored = store.jobs.get(started.job_id)!;
    expect(stored.payload).toBeNull();
    expect(stored.pending).toBeNull();
    expect(stored.result).not.toContain("Audits"); // sealed
    await expect(service.provideInput({ job_id: started.job_id, input_data: {} })).rejects.toMatchObject({ status: 409 });

    // After the retention period the report is deleted too.
    tick(73 * 3_600_000);
    await service.tick();
    expect(store.jobs.get(started.job_id)!.result).toBeNull();
    expect(await service.status(started.job_id)).toMatchObject({ status: "completed", result: "" });
  });

  it("is idempotent for the same purchase and validates the request", async () => {
    const a = await service.startJob({ identifier_from_purchaser: purchaser, input_data: input });
    const b = await service.startJob({ identifier_from_purchaser: purchaser, input_data: { ...input } });
    expect(b.job_id).toBe(a.job_id);
    expect(payment.created).toHaveLength(1);
    await expect(service.startJob({ identifier_from_purchaser: "not-hex", input_data: input })).rejects.toMatchObject({ status: 400 });
    await expect(service.startJob({ identifier_from_purchaser: purchaser, input_data: { ...input, channel: "fax" } })).rejects.toMatchObject({ status: 400 });
    await expect(service.status("00000000-0000-0000-0000-000000000000")).rejects.toBeInstanceOf(ClaimCheckError);
  });

  it("refuses a payment request with a different input hash", async () => {
    payment.hashOverride = "f".repeat(64);
    await expect(service.startJob({ identifier_from_purchaser: purchaser, input_data: input })).rejects.toMatchObject({ status: 502 });
  });

  it("fails without charge when no payment arrives in time", async () => {
    const s = await service.startJob({ identifier_from_purchaser: purchaser, input_data: input });
    tick(66 * 60_000);
    expect(await service.status(s.job_id)).toMatchObject({ status: "failed", message: expect.stringContaining("Nothing was charged") });
    expect(store.jobs.get(s.job_id)!.payload).toBeNull();
    expect(payment.refunded).toEqual([]);
  });

  it("runs the check without answers shortly before the deadline", async () => {
    const s = await service.startJob({ identifier_from_purchaser: purchaser, input_data: input });
    payment.states.set(s.blockchainIdentifier, "FundsLocked");
    tick(11_000);
    await service.tick();
    expect(store.jobs.get(s.job_id)!.status).toBe("awaiting_input");
    tick(12 * 3_600_000 - 29 * 60_000);
    await service.tick();
    const done = (await service.status(s.job_id)) as { status: string; result: string };
    expect(done.status).toBe("completed");
    expect(done.result).toContain("Ihre Angabe: keine Antwort");
    expect(payment.submitted).toHaveLength(1);
  });

  it("retries the result submission when the payment service was down", async () => {
    const s = await service.startJob({ identifier_from_purchaser: purchaser, input_data: { ...input, text: "Fordern Sie jetzt eine Demo an und sprechen Sie mit unserem Team!" } });
    payment.states.set(s.blockchainIdentifier, "FundsLocked");
    payment.failSubmit = true;
    tick(11_000);
    expect(await service.status(s.job_id)).toMatchObject({ status: "completed" }); // nothing to confirm → checked right away
    expect(payment.submitted).toHaveLength(0);
    payment.failSubmit = false;
    tick(11_000);
    await service.tick();
    expect(payment.submitted).toHaveLength(1);
    expect(store.jobs.get(s.job_id)!.resultSubmittedAt).not.toBeNull();
  });

  it("authorises a refund when the check cannot run after payment", async () => {
    const s = await service.startJob({ identifier_from_purchaser: purchaser, input_data: input });
    // Key rotated: the stored input can no longer be opened.
    const other = new ClaimCheckService({ store, payment, sealer: new Sealer(randomBytes(32).toString("base64")), agentIdentifier: "a".repeat(60), clock: () => now });
    payment.states.set(s.blockchainIdentifier, "FundsLocked");
    tick(11_000);
    expect(await other.status(s.job_id)).toMatchObject({ status: "failed", message: expect.stringContaining("refund") });
    expect(payment.refunded).toEqual([s.blockchainIdentifier]);
  });

  it("reports availability and the input schema", () => {
    expect(service.availability()).toMatchObject({ status: "available", type: "masumi-agent" });
    expect(service.inputSchema().input_data[0]!.id).toBe("text");
    const paused = new ClaimCheckService({ store, payment, sealer: new Sealer(key), agentIdentifier: "x", config: { available: false } });
    expect(paused.availability().status).toBe("unavailable");
  });
});

describe("M20 payment service client", () => {
  it("sends the token header and the documented body; unwraps the envelope; maps 404 to null", async () => {
    const calls: { url: string; init: RequestInit }[] = [];
    const fetchImpl = (async (url: string, init: RequestInit) => {
      calls.push({ url, init });
      if (url.endsWith("/payment/resolve-blockchain-identifier/")) return new Response("{}", { status: 404 });
      return Response.json({ status: "success", data: { blockchainIdentifier: "bc-1" } });
    }) as unknown as typeof fetch;
    const c = new HttpPaymentService({ baseUrl: "http://pay:3001/api/v1/", token: "t0k", network: "Preprod", agentIdentifier: "a".repeat(60), fetchImpl });
    const p = await c.createPayment({ inputHash: "ab".repeat(32), identifierFromPurchaser: "a1b2c3d4e5f60718", payByTime: new Date(0), submitResultTime: new Date(1000) });
    expect(p.blockchainIdentifier).toBe("bc-1");
    expect(calls[0]!.url).toBe("http://pay:3001/api/v1/payment/");
    expect((calls[0]!.init.headers as Record<string, string>).token).toBe("t0k");
    expect(JSON.parse(String(calls[0]!.init.body))).toEqual({
      inputHash: "ab".repeat(32),
      network: "Preprod",
      agentIdentifier: "a".repeat(60),
      identifierFromPurchaser: "a1b2c3d4e5f60718",
      payByTime: "1970-01-01T00:00:00.000Z",
      submitResultTime: "1970-01-01T00:00:01.000Z",
    });
    expect(await c.getPayment("bc-x")).toBeNull();
    await c.submitResult("bc-1", "cd".repeat(32));
    expect(JSON.parse(String(calls[2]!.init.body))).toEqual({ blockchainIdentifier: "bc-1", network: "Preprod", submitResultHash: "cd".repeat(32) });
  });
});
