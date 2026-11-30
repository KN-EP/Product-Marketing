import { z } from "zod";
import { Statement } from "./common";

/**
 * M14b market & competitive insight brief. The model writes insights and
 * recommendations; every one of them names the confirmed signals it rests on
 * (`signalIds`). The server adds `asOf`, the snapshot of those signals and the
 * computed impact, so gate G20 can check every reference — and gate G4 checks
 * the cited excerpts against the signal sources.
 */

const Label = (max: number) => z.string().min(1).max(max);
const SignalIds = z.array(Label(64)).min(1).max(10);

export const RecommendationArea = z.enum(["positioning", "battlecard", "objection_handling", "talking_points", "product_feedback", "campaign", "pricing_packaging"]);
export type RecommendationArea = z.infer<typeof RecommendationArea>;
export const RECOMMENDATION_AREA_LABEL: Record<RecommendationArea, string> = {
  positioning: "Positioning",
  battlecard: "Battlecard update",
  objection_handling: "Objection handling",
  talking_points: "Sales talking points",
  product_feedback: "Feedback to product",
  campaign: "Campaign opportunity",
  pricing_packaging: "Pricing & packaging",
};

export const SignalSnapshot = z.object({
  id: Label(64),
  kind: Label(40),
  title: Label(160),
  competitor: Label(120).nullable(),
  observedOn: z.string().regex(/^\d{4}-\d{2}-\d{2}$/),
  sourceId: Label(64),
});

export const MarketImpactSnapshot = z.object({
  affectedAssets: z.array(z.object({ assetId: Label(64), title: Label(400), reasons: z.array(Label(40)) })).max(200),
  evidenceToRecheck: z.array(Label(64)).max(200),
});

const draft = {
  title: Label(160),
  summary: Statement,
  insights: z.array(z.object({ heading: Label(160), statement: Statement, signalIds: SignalIds })).min(1).max(10),
  recommendations: z
    .array(
      z.object({
        area: RecommendationArea,
        statement: Statement,
        signalIds: SignalIds,
        /** Assets this recommendation would change (from the computed impact). */
        affectedAssetIds: z.array(Label(64)).max(20).default([]),
      }),
    )
    .min(1)
    .max(10),
  openQuestions: z.array(z.string().min(1)).max(15),
  approvalChecklist: z.array(z.string().min(1)).min(1).max(20),
};

/** What the model submits. */
export const MarketInsightBriefDraftV1 = z.object({ schemaVersion: z.literal("market_insight_brief.v1"), ...draft });

/** What is stored: the draft plus the server-written signal snapshot and impact. */
export const MarketInsightBriefV1 = z.object({
  schemaVersion: z.literal("market_insight_brief.v1"),
  asOf: z.string().regex(/^\d{4}-\d{2}-\d{2}$/),
  signals: z.array(SignalSnapshot).min(1).max(50),
  impact: MarketImpactSnapshot,
  ...draft,
});
export type MarketInsightBrief = z.infer<typeof MarketInsightBriefV1>;
