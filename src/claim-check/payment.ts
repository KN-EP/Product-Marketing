/**
 * M20 Claim-Check — the seller side of the Masumi Payment Service (self-hosted,
 * REST, header "token"). Only the calls the service needs. Responses come in an
 * envelope { status: "success", data }.
 *
 * The service never holds funds or keys: the payment service watches the chain,
 * the buyer locks funds in the Masumi contract, and the seller submits only the
 * result hash.
 */

export type Network = "Preprod" | "Mainnet";

export type OnChainState =
  | "FundsLocked"
  | "FundsOrDatumInvalid"
  | "ResultSubmitted"
  | "RefundRequested"
  | "Disputed"
  | "WithdrawAuthorized"
  | "RefundAuthorized"
  | "Withdrawn"
  | "RefundWithdrawn"
  | "DisputedWithdrawn";

export interface PaymentRequest {
  blockchainIdentifier: string;
  agentIdentifier: string | null;
  inputHash: string | null;
  resultHash: string | null;
  onChainState: OnChainState | null;
  /** Unix ms as strings, as the payment service returns them. */
  payByTime: string | null;
  submitResultTime: string;
  unlockTime: string;
  externalDisputeUnlockTime: string;
  RequestedFunds?: { amount: string; unit: string }[];
  SmartContractWallet?: { walletVkey: string } | null;
}

export interface CreatePaymentInput {
  inputHash: string;
  identifierFromPurchaser: string;
  payByTime: Date;
  submitResultTime: Date;
  metadata?: string;
}

export interface PaymentService {
  createPayment(input: CreatePaymentInput): Promise<PaymentRequest>;
  getPayment(blockchainIdentifier: string): Promise<PaymentRequest | null>;
  submitResult(blockchainIdentifier: string, resultHash: string): Promise<PaymentRequest>;
  authorizeRefund(blockchainIdentifier: string): Promise<PaymentRequest>;
}

export class PaymentServiceError extends Error {
  constructor(
    readonly status: number,
    message: string,
  ) {
    super(message);
  }
}

export interface HttpPaymentConfig {
  baseUrl: string; // e.g. http://masumi-payment:3001/api/v1
  token: string;
  network: Network;
  agentIdentifier: string;
  timeoutMs?: number;
  fetchImpl?: typeof fetch;
}

export class HttpPaymentService implements PaymentService {
  constructor(private readonly cfg: HttpPaymentConfig) {}

  private async call<T>(method: "GET" | "POST", path: string, body?: unknown): Promise<T> {
    const f = this.cfg.fetchImpl ?? fetch;
    const res = await f(`${this.cfg.baseUrl.replace(/\/$/, "")}${path}`, {
      method,
      headers: { token: this.cfg.token, accept: "application/json", ...(body ? { "content-type": "application/json" } : {}) },
      body: body ? JSON.stringify(body) : undefined,
      signal: AbortSignal.timeout(this.cfg.timeoutMs ?? 15_000),
      redirect: "error",
    });
    const text = await res.text();
    // Never echo the payment service's body into logs or responses: it may contain wallet data.
    if (!res.ok) throw new PaymentServiceError(res.status, `payment service ${method} ${path.split("?")[0]} failed with ${res.status}`);
    const json = JSON.parse(text) as { status?: string; data?: T } & T;
    return (json && typeof json === "object" && "data" in json ? json.data : json) as T;
  }

  createPayment(input: CreatePaymentInput): Promise<PaymentRequest> {
    return this.call("POST", "/payment/", {
      inputHash: input.inputHash,
      network: this.cfg.network,
      agentIdentifier: this.cfg.agentIdentifier,
      identifierFromPurchaser: input.identifierFromPurchaser,
      payByTime: input.payByTime.toISOString(),
      submitResultTime: input.submitResultTime.toISOString(),
      ...(input.metadata ? { metadata: input.metadata } : {}),
    });
  }

  async getPayment(blockchainIdentifier: string): Promise<PaymentRequest | null> {
    try {
      return await this.call("POST", "/payment/resolve-blockchain-identifier/", { blockchainIdentifier, network: this.cfg.network });
    } catch (e) {
      if (e instanceof PaymentServiceError && e.status === 404) return null;
      throw e;
    }
  }

  submitResult(blockchainIdentifier: string, resultHash: string): Promise<PaymentRequest> {
    return this.call("POST", "/payment/submit-result/", { blockchainIdentifier, network: this.cfg.network, submitResultHash: resultHash });
  }

  authorizeRefund(blockchainIdentifier: string): Promise<PaymentRequest> {
    return this.call("POST", "/payment/authorize-refund/", { blockchainIdentifier, network: this.cfg.network });
  }
}
