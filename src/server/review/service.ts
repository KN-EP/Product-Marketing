import { randomUUID } from "node:crypto";
import { DomainError, hasRole, type Actor } from "../../domain/actor";
import {
  addVersion,
  currentVersion,
  decide,
  latestApprovedVersion,
  submitForReview,
  type Decision,
} from "../../domain/assets/asset-state";
import { transitionClaim } from "../../domain/claims/claim-state";
import type { ClaimState } from "../../domain/knowledge/snapshot";
import { exportApprovedMarkdown } from "../../domain/export/markdown";
import { SIMULATED_BATTLECARD_CORRECTED, SIMULATED_CONTENT_MATRIX_CORRECTED } from "../../demo/fixtures";
import { SIMULATED_ONE_PAGER_CORRECTED } from "../../demo/enablement-fixtures";
import type { Db } from "../db/client";
import { tenantDb, withTenantTx } from "../db/tenant-scope";
import { assertDeliverable } from "../assets/deliverables";
import { HttpError } from "../errors";

/**
 * Review persistence. Every state change goes through the domain functions in
 * src/domain/assets, src/domain/claims and src/domain/export, inside one
 * transaction, and writes an AuditEvent with sanitized metadata (ids, states,
 * counts — no content, no comment text). AssetVersion rows are insert-only.
 */

const MAX_CONTENT_BYTES = 256 * 1024;

function requireEditor(actor: Actor) {
  if (!hasRole(actor, "editor")) throw new DomainError("forbidden", "Insufficient role");
}

const critical = (r: { findings: { severity: string }[] }) => r.findings.filter((f) => f.severity === "critical").length;

export async function submitAssetForReview(actor: Actor, db: Db, assetId: string) {
  requireEditor(actor);
  return withTenantTx(actor, db, async (t) => {
    const rec = await t.assets.getRecord(assetId);
    assertDeliverable(rec.type);
    const next = submitForReview(rec, actor);
    await t.assets.setState(assetId, [rec.state], next.state);
    await t.audit.record({
      actorId: actor.userId,
      action: "asset.pending_review",
      entityType: "Asset",
      entityId: assetId,
      metadata: { from: rec.state, to: next.state, versionId: rec.currentVersionId },
    });
    return { assetId, state: next.state };
  });
}

export async function decideAsset(
  actor: Actor,
  db: Db,
  input: { assetId: string; versionId: string; decision: Decision; comment?: string; expertReviewAcknowledged?: boolean },
) {
  try {
    return await withTenantTx(actor, db, async (t) => {
      const rec = await t.assets.getRecord(input.assetId);
      assertDeliverable(rec.type);
      // Gates re-run inside decide() against the CURRENT database snapshot.
      const { snapshot } = await t.knowledge.snapshot();
      const r = decide(rec, actor, snapshot, {
        versionId: input.versionId,
        decision: input.decision,
        ...(input.comment !== undefined ? { comment: input.comment } : {}),
        ...(input.expertReviewAcknowledged !== undefined ? { expertReviewAcknowledged: input.expertReviewAcknowledged } : {}),
      });
      await t.assets.insertApproval(r.approval);
      await t.assets.setState(input.assetId, ["pending_review"], r.asset.state);
      await t.audit.record({
        actorId: actor.userId,
        action: `asset.decision.${input.decision}`,
        entityType: "Asset",
        entityId: input.assetId,
        metadata: {
          versionId: input.versionId,
          decision: input.decision,
          from: rec.state,
          to: r.asset.state,
          hasComment: Boolean(r.approval.comment),
          expertReviewAcknowledged: Boolean(input.expertReviewAcknowledged),
          ...(r.gateReport ? { gatesPassed: r.gateReport.passed, criticalFindings: critical(r.gateReport) } : {}),
        },
      });
      return { assetId: input.assetId, state: r.asset.state, decision: input.decision };
    });
  } catch (e) {
    // A blocked approval is itself an auditable decision attempt.
    if (e instanceof DomainError && (e.code === "gates_failed" || e.code === "expert_ack_required")) {
      await tenantDb(actor, db).audit.record({
        actorId: actor.userId,
        action: "asset.approval_blocked",
        entityType: "Asset",
        entityId: input.assetId,
        metadata: { versionId: input.versionId, reason: e.code },
      });
    }
    throw e;
  }
}

