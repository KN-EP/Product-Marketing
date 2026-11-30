import type { z } from "zod";
import {
  SIMULATED_BATTLECARD_FLAWED,
  SIMULATED_CAMPAIGN_PLAN,
  SIMULATED_CONTENT_MATRIX_FLAWED,
  SIMULATED_MESSAGING_FRAMEWORK,
  SIMULATED_PRODUCT_INTELLIGENCE_BRIEF,
  SIMULATED_GTM_STRATEGY_BRIEF,
  SIMULATED_REGULATORY_BRIEF,
  SIMULATED_RELEASE_COMMUNICATION_PLAN,
  SIMULATED_SALES_PLAY_LOYALTY,
  SIMULATED_SALES_PLAY_OUTREACH,
  SIMULATED_SALES_PLAY_RETENTION,
  SIMULATED_USE_CASE_MAP,
} from "../../demo/fixtures";
import { kpiResultsFromPrompt, simulatedPerformanceReview } from "../../demo/performance";
import { simulatedAdaptation, simulatedEnablementAsset } from "../../demo/enablement-fixtures";
import { simulatedMarketInsight } from "../../demo/market-fixtures";
import { simulatedWinLossSynthesis } from "../../demo/research-fixtures";
import { SIMULATED_LAUNCH_PLAN } from "../../demo/launch-fixtures";
import { simulatedChangeBrief } from "../../demo/regulatory-fixtures";
import { ENABLEMENT_TYPES, type EnablementType } from "../../domain/schemas/enablement";
import type { AssetType } from "../../domain/schemas/agents";
import { LlmOutputInvalidError } from "./errors";
import { ZERO_USAGE, type GenerateOptions, type LlmProvider, type LlmResult, type OutputSpec, type RenderedPrompt } from "./types";

export const SIMULATED_MODEL_ID = "simulated-fixtures-v1";

const SALES_PLAYS: Record<string, unknown> = {
  outreach_sequence: SIMULATED_SALES_PLAY_OUTREACH,
  retention_play: SIMULATED_SALES_PLAY_RETENTION,
  loyalty_play: SIMULATED_SALES_PLAY_LOYALTY,
};

/**
 * The play type agent F was asked for (campaignBriefNotes → <brief>). The
 * simulated provider replays the matching fixture; unknown → outreach.
 */
export function requestedPlayType(prompt: Pick<RenderedPrompt, "user">): string {
  const m = /^requested_play_type: (\w+)$/m.exec(prompt.user);
  return m && m[1]! in SALES_PLAYS ? m[1]! : "outreach_sequence";
}

const DEFAULT_FIXTURES: Record<AssetType, unknown | ((prompt: RenderedPrompt) => unknown)> = {
  product_intelligence_brief: SIMULATED_PRODUCT_INTELLIGENCE_BRIEF,
  messaging_framework: SIMULATED_MESSAGING_FRAMEWORK,
  // Demo storyline (DEMO_SCRIPT step 7): v1 deliberately fails the gates; the
  // corrected v2 is created as a human edit ("Load prepared correction").
  competitive_battlecard: SIMULATED_BATTLECARD_FLAWED,
  regulatory_gtm_brief: SIMULATED_REGULATORY_BRIEF,
  campaign_plan: SIMULATED_CAMPAIGN_PLAN,
  // Campaign storyline: content matrix v1 contains an unsupported compliance promise → blocked.
  content_matrix: SIMULATED_CONTENT_MATRIX_FLAWED,
  sales_play: (prompt: RenderedPrompt) => SALES_PLAYS[requestedPlayType(prompt)],
  // M11: template-based review from the KPI results in the prompt (quotes only those numbers).
  performance_review: (prompt: RenderedPrompt) => simulatedPerformanceReview(kpiResultsFromPrompt(prompt.user)),
  // M12 strategy first
  use_case_map: SIMULATED_USE_CASE_MAP,
  gtm_strategy_brief: SIMULATED_GTM_STRATEGY_BRIEF,
  release_communication_plan: SIMULATED_RELEASE_COMMUNICATION_PLAN,
  // M14: template-based synthesis from the computed stats in the prompt (quotes only those numbers).
  win_loss_synthesis: (prompt: RenderedPrompt) => simulatedWinLossSynthesis(prompt.user),
  // M15: a staged plan that never says "go"; readiness is added by the server.
  launch_plan: SIMULATED_LAUNCH_PLAN,
  // M16: cites the updated watched source verbatim (read from the prompt).
  regulatory_change_brief: (prompt: RenderedPrompt) => simulatedChangeBrief(prompt.user),
  // M14b: one insight per signal in the prompt, quoting its source verbatim; only computed affected assets.
  market_insight_brief: (prompt: RenderedPrompt) => simulatedMarketInsight(prompt.user),
  // M13a + M13b: one fixture per deliverable type; the one-pager v1 deliberately fails gate G11.
  // M13d: with an <adaptation_source> in the prompt, the same statements restructured for the target type and language.
  ...(Object.fromEntries(
    ENABLEMENT_TYPES.map((t) => [t, (prompt: RenderedPrompt) => simulatedAdaptation(t, prompt.user) ?? simulatedEnablementAsset(t)]),
  ) as Record<EnablementType, unknown>),
};

/**
 * Deterministic, offline provider: returns the synthetic fixtures from
 * src/demo/fixtures.ts through the same validation path as live output.
 * Never sends data anywhere, so the classification gate does not apply.
 */
export class SimulatedProvider implements LlmProvider {
  readonly mode = "simulated" as const;
  readonly external = false;
  readonly modelId = SIMULATED_MODEL_ID;
  readonly maxTokens = 0;

  constructor(private readonly fixtures: Partial<Record<AssetType, unknown>> = {}) {}

  async generate<S extends z.ZodType>(spec: OutputSpec<S>, prompt: RenderedPrompt, _opts: GenerateOptions): Promise<LlmResult<z.infer<S>>> {
    const fallback = DEFAULT_FIXTURES[spec.assetType];
    const fixture = structuredClone(this.fixtures[spec.assetType] ?? (typeof fallback === "function" ? fallback(prompt) : fallback));
    const parsed = spec.schema.safeParse(fixture);
    if (!parsed.success) {
      throw new LlmOutputInvalidError(
        `Simulated fixture for ${spec.assetType} does not match its schema.`,
        parsed.error.issues.map((i) => ({ path: i.path.join("."), message: i.message })),
      );
    }
    return {
      data: parsed.data,
      usage: { ...ZERO_USAGE },
      modelId: SIMULATED_MODEL_ID,
      mode: "simulated",
      costEstimateUsd: 0,
      prompt: { id: prompt.id, version: prompt.version },
      attempts: 0,
    };
  }
}
