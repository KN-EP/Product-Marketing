# Claim-Check on Masumi / Sokosumi (M20)

Claim-Check is a small, paid agent of the Agent Street on the Masumi network (standard MIP-003),
listed on the Sokosumi marketplace. A buyer sends marketing copy, the channel, the language and —
optionally — its evidence. The agent extracts the statements, asks the buyer to confirm its
assertions, checks the copy with the Street's quality gates and returns a report plus a corrected
copy. It is a first step before the 30-day accelerator and the Product Marketing Street, not a
second product.

## What the check does — and does not do

- Rule-based and deterministic: no model is involved. The same input gives the same result, and the
  cost per job is close to zero.
- The gates check that statements are backed, approved and labelled, that quoted passages exist in
  the buyer's evidence, comparisons, superlatives, absolute promises, regulatory and conformity
  statements, figures, channel limits (ads) and customer approval (case studies). They do **not**
  check whether a statement is true. The report says so, and it is not legal advice.
- A statement the buyer confirms becomes an approved claim of the buyer for this job. Comparisons
  still need a source about the competitor; conformity statements still need proof for the product.
- The corrected copy keeps what passes, softens absolute promises where a safe rule exists and leaves
  out what still fails. It is checked again before delivery.
- Nothing is fetched from the web. Each job gets its own knowledge snapshot; no data from the Street's
  tenants or from other jobs is used.

## Endpoints (MIP-003)

All under `/api/mip003/claim-check/` and only present when `CLAIM_CHECK_ENABLED=true` (otherwise 404).

| Endpoint | Purpose |
|---|---|
| `GET /availability` | `{ status: available \| unavailable, type: "masumi-agent" }` (`CLAIM_CHECK_PAUSED=true` → unavailable) |
| `GET /input_schema` | Fields: `text`, `channel`, `language`, `evidence?`, `competitors?`, `customer_name?` |
| `POST /start_job` | `{ identifier_from_purchaser, input_data }` → payment request at the payment service, job id, timings, amounts, `input_hash` |
| `GET /status?job_id=` | `awaiting_payment` → `awaiting_input` (job-specific `input_data` schema) → `running` → `completed` (`result`, `result_hash`) or `failed` |
| `POST /provide_input` | `{ job_id, input_data }` with one answer per statement (`confirmed` / `not_confirmed` / `remove`) and `authorised` |

Input hash (MIP-004): sha256 of `identifier_from_purchaser + ";" + JCS(input_data)` (RFC 8785); the
output hash is sha256 of `identifier_from_purchaser + ";" + result`. Both are computed in
`src/claim-check/hash.ts` and covered by tests.

## Job lifecycle

1. `start_job` validates the input, computes the input hash, creates a payment request at the
   self-hosted Masumi Payment Service and stores the job. Buyer content is stored AES-256-GCM sealed
   (`CLAIM_CHECK_DATA_KEY`).
2. When the payment service reports `FundsLocked`, stage 1 extracts the statements. If there are
   assertions, the job waits for the buyer (`awaiting_input`, at most 25 statements asked).
3. After `provide_input` — or 30 minutes before `submitResultTime` without an answer — stage 2 runs
   the check, stores the report, deletes the input and submits the result hash.
4. No payment by `payByTime` → `failed`, nothing charged. Check fails after payment → `failed` and a
   refund is authorised at the payment service.
5. After the retention period (`CLAIM_CHECK_RETENTION_HOURS`, default 72) the report is deleted too.
   Hashes and timings stay for disputes.

`npm run claim-check:worker` advances jobs in the background (every 15 s); `/status` also advances
the job it is asked about. Updates are compare-and-set on a version, so both can run at once.

## Operations

1. **Masumi Payment Service** — run it on its own small host (not on the web server), with its own
   Postgres database, never exposed publicly; only the app reaches it. Start on **Preprod**.
2. **Register the agent** in the Masumi registry via the payment service: name "Claim-Check by
   ExtendPartner PM", API base URL `https://<host>/api/mip003/claim-check`, **fixed price in USDM**
   (the app does not send `RequestedFunds`). Put the agent identifier in `CLAIM_CHECK_AGENT_IDENTIFIER`.
3. **App environment** (`.env.example`): `CLAIM_CHECK_ENABLED`, `MASUMI_PAYMENT_URL`,
   `MASUMI_PAYMENT_TOKEN` (API key limited to this agent), `MASUMI_NETWORK`,
   `CLAIM_CHECK_AGENT_IDENTIFIER`, `CLAIM_CHECK_DATA_KEY`, optional retention / submit hours.
4. **Migrate** (`prisma migrate deploy`, migration `20261130150000_claim_check`) and start the worker
   as a second process/container with the same image: `npm run claim-check:worker`.
5. **Preprod test** with a test buyer wallet: start → pay → confirm → result; check that the result
   hash appears on-chain and that the buyer's input is gone from the database.
6. **Mainnet**: switch `MASUMI_NETWORK`, register again on Mainnet, apply for the Sokosumi listing.

## Open points

- Timestamps in the `start_job` response are passed through in milliseconds, as the payment service
  returns them; confirm against Sokosumi on Preprod.
- How Sokosumi sends option answers (value, index or list) — all forms are accepted; confirm on
  Preprod.
- EU AI Act risk classification and terms of use (legal review); price per check; fees and payout on
  Sokosumi.
- Optional model-based rewrite of the corrected copy (it would be gated again before delivery).
