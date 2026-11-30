/**
 * M13c + M13d unit tests (no DB): ongoing product communication (newsletter,
 * roadmap update, onboarding guide, messaging update) with gate G19 for planned
 * items, and adaptation (repurpose / localise) with the server-written
 * provenance and gate G18.
 */
import { describe, expect, it } from "vitest";
import { DEMO_CLAIMS, DEMO_COMPETITOR_EVIDENCE, DEMO_SOURCES, DEMO_TENANT_ID } from "@/demo/fixtures";
import { simulatedAdaptation, simulatedEnablementAsset } from "@/demo/enablement-fixtures";
import { buildSnapshot } from "@/domain/knowledge/snapshot";
import { runQualityGates } from "@/domain/quality-gates/gates";
import { ENABLEMENT_CATALOG, EnablementAssetV1, ONGOING_COMMS_TYPES, enablementReferences, type EnablementAsset } from "@/domain/schemas/enablement";
import { StartWorkflowInput } from "@/server/workflow/input";
import { AGENT_ENABLEMENT_PROMPT, renderPrompt } from "@/server/prompts";
import type { AgentInput } from "@/server/agents";
import { SimulatedProvider } from "@/server/llm/simulated";
import { CostBudget } from "@/server/workflow/limits";
import { runEnablementPipeline } from "@/server/workflow/pipeline";

const kb = () => buildSnapshot({ tenantId: DEMO_TENANT_ID, sources: DEMO_SOURCES, claims: DEMO_CLAIMS, competitorEvidence: DEMO_COMPETITOR_EVIDENCE });
const critical = (r: ReturnType<typeof runQualityGates>) => r.findings.filter((f) => f.severity === "critical");
const fixture = (t: Parameters<typeof simulatedEnablementAsset>[0]) => EnablementAssetV1.parse(structuredClone(simulatedEnablementAsset(t)));
const stmt = (text: string, kind: "fact" | "hypothesis" | "suggestion", claimIds: string[] = []) => ({
  text,
  kind,
  claimIds,
  evidence: [],
  competitorEvidenceIds: [],
  kpiRefs: [],
  regulatory: false,
  comparative: false,
});

describe("M13c ongoing product communication", () => {
  it("four types in their own group, each passes the gates with its simulated fixture", () => {
    expect(ONGOING_COMMS_TYPES).toEqual(["product_newsletter", "roadmap_update", "onboarding_guide", "messaging_update"]);
    for (const t of ONGOING_COMMS_TYPES) {
      expect(ENABLEMENT_CATALOG[t].group).toBe("ongoing_comms");
      const r = runQualityGates(t, fixture(t), kb());
      expect(critical(r), t).toEqual([]);
    }
  });

  it("G19: a planned item labelled as fact or without a planned marker is blocked", () => {
    const rm = fixture("roadmap_update");
    rm.sections[1]!.blocks[0]!.statement = stmt("Planned: owner reminders.", "fact");
    expect(critical(runQualityGates("roadmap_update", rm, kb())).map((f) => f.gate)).toContain("G19_planned_marked");

    const rm2 = fixture("roadmap_update");
    rm2.sections[1]!.blocks[0]!.statement = stmt("Owner reminders for every AI system.", "hypothesis");
    expect(critical(runQualityGates("roadmap_update", rm2, kb())).map((f) => f.gate)).toContain("G19_planned_marked");

    const de = fixture("roadmap_update");
    de.sections[1]!.blocks[0]!.statement = stmt("Geplant: Erinnerungen für KI-Systeme ohne Owner.", "hypothesis");
    expect(critical(runQualityGates("roadmap_update", de, kb()))).toEqual([]);
  });

  it("G19 warns when a newsletter announces a future release without marking it as planned", () => {
    const nl = fixture("product_newsletter");
    nl.sections[1]!.blocks.push({ label: "Next", statement: stmt("The import will be available in March.", "suggestion"), assumptionIds: [], planned: false });
    const r = runQualityGates("product_newsletter", nl, kb());
    expect(r.findings).toContainEqual(expect.objectContaining({ gate: "G19_planned_marked", severity: "warning" }));
  });

  it("the prompt states the planned rule and the target language rule", () => {
    expect(AGENT_ENABLEMENT_PROMPT.system).toMatch(/planned: true/);
    expect(AGENT_ENABLEMENT_PROMPT.system).toMatch(/target_language/);
    for (const t of ONGOING_COMMS_TYPES) expect(AGENT_ENABLEMENT_PROMPT.system).toContain(`- ${t} (`);
  });
});