/** A human edit: always a NEW immutable version (draft); approved versions stay untouched. */
export async function createDraftVersion(
  actor: Actor,
  db: Db,
  input: { assetId: string; content: unknown; origin?: "human_edit" | "prepared_correction_simulated" },
) {
  const size = Buffer.byteLength(JSON.stringify(input.content ?? null), "utf8");
  if (size > MAX_CONTENT_BYTES) throw new HttpError(413, "payload_too_large", `Content exceeds ${MAX_CONTENT_BYTES} bytes.`);
  return withTenantTx(actor, db, async (t) => {
    const rec = await t.assets.getRecord(input.assetId);
    assertDeliverable(rec.type);
    if (input.origin === "prepared_correction_simulated") {
      const tenant = await t.tenant.get();
      if (!preparedCorrectionFor(tenant, rec.type)) {
        throw new HttpError(409, "not_applicable", "A prepared correction exists only for the battlecard, the content matrix and the one-pager of a demo tenant.");
      }
    }
    const base = currentVersion(rec);
    const { snapshot } = await t.knowledge.snapshot();
    // Performance reviews: the KPI numbers are server-computed — a human edit
    // changes the text, never the numbers it is checked against (gate G10).
    // M13d: the provenance of an adaptation is server-written too — an edit keeps it (gate G18).
    const baseAdaptedFrom = base && base.content && typeof base.content === "object" ? (base.content as { adaptedFrom?: unknown }).adaptedFrom : undefined;
    const content =
      rec.type === "performance_review" && base && input.content && typeof input.content === "object"
        ? { ...(input.content as object), asOf: (base.content as { asOf?: unknown }).asOf, kpiSnapshot: (base.content as { kpiSnapshot?: unknown }).kpiSnapshot }
        : baseAdaptedFrom !== undefined && input.content && typeof input.content === "object"
          ? { ...(input.content as object), adaptedFrom: baseAdaptedFrom }
          : input.content;
    // Provenance: a human edit is its own generation mode, linked to its base version.
    const next = addVersion(rec, content, actor, snapshot, {
      id: randomUUID(),
      generationMode: "human_edit",
      basedOnVersionId: base?.id ?? null,
    });
    const v = currentVersion(next)!;
    await t.assets.insertVersion(v, null);
    await t.assets.setState(input.assetId, [rec.state], next.state, v.id);
    await t.audit.record({
      actorId: actor.userId,
      action: "asset.version_created",
      entityType: "Asset",
      entityId: input.assetId,
      metadata: {
        // "prepared_correction_simulated": the editor was pre-filled from the synthetic fixture.
        source: input.origin ?? "human_edit",
        versionId: v.id,
        versionNumber: v.versionNumber,
        basedOnVersionId: base?.id ?? null,
        from: rec.state,
        to: next.state,
        gatesPassed: v.gatesPassed,
        criticalFindings: critical(v.gateReport),
      },
    });
    return { assetId: input.assetId, versionId: v.id, versionNumber: v.versionNumber, gatesPassed: v.gatesPassed, state: next.state };
  });
}

/** Markdown of the latest APPROVED version (domain refuses drafts). */
export async function exportAssetMarkdown(actor: Actor, db: Db, assetId: string) {
  const tdb = tenantDb(actor, db);
  const rec = await tdb.assets.getRecord(assetId);
  assertDeliverable(rec.type);
  const { snapshot } = await tdb.knowledge.snapshot();
  const names = await tdb.memberNames([...new Set(rec.approvals.map((a) => a.reviewerId))]);
  let markdown: string;
  try {
    markdown = exportApprovedMarkdown(rec, actor, snapshot, (id) => names.get(id) ?? "Former member");
  } catch (e) {
    if (e instanceof DomainError && e.code === "approval_outdated") {
      await tdb.audit.record({ actorId: actor.userId, action: "asset.export_blocked", entityType: "Asset", entityId: assetId, metadata: { reason: e.code } });
    }
    throw e;
  }
  const approved = latestApprovedVersion(rec)!;
  await tdb.audit.record({
    actorId: actor.userId,
    action: "asset.exported",
    entityType: "Asset",
    entityId: assetId,
    metadata: { versionId: approved.version.id, versionNumber: approved.version.versionNumber, format: "markdown" },
  });
  return { assetId, versionId: approved.version.id, markdown };
}

export async function transitionClaimState(actor: Actor, db: Db, input: { claimId: string; to: ClaimState; reason?: string }) {
  return withTenantTx(actor, db, async (t) => {
    const claim = await t.claims.getRecord(input.claimId);
    const { snapshot } = await t.knowledge.snapshot();
    const r = transitionClaim(claim, input.to, actor, snapshot, input.reason ? { reason: input.reason } : {});
    await t.claims.setState(input.claimId, claim.state, input.to, {
      ...(r.reviewerId ? { reviewerId: r.reviewerId } : {}),
      ...(r.approvedAt ? { approvedAt: r.approvedAt } : {}),
      ...(r.lastVerifiedAt ? { lastVerifiedAt: r.lastVerifiedAt } : {}),
    });
    // Domain audit payload, minus free text.
    const { reason: _reason, ...metadata } = r.audit.metadata;
    await t.audit.record({
      actorId: r.audit.actorId,
      action: r.audit.action,
      entityType: r.audit.entityType,
      entityId: r.audit.entityId,
      metadata: { ...metadata, reasonProvided: Boolean(input.reason) },
    });
    return { claimId: input.claimId, state: input.to };
  });
}

const PREPARED_CORRECTIONS: Record<string, unknown> = {
  competitive_battlecard: SIMULATED_BATTLECARD_CORRECTED,
  content_matrix: SIMULATED_CONTENT_MATRIX_CORRECTED,
  // M13: the one-pager v1 quotes "40 %" as a fact (gate G11); v2 marks it as an assumption.
  one_pager: SIMULATED_ONE_PAGER_CORRECTED,
};

/**
 * Demo tenant only: the prepared, SYNTHETIC correction for the battlecard, the
 * content matrix and the one-pager (the deliverables whose simulated v1 fails the gates).
 * It is only used to PRE-FILL the editor; nothing is stored until the editor
 * saves, which creates a human_edit version like any other edit.
 */
export function preparedCorrectionFor(tenant: { isDemo: boolean }, assetType: string): unknown | null {
  const fixture = tenant.isDemo ? PREPARED_CORRECTIONS[assetType] : undefined;
  return fixture === undefined ? null : structuredClone(fixture);
}
