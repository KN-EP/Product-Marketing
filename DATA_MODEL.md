# Data model

Source of truth: `prisma/schema.prisma`. Validate with `npm run db:validate`.

## Tenancy
Every tenant-owned model has `tenantId` and `@@unique([id, tenantId])`. Children reference parents
via composite FKs `(parentId, tenantId) → (id, tenantId)`, so a row cannot point at another tenant's
record at database level.

## Entities
| Model | Purpose | Notes |
|---|---|---|
| Tenant | Customer workspace | `isDemo`, `externalModelsApproved`, `maxExternalModelClass` |
| User, Membership | Identity and role per tenant | role ∈ viewer/editor/reviewer/admin |
| Product, ProductFeature | Product facts | `isSynthetic` flag |
| Source | Evidence document | stored `content` + `contentHash`; `url` nullable, never fabricated; status active/changed/invalid; classification |
| Claim | Verifiable product statement | state machine, reviewer, approvedAt, lastVerifiedAt, reviewDueAt, staleReason |
| ClaimEvidence | Claim ↔ Source link | exact `excerpt` + optional `locator` — no free-text citations |
| Persona, BuyerProblem | Buyer context | |
| ValueProposition (+ ValuePropositionClaim) | Feature × Problem × Persona, backed by claims | |
| Competitor, CompetitorEvidence | Competitive facts | evidence has its own review state |
| RegulatoryTrigger | e.g. EU AI Act | links source ids |
| Campaign | Campaign briefing (M8) | type (demand_generation / conversion / retention / loyalty / sales_enablement), objective, product, persona, market, **`communicationChannels`** (free text, e.g. LinkedIn, email, webinar) and **`salesChannels`** (fixed list: direct_sales, inside_sales, partner_reseller, marketplace, customer_success) — split in M12, formerly one `channels` list; optional `startsOn`/`endsOn` (date) and `budgetEur`; composite FKs to Product and Persona |
| WinLossInterview | Win/loss interview (M14) | product, pseudonymised `accountLabel`, segment, outcome (won / lost / churned / no_decision), optional competitor and dates, `reasons[]` + `primaryReason` (fixed taxonomy), `consentStatus` (requested / granted / declined / withdrawn), `sourceId` → the confidential `interview` source holding the notes (only with granted consent); composite FKs to Product, Competitor, Source |
| Launch | Staged launch (M15) | product, optional release, tier (tier_1 / tier_2 / tier_3), summary, pricing model, target segments, `earlyAccessOn`, `generalAvailabilityOn`, `customerLaunchOn`, `marketLaunchOn`, `externalReferences`, `internalPilot`; composite FKs to Product, Release |
| LaunchDecision | Human go / no-go for one phase (M15) | launch, phase, decision (go / no_go), comment, `readiness` (snapshot of the phase's computed checks), decided by; insert-only |
| RegulatoryWatch | Watched regulatory item (M16) | name, jurisdiction, topic, `sourceId` (current wording), optional regulatory trigger, `currentDeadline`; composite FKs |
| RegulatoryChange | Recorded change = alert (M16) | watch, kind (deadline_shift / scope_change / new_guidance / repeal / other), summary, previous/new deadline, previous/new content hash, `impact` (stale claim ids, affected assets with reasons), recorded by, `resolvedAt` / by / note |
| MarketSignal | Market or competitor signal (M14b) | kind (competitor_release / competitor_messaging / competitor_pricing / customer_feedback / sales_feedback / market_trend / analyst_report), status (proposed / confirmed / dismissed), optional competitor, title, summary, `observedOn`, `sourceId` → the source holding the verbatim excerpt (public page or internal, pseudonymised feedback), optional `watchId`, `impact` (computed on confirmation: affected assets with reasons, approved competitor evidence to re-check), recorded / decided by; composite FKs |
| CompetitorWatch | Allow-listed competitor page (M16b) | competitor, `url` (https, on the competitor's own website; unique per tenant), label, active, last hash / text / check / change / error |
| ClaimCheckJob | Claim-Check job of an anonymous Masumi buyer (M20) — **not tenant data**, reachable by its random UUID only | purchaser identifier, `inputHash` (MIP-004), `blockchainIdentifier`, status (awaiting_payment / awaiting_input / running / completed / failed), payment timings, amounts; `payload` / `pending` / `result` AES-GCM sealed and set to null after the check resp. the retention period; `resultHash`, submit / refund timestamps, `version` (compare-and-set) |
| Release | Planned release or update (M12) | product, name, version, type (major_release / feature_update / maintenance_update / security_update / deprecation), optional `plannedOn` (date), summary, `changes[]`, `audiences[]` (existing_customers, prospects, partners_resellers, internal_sales, internal_support), communication and sales channels; composite FK to Product |
| Kpi | KPI of a campaign (M11) | from the approved plan (`sourceVersionId`, `position`); human `target`, `baseline`, `unit`, `direction`, `aggregation`; unique per campaign and name; cascades with the campaign |
| KpiMeasurement | One value per KPI and period start | `@@unique([kpiId, periodStart])` → a re-import replaces; `importId` (composite FK) |
| KpiImport | CSV import record | file name, row counts, rejected rows (line + reason only), importer |
| Asset | Logical deliverable | state, `currentVersionId`; `campaignId` for campaign deliverables, `releaseId` for release communication plans (composite FKs, ON DELETE RESTRICT) |
| AssetVersion | Immutable content snapshot | `content`, `gateReport`, `gatesPassed`, `generationMode` (live/simulated) |
| WorkflowRun | Execution record | kind (`pmm_three_asset` / `campaign_strategy` / `campaign_gtm` / `campaign_performance` / `use_case_definition` / `release_communication` / `campaign_asset`), status, idempotencyKey (unique per tenant), model, prompt versions, usage, cost, error; `campaignId` for campaign runs, `releaseId` for release runs |
| Approval | Human decision on one AssetVersion | approved / rejected / changes_requested + comment |
| AuditEvent | Change log | sanitized metadata only |

## Asset types
`product_intelligence_brief` (internal input), `messaging_framework`, `competitive_battlecard`,
`regulatory_gtm_brief`, since M8 `campaign_plan`, `content_matrix`, `sales_play`, and since M11
`performance_review` (stored with the server-computed `kpiSnapshot`), since M12 `use_case_map`,
`gtm_strategy_brief` and `release_communication_plan`, and since M13 seventeen enablement
deliverables — product assets (`product_page`, `solution_brief`, `whitepaper_outline`,
`thought_leadership`, `regulatory_explainer`, `case_study`, `ad_copy`, `webinar_outline`,
`video_script`, `industry_narrative`) and the sales toolkit (`pitch_deck_outline`, `demo_story`,
`one_pager`, `discovery_guide`, `persona_playbook`, `roi_argument`, `sales_training`), since M14
`win_loss_synthesis` (stored with the server-computed `stats` and `asOf`), since M15 `launch_plan`
(stored with the server-computed `readiness`, linked via `Asset.launchId`), since M16
`regulatory_change_brief`, since M13c four ongoing-communication deliverables (`product_newsletter`,
`roadmap_update`, `onboarding_guide`, `messaging_update`; enablement_asset.v1 with `planned` blocks),
and since M14b `market_insight_brief` (stored with the server-written `signals`, `impact` and `asOf`).
Adapted deliverables (M13d) carry the server-written `adaptedFrom` (source asset and version,
source and target language, the claim and competitor evidence ids of the source). All twenty-one
share `enablement_asset.v1` (sections of blocks, each block a Statement; named assumptions; an
optional customer reference for case studies) and are linked to their campaign. Schemas:
`src/domain/schemas/agents.ts`, `campaign.ts`, `performance.ts`, `strategy.ts`, `release.ts`,
`channels.ts`, `enablement.ts`. Statements carry `kpiRefs`
(KPI names; only valid in performance reviews).

Stored content is `jsonb`, which does not keep object key order; the UI and the Markdown export put
keys back into schema order (`src/domain/schemas/display-order.ts`).

## Migrations
`20261019190729_init`, `20261020090000_human_edit_provenance`, `20261028190000_campaigns`,
`20261029090000_kpis`, `20261030120000_strategy_first` (renames `Campaign.channels` to
`communicationChannels` and moves "Sales outreach" / "Customer success" into `salesChannels`),
`20261107120000_assets_sales_toolkit` (17 new `AssetType` values; no table or data changes),
`20261109120000_win_loss_research` (`DealOutcome`, `ConsentStatus`, `WinLossInterview`, asset type
`win_loss_synthesis`), `20261109130000_launch` (`LaunchTier`, `LaunchPhase`, `GoDecision`, `Launch`,
`LaunchDecision`, `Asset.launchId`, `WorkflowRun.launchId`, asset type `launch_plan`),
`20261109140000_regulatory_radar` (`RegulatoryChangeKind`, `RegulatoryWatch`, `RegulatoryChange`,
asset type `regulatory_change_brief`), `20261130120000_ongoing_comms` (four `AssetType` values),
`20261130130000_market_loop` (`MarketSignalKind`, `MarketSignalStatus`, `MarketSignal`,
`CompetitorWatch`, asset type `market_insight_brief`), `20261130150000_claim_check`
(`ClaimCheckJobStatus`, `ClaimCheckJob`). The last three were written by hand and applied
with psql in the build sandbox: run `prisma migrate dev --create-only` once locally — it must come
out empty — before `prisma migrate deploy`.
