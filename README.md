# ExtendPartner Product Marketing OS 3.0

AI-assisted, human-managed Product Marketing operating system for B2B technology companies.
Built by ExtendPartner Solutions GmbH.

## Positioning: a governed system of record, not a prompt plugin

Prompt-based skill sets (e.g. a "product management" or "product marketing" plugin for an AI
assistant) are fast: they draft specs, briefs and messaging in a conversation. They forget everything
afterwards and control nothing. For compliance-driven and regulated customers that is the gap — their
product marketing makes statements about security, privacy and regulation that must be true, current
and approved.

| | Prompt plugin | Product Marketing OS ("the street") |
|---|---|---|
| Knowledge | per conversation | approved claims, sources, competitor evidence, interviews — kept and versioned |
| Truth | whatever the model writes | every statement labelled fact / interpretation / hypothesis / suggestion; facts need approved claims or verbatim excerpts (gates G1–G17) |
| Approval | none | human reviewer per version; expert acknowledgement for regulatory content; audit trail |
| Change | none | a changed source or a withdrawn consent makes claims stale and blocks the export of approvals that rest on them; the regulatory radar shows every affected asset |
| Decisions | none | readiness computed in code; launch go / no-go only by a person, stored with its readiness |
| Numbers | invented if asked | computed in code (KPIs, win/loss); the model may only quote them |

The dashboard shows what the system enforced (approvals, blocked approvals and exports, refused
"go" decisions, stale claims, open regulatory alerts). The full street runs as a managed service
(senior-led by ExtendPartner); a lighter, conversational entry product ("PMM Lite" — skills plus a
"gates lite" check) can start the work before a tenant exists.

> **Demo data disclaimer.** The seeded tenant "Nordlicht Demo (fiktiv)" contains only
> **synthetic** example data. It is not a real company's product, does not describe real
> features and implies no approval by any company.

## Status

This repository is being built milestone by milestone (see `IMPLEMENTATION_PLAN.md`).

| Milestone | Scope | Status |
|---|---|---|
| M0 | Plan, specs, repo hygiene | ✅ done |
| M1 | Data model (Prisma schema), Docker Compose, least-privilege DB role | ✅ done, initial migration applied |
| M2 | Domain core: agent schemas, quality gates, claim/asset/workflow state machines, Markdown export | ✅ done, 27 unit tests passing |
| M3 | Next.js app shell, auth, tenant-scoped data-access layer | ✅ done, integration test H passing |
| M4 | LLM provider abstraction (Anthropic + simulated), agents A/B/C | ✅ done |
| M5 | Workflow engine, persistence, run history, review persistence | ✅ done |
| M6 | UI pages, review screen, guided `/demo`, human_edit provenance | ✅ done |
| M7 | Demo correctness (QA), demo reset, hardening, Playwright E2E | 🔍 in review |
| M8–M10 | Campaign package: campaigns, agents D/E/F (campaign plan, content matrix, sales play), `/campaigns`, guided demo steps 16–19 | 🔍 in review (`feature/m8-gtm-capabilities`) |
| M11 | KPI analysis: KPI tree from the approved plan, CSV import, computed target vs. actual, agent G performance review (gate G10), demo steps 20–22 | 🔍 in review (`feature/m11-kpi-analysis`, stacked on M8–M10) |
| M12 | Strategy first: use cases & ICP, GTM strategy brief as gate, release communication | 🔍 in review (`feature/m12-strategy-first`) |
| M13 | Product assets and sales toolkit (17 deliverables, gates G11–G14) | 🔍 in review (`feature/m13-assets-sales-toolkit`) |
| M14 | Win/loss & research: pseudonymised interviews with consent tracking, computed statistics, win/loss synthesis (gate G15), consent withdrawal invalidates evidence, export re-checks the gates | 🔍 in review (`feature/m14-win-loss-research`) |
| M16 | Regulatory radar: watched regulatory items, recorded changes with computed impact (stale claims, affected assets with reasons), change brief, reviewer resolution; launch readiness and export follow; governance panel on the dashboard | 🔍 in review (`feature/m16-regulatory-radar`) |
| M15 | Station "Launch": staged launches (early access → GA → customers → market), readiness per phase computed in code, human go / no-go with stored readiness, launch plan (gate G16) | 🔍 in review (`feature/m15-launch`) |
| M17 | Industrial gates (from a machine-builder trial): German comparatives and superlatives, "immer/nie", regulatory vocabulary (PFAS, PPWR, MDR, FDA/GMP, CE, food contact); a comparison naming a competitor needs evidence about that competitor (G7b); product conformity needs an approved compliance claim, not only the law text (G7c); numbers quoted from a claim keep "up to" and the claim's conditions (G17, `Claim.conditions`) | 🔍 in review (`feature/m17-industry-gates`) |
| M18 | Installed base (machine builders): CSV import of installed units, triggers and target list computed in code, field-service findings handed over to sales with a 5-day deadline, closing reasons from the win/loss taxonomy, industry profile per tenant (software / machine builder reason codes), cost-per-part calculator (as is vs. retrofit vs. new machine) with the basis of every input | 🔍 in review (`feature/m18-installed-base`) |

