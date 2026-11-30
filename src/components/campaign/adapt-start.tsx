"use client";

import { useState } from "react";
import { StartRunButton } from "@/components/campaign/generate-button";
import { Label } from "@/components/ui/label";
import { ENABLEMENT_CATALOG, ONGOING_COMMS_TYPES, PRODUCT_ASSET_TYPES, SALES_TOOLKIT_TYPES, type EnablementType } from "@/domain/schemas/enablement";

const GROUPS: { label: string; types: readonly EnablementType[] }[] = [
  { label: "Product & conversion assets", types: PRODUCT_ASSET_TYPES },
  { label: "Sales toolkit & training", types: SALES_TOOLKIT_TYPES },
  { label: "Ongoing product communication", types: ONGOING_COMMS_TYPES },
];

const select =
  "h-9 rounded-md border bg-background px-2 text-sm outline-none focus-visible:ring-2 focus-visible:ring-ring disabled:opacity-50";

/**
 * M13d: repurpose and/or localise an APPROVED deliverable. The new run uses only
 * the claims of the approved source (gate G18); the result is reviewed like any
 * other deliverable.
 */
export function AdaptStart({ campaignId, sourceAssetId, sourceType, sourceLanguage }: { campaignId: string; sourceAssetId: string; sourceType: EnablementType; sourceLanguage: "de" | "en" }) {
  const [type, setType] = useState<EnablementType>(sourceType);
  const [language, setLanguage] = useState<"de" | "en">(sourceLanguage === "de" ? "en" : "de");
  return (
    <div className="flex flex-wrap items-end gap-3">
      <div className="flex flex-col gap-1.5">
        <Label htmlFor="adapt-type">Target deliverable</Label>
        <select id="adapt-type" value={type} onChange={(e) => setType(e.target.value as EnablementType)} className={`${select} w-64`}>
          {GROUPS.map((g) => (
            <optgroup key={g.label} label={g.label}>
              {g.types.map((t) => (
                <option key={t} value={t}>
                  {ENABLEMENT_CATALOG[t].label}
                </option>
              ))}
            </optgroup>
          ))}
        </select>
      </div>
      <div className="flex flex-col gap-1.5">
        <Label htmlFor="adapt-lang">Language</Label>
        <select id="adapt-lang" value={language} onChange={(e) => setLanguage(e.target.value as "de" | "en")} className={`${select} w-32`}>
          <option value="de">Deutsch</option>
          <option value="en">English</option>
        </select>
      </div>
      <StartRunButton input={{ kind: "campaign_asset", campaignId, deliverableType: type, sourceAssetId, language }} variant="outline" label="Adapt deliverable" />
    </div>
  );
}
