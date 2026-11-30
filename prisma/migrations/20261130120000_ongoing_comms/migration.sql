-- M13c: ongoing product communication (newsletter, roadmap update,
-- onboarding guide & walkthrough, messaging update for all teams).
-- New asset types only; they use the existing Asset / AssetVersion tables
-- (schemaVersion "enablement_asset.v1") and the campaign_asset run kind.
-- M13d (adaptation) needs no schema change: the provenance lives in the
-- version content (adaptedFrom) and the run's inputRefs.

-- AlterEnum
ALTER TYPE "AssetType" ADD VALUE 'product_newsletter';
ALTER TYPE "AssetType" ADD VALUE 'roadmap_update';
ALTER TYPE "AssetType" ADD VALUE 'onboarding_guide';
ALTER TYPE "AssetType" ADD VALUE 'messaging_update';
