# Roadmap

## P0 — demonstrable MVP (in progress)
End-to-end flow per PRODUCT_SPEC, simulated + live mode, review/approval, export, tenant isolation.

## Extension M8–M12 (campaigns, digital activation, GTM)
- ✅ M8–M10: campaign briefings and the campaign package (campaign plan, content matrix, sales play)
- ✅ M11: KPI tree + CSV import + target vs. actual + performance review (F5)
- ✅ M12 strategy first: use cases & ICP, GTM strategy brief as the gate of the campaign package,
  communication vs. sales channels, release & update planning and communication

## Extension M13–M14 (coverage of the product marketing role)
- ✅ M13a product & conversion assets: product page, solution brief, whitepaper outline, thought
  leadership, regulatory explainer, case study, ad copy, webinar outline, video script, industry narrative
- ✅ M13b sales toolkit & training: pitch / first-meeting deck outline, demo story, one-pager,
  discovery guide, persona playbook, ROI argument, product training for sales
- ✅ M13c ongoing product communication (newsletter, roadmap update, onboarding guide & walkthrough,
  messaging update to all teams); planned items flagged and gated (G19)
- ✅ M13d repurposing and localisation (DE/EN): adapt an approved deliverable into another type and/or
  language, same claims only (G18), server-written provenance; glossary = product name (tenant
  glossary still open)
- M13e nurturing, MQL definition, lead scoring model
- ✅ M13f measurement, part 1: PMM impact report from the approval log (throughput, time to approval,
  first-pass rate, correction loops, gate blocks), win rate, launch decisions, KPI status; CSV.
  Still open: demand-gen funnel KPIs from HubSpot, launch adoption from product usage data
- M13g channels (Google Ads, SEO/GEO, co-marketing), ABM and expansion campaigns, regulatory calendar
- M13h suite messaging (umbrella + module level, cross-sell paths)
- ✅ M14 win/loss & research: pseudonymised interviews with consent tracking and CRM reason codes,
  computed statistics, win/loss synthesis (G15), consent withdrawal invalidates evidence, export
  re-checks the gates
- ✅ M15 station "Launch": staged launches, computed readiness per phase, human go / no-go with
  stored readiness, launch plan (G16)
- ✅ M16 regulatory radar: watched items, recorded changes with computed impact, change brief,
  reviewer resolution; governance panel on the dashboard
- ✅ M16b (competitors) allow-listed watcher for competitor pages: scheduled re-hash → PROPOSED market
  signal for a person to confirm (`npm run watch:check`). Still open: the same for regulatory sources
- ✅ M14b competitive and trend loop: market signals with stored excerpts, computed impact on
  battlecards and assets, market insight brief (G20). Still open: consistency check, customer
  meeting preparation
- M15+: HubSpot (read-only), channel audit and editorial calendar (F3), product usage data

## Extension M20 (Agent Street on Masumi / Sokosumi)
- ✅ M20 Claim-Check as a paid MIP-003 agent (`CLAIM_CHECK.md`): rule-based extraction, buyer
  confirmation (awaiting_input), the Street's gates over a job-only snapshot, report + corrected copy,
  refund on failure, content deletion. Open: Preprod test with a real payment service, registry entry
  with fixed USDM price, Sokosumi listing, optional model-based rewrite (re-gated), more agents under
  `/api/mip003/<agent>`

## P1
- Claim review reminders (`reviewDueAt`)
- Export to DOCX/PDF; Google Docs/Notion handoff
- SSO/OIDC, per-tenant audit export

## P2
- Customer adoption & expansion playbooks
- Partner GTM
- Performance reporting / attribution
- n8n orchestration adapter implementation
- Additional LLM providers; EU-hosted model option