describe("M13d adaptation (repurpose / localise)", () => {
  const source = fixture("solution_brief");
  const refs = enablementReferences(source);
  const adaptedFrom = (target: "de" | "en") => ({
    sourceAssetId: "ast_src",
    sourceVersionId: "ver_src",
    sourceType: "solution_brief" as const,
    sourceLanguage: source.language,
    targetLanguage: target,
    ...refs,
  });

  it("enablementReferences collects the distinct, sorted claim and competitor evidence ids", () => {
    expect(refs.claimIds).toEqual(["clm_audit_trail", "clm_register", "clm_risk_owner"]);
    expect(refs.competitorEvidenceIds).toEqual([]);
  });

  it("the start input accepts an optional source asset and language, strictly", () => {
    expect(StartWorkflowInput.safeParse({ kind: "campaign_asset", campaignId: "c", deliverableType: "product_newsletter", sourceAssetId: "a", language: "de" }).success).toBe(true);
    expect(StartWorkflowInput.safeParse({ kind: "campaign_asset", campaignId: "c", deliverableType: "one_pager", language: "fr" }).success).toBe(false);
  });

  it("the prompt carries the approved source and the glossary only for an adaptation", () => {
    const input = { snapshot: kb(), brief: { productName: "P", market: "M", notes: "target_language: de" } };
    expect(renderPrompt(AGENT_ENABLEMENT_PROMPT, input).user).not.toContain("<adaptation_source");
    const u = renderPrompt(AGENT_ENABLEMENT_PROMPT, { ...input, adaptationSource: { type: "solution_brief", language: "en", content: source, glossary: ["Nordlicht Vault"] } }).user;
    expect(u).toContain('<adaptation_source type="solution_brief" language="en">');
    expect(u).toContain("<glossary>Nordlicht Vault</glossary>");
  });

  it("the simulated adaptation keeps the statements' claims, switches type and language — and passes G18", () => {
    const user = `target_language: de\n<adaptation_source type="solution_brief" language="en">\n${JSON.stringify(source)}\n</adaptation_source>`;
    const adapted = EnablementAssetV1.parse({ ...(simulatedAdaptation("one_pager", user) as object), adaptedFrom: adaptedFrom("de") });
    expect(adapted.deliverableType).toBe("one_pager");
    expect(adapted.language).toBe("de");
    expect(enablementReferences(adapted)).toEqual(refs);
    expect(critical(runQualityGates("one_pager", adapted, kb()))).toEqual([]);
    expect(simulatedAdaptation("one_pager", "no source here")).toBeNull();
  });

  it("G18: a new claim, a new comparison or the wrong language blocks an adaptation", () => {
    const withNewClaim: EnablementAsset = { ...structuredClone(source), adaptedFrom: adaptedFrom("en") };
    withNewClaim.sections[0]!.blocks.push({ label: "x", statement: stmt("The module generates documentation packs.", "fact", ["clm_doc_pack"]), assumptionIds: [], planned: false });
    expect(critical(runQualityGates("solution_brief", withNewClaim, kb())).map((f) => f.gate)).toContain("G18_adaptation_scope");

    const withComparison: EnablementAsset = { ...structuredClone(source), adaptedFrom: adaptedFrom("en") };
    withComparison.sections[1]!.blocks[0]!.statement = { ...withComparison.sections[1]!.blocks[0]!.statement, comparative: true, competitorEvidenceIds: ["cev_a_no_register"] };
    expect(critical(runQualityGates("solution_brief", withComparison, kb())).map((f) => f.gate)).toContain("G18_adaptation_scope");

    const wrongLang: EnablementAsset = { ...structuredClone(source), adaptedFrom: adaptedFrom("de") };
    expect(critical(runQualityGates("solution_brief", wrongLang, kb())).map((f) => f.gate)).toContain("G18_adaptation_scope");
  });

  it("the pipeline writes adaptedFrom from the server, overwriting anything the model sent", async () => {
    const provider = new SimulatedProvider({ one_pager: { ...(fixture("one_pager") as object), adaptedFrom: { ...adaptedFrom("en"), claimIds: ["everything"] } } });
    const base: AgentInput = {
      snapshot: kb(),
      brief: { productName: "P", market: "M", notes: "requested_deliverable_type: one_pager" },
      policy: { tenantId: DEMO_TENANT_ID, externalModelsApproved: true, maxExternalModelClass: "internal" },
      sourceClassifications: ["internal"],
    };
    const progress = await runEnablementPipeline("one_pager", adaptedFrom("en"))(base, provider, new CostBudget(1, provider));
    expect((progress.results[0]!.output as EnablementAsset).adaptedFrom).toEqual(adaptedFrom("en"));
  });
});