| M19 | Rest of the product marketing role: ongoing product communication (newsletter, roadmap update, onboarding guide, messaging update; gate G19 planned items), repurposing and localisation of approved deliverables (server-written provenance, gate G18), market & competitive loop (signals with stored excerpts, computed impact, insight brief with gate G20) with an allow-listed competitor-page watcher (`npm run watch:check`, proposals need a person), PMM impact report (`/impact`, CSV) | 🔨 built (`feature/m19-role-coverage`) |
| M20 | Claim-Check as a paid agent on Masumi / Sokosumi: the five MIP-003 endpoints under `/api/mip003/claim-check/*` (off unless `CLAIM_CHECK_ENABLED=true`), input hash per MIP-004, self-hosted Masumi Payment Service, two stages (rule-based extraction → buyer confirms its statements → the Street's quality gates over a job-only knowledge snapshot → report + corrected copy), refund on failure, buyer content sealed and deleted after the check / retention period (`npm run claim-check:worker`) — see `CLAIM_CHECK.md` | 🔨 built (`feature/m20-claim-check-mip003`), Preprod test open |

## Requirements

- Node.js ≥ 22
- PostgreSQL: local via Docker Compose, or a hosted Postgres such as Neon
- An Anthropic API key is **optional**; without it the app runs in deterministic *simulated* mode.

## Database roles and URLs

| Variable | Role | Used by |
|---|---|---|
| `MIGRATION_DATABASE_URL` | schema owner (`pmm_admin` locally) | Prisma CLI only (`prisma.config.ts` → `prisma migrate …`) |
| `DATABASE_URL` | `pmm_app`, DML only | the app (`src/server/db`) and the seed |
| `TEST_DATABASE_URL` | separate test DB / Neon branch | `npm run test:integration` only |

`prisma.config.ts` loads `.env` via `dotenv/config`. The app never sees `MIGRATION_DATABASE_URL`.

**TLS for hosted Postgres (e.g. Neon).** The right parameter depends on the client that reads the URL:

| URL | Read by | Use |
|---|---|---|
| `DATABASE_URL`, `TEST_DATABASE_URL` | node-postgres (app, seed, tests) | `sslmode=verify-full` |
| `MIGRATION_DATABASE_URL`, `TEST_MIGRATION_DATABASE_URL` | Prisma schema engine (`prisma migrate`) | `sslmode=require&sslaccept=strict` |

The Prisma schema engine does not recognise `sslmode=verify-full` (unknown values are silently
accepted) and defaults to `sslaccept=accept_invalid_certs`; `sslaccept=strict` enables certificate
validation there.

## LLM mode

Live Anthropic calls happen only when `LLM_MODE=live` **and** `ANTHROPIC_API_KEY` **and**
`ANTHROPIC_MODEL` are set. Otherwise the app falls back to deterministic simulated output
(fixtures from `src/demo/fixtures.ts`) and shows a banner. The model ID comes from
`ANTHROPIC_MODEL` only — check the current IDs at
<https://platform.claude.com/docs/en/about-claude/models>.

## Workflow

`POST /api/workflows` with `{ productId, personaId, market, regulatoryTriggerId, competitorIds[3] }`
starts a `pmm_three_asset` run (editor role). The run executes after the response:
agent A → B → C (battlecard + regulatory brief); all four outputs pass the quality gates and land as
assets in `pending_review` in one transaction. A run status of `completed` never means the content is
approved — only a human reviewer can approve, via `decideAction`. Repeating a request returns the same
run (`requestNonce` deliberately starts a new one). Limits (`WORKFLOW_LIMITS`): 3 attempts, cost cap
checked before every model call, 2 active runs per tenant. Failed runs are retried only explicitly.

`POST /api/workflows` with `{ kind: "campaign_gtm", campaignId }` (or "Generate campaign package" on
`/campaigns/[id]`) starts a **campaign package** run for a Campaign briefing: agent D (campaign plan) →
E (content matrix) → F (sales play: outreach sequence, or a retention/loyalty play for those campaign
types). E and F get D's plan as context; all three get the latest **approved** messaging framework for the same
product and persona, if there is one. The three deliverables go through the same gates and human review. Nothing is sent,
posted or booked — approved deliverables leave the system only as Markdown exports.

**KPI analysis (M11).** On `/campaigns/[id]/performance` an editor creates the KPI tree from the
**approved** campaign plan, sets numeric targets (the plan only proposes them) and imports
measurements as CSV (`kpi,date,value`; `,` or `;`; ≤ 200 KB / 5,000 rows). Target vs. actual and
pace are computed in code. `{ kind: "campaign_performance", campaignId }` runs agent G, which writes
findings and recommendations; the server attaches the computed `kpiSnapshot`, and gate **G10**
blocks any fact that quotes a number not found in the referenced KPI results.

Before any external call the classification gate checks the tenant's
`externalModelsApproved` and `maxExternalModelClass`; restricted data never leaves the server
unless an admin raises the limit.

## Quick start

```bash
npm install
cp .env.example .env          # then fill in real values — never commit .env
# local Postgres only: docker compose up -d db
npm run db:migrate            # prisma migrate deploy, as the owner role
npm run db:seed               # synthetic demo tenants + users, as pmm_app
npm run dev                   # http://localhost:3000/login → /demo
```

Seeded demo users (password: `DEMO_USER_PASSWORD`), all synthetic:
`editor|reviewer|admin@nordlicht-demo.example` and `editor|reviewer|admin@other-demo.example`.
With `DEMO_MODE=true` in development, `/login` also shows a one-click demo identity switcher;
it is hard-disabled when `NODE_ENV=production`.

## Scripts

```bash
npm run check             # prisma generate + typecheck + unit tests + schema validation
npm run build             # prisma generate + next build
npm run test:integration  # migrates TEST_DATABASE_URL, runs tests/integration in simulated mode
npm run test:e2e          # builds, starts next against TEST_DATABASE_URL (simulated), runs Playwright
npm run demo:reset        # demo tenants only: delete runs/assets/versions/approvals/campaigns + their audit events, re-seed
npm run watch:check       # M16b: check watched competitor pages (schedule daily); changes become PROPOSED signals
npm run claim-check:worker # M20: advance Claim-Check jobs (payments, result hashes, refunds, deletion); own process
```

`test:integration` exits with code 2 and prints `NOT EXECUTED` if `TEST_DATABASE_URL` is
unset, and refuses to run if it points at the same database as `DATABASE_URL` or
`MIGRATION_DATABASE_URL`.

Line endings: `.gitattributes` enforces LF in the repository.

## Repository layout

```
prisma/schema.prisma        data model (18 core entities + join tables)
prisma.config.ts            Prisma 7 config (datasource URL, migrations, seed)
docker/                     Postgres init (least-privilege app role)
prisma/seed.ts              synthetic seed: demo tenant (fixtures) + second tenant, 3 users each
src/app/                    Next.js App Router: /login, /dashboard, /assets/[id], /api/{assets,claims,sources}/[id]
src/server/auth/            iron-session cookie, getActor() (session + Membership), demo login
src/server/db/              Prisma client (pg driver adapter), tenantDb(actor) data-access layer
src/server/llm/             LlmProvider: AnthropicProvider (server-only) + SimulatedProvider, classification gate
src/server/prompts/         versioned prompt templates for agents A/B/C (id + version)
src/server/agents/          agents A/B/C: KnowledgeSnapshot in, schema-valid output out
src/server/workflow/        pmm_three_asset run: OrchestratorAdapter + InProcessOrchestrator, limits, idempotency
src/server/review/          review persistence (submit, decide, new version, export, claim decisions) + AuditEvent
src/app/(app)/               signed-in pages (shell with banners + nav): dashboard, products, knowledge, personas,
                            competitors, workflows, assets (review screen, structured editor), approvals, settings, demo
src/components/review/      review screen: content renderer, gate report, evidence panel, decision form, editor
src/app/api/workflows/      POST start (202/200), GET [id] status + history + outputs
src/app/actions/            server actions: auth, review, workflow retry
src/components/ui/          shadcn/ui components
src/domain/                 framework-free business logic — no DB, no HTTP
  actor.ts                  principal, roles, DomainError
  knowledge/snapshot.ts     tenant-scoped read model + excerpt matching
  schemas/                  versioned Zod schemas for agent outputs
  quality-gates/gates.ts    automated checks G1–G9
  claims/claim-state.ts     claim lifecycle, evidence adequacy, stale propagation
  assets/asset-state.ts     immutable versions, review decisions
  workflow/workflow-state.ts run lifecycle, limits, idempotency
  export/markdown.ts        export of approved versions only
src/demo/fixtures.ts        synthetic demo records + simulated agent outputs
tests/unit/                 Vitest (no DB)
tests/integration/          Vitest against TEST_DATABASE_URL (tenant isolation, test H)
scripts/validate-schema.cjs offline Prisma schema validation (WASM)
```

## Documentation

`PRODUCT_SPEC.md` · `ARCHITECTURE.md` · `DATA_MODEL.md` · `SECURITY.md` · `DEMO_SCRIPT.md` · `ROADMAP.md` · `IMPLEMENTATION_PLAN.md` · `CLAIM_CHECK.md`
