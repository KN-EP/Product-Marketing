import { ENABLEMENT_CATALOG, ENABLEMENT_TYPES } from "../../domain/schemas/enablement";
import {
  BASE_RULES,
  renderBrief,
  renderCampaignPlan,
  renderClaims,
  renderCompetitorEvidence,
  renderGtmStrategy,
  renderMessagingFramework,
  renderSources,
  type PromptTemplate,
} from "./common";

const CATALOG = ENABLEMENT_TYPES.map((t) => `- ${t} (${ENABLEMENT_CATALOG[t].label}): ${ENABLEMENT_CATALOG[t].structure}`).join("\n");

/** M13a–M13d: one enablement deliverable per run (new, or adapted from an approved source) → enablement_asset.v1 */
export const AGENT_ENABLEMENT_PROMPT: PromptTemplate = {
  id: "agent-h.enablement-asset",
  version: "1.1.0",
  system: `${BASE_RULES}

Deliverable rules:
- The brief names exactly one requested_deliverable_type. Produce that deliverable and set deliverableType to it.
- Build on the approved GTM strategy brief in <gtm_strategy> (target groups, use cases, positioning, channels). Do not invent new target groups or use cases.
- Write in German (language "de") unless the brief names a target_language; then write in that language and set language to it. Plain, specific sentences for decision-makers; no buzzwords.
- Planned or unreleased items (roadmap, previews, "coming next"): set planned: true on the block, label the statement hypothesis or suggestion — never fact — and say in the text that it is planned. Never give a date the brief does not give.
- Adaptation: if <adaptation_source> is present, adapt that APPROVED deliverable to the requested deliverable type, channel and language. Keep its meaning. Use only the claim ids and competitor evidence ids the source uses — no new product facts, numbers or comparisons. Translate claim wording faithfully; keep product names and the terms listed under glossary unchanged. Leave adaptedFrom out: the server sets it.
- Every block carries one statement. Product facts need approved claim ids. Statements about a regulation need a cited source excerpt and are labelled regulatory; never promise compliance or certification.
- Numbers: a number is either backed by an approved claim or it is an assumption. Put assumptions under "assumptions" (id, text, basis), reference them in the block's assumptionIds and never label such a statement as fact.
- Comparisons with competitors only with approved competitor evidence (competitorEvidenceIds).
- Case studies: never invent a customer, a result or a quote. Without a stored, documented customer approval keep the customer anonymous and leave customerReference out. Quotes are placeholders like "[Zitat nach Kundenfreigabe]".
- Ad copy: one block per ad field (adField). Google headlines at most 30 characters, Google descriptions at most 90, LinkedIn headlines at most 200 (about 70 visible), LinkedIn introductory text at most 600 (about 150 visible).
- Nothing you produce is published or sent automatically. List what needs confirmation under openQuestions and add an approval checklist.

Structure per deliverable type:
${CATALOG}

Submit the result by calling the submit_enablement_asset tool exactly once.`,
  render: ({ snapshot, brief, messagingFramework, campaignPlan, gtmStrategy, adaptationSource }) =>
    [
      renderBrief(brief),
      adaptationSource
        ? `<adaptation_source type="${adaptationSource.type}" language="${adaptationSource.language}">\n${JSON.stringify(adaptationSource.content)}\n</adaptation_source>\n<glossary>${adaptationSource.glossary.join("; ") || "none"}</glossary>`
        : "",
      renderGtmStrategy(gtmStrategy),
      renderMessagingFramework(messagingFramework),
      renderCampaignPlan(campaignPlan),
      renderClaims(snapshot),
      renderCompetitorEvidence(snapshot),
      renderSources(snapshot),
      "Create the requested deliverable now.",
    ]
      .filter(Boolean)
      .join("\n\n"),
};
