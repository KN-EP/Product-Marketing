"use client";

import { useRouter } from "next/navigation";
import { useState, useTransition } from "react";
import { recordMarketSignalAction } from "@/app/actions/market";
import { actionErrorText } from "@/components/review/action-message";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Textarea } from "@/components/ui/textarea";
import { SIGNAL_KIND_LABEL, needsCompetitor, type MarketSignalKind } from "@/domain/market/signals";

const selectClass =
  "h-9 w-full rounded-md border bg-background px-2 text-sm outline-none focus-visible:ring-2 focus-visible:ring-ring disabled:opacity-50";

/** Record a market signal (M14b, editors). The excerpt is stored verbatim as the signal's source. */
export function RecordSignalForm({ competitors }: { competitors: { id: string; name: string }[] }) {
  const router = useRouter();
  const [kind, setKind] = useState<MarketSignalKind>("competitor_release");
  const [competitorId, setCompetitorId] = useState(competitors[0]?.id ?? "");
  const [title, setTitle] = useState("");
  const [summary, setSummary] = useState("");
  const [excerpt, setExcerpt] = useState("");
  const [sourceUrl, setSourceUrl] = useState("");
  const [observedOn, setObservedOn] = useState(new Date().toISOString().slice(0, 10));
  const [error, setError] = useState<string | null>(null);
  const [pending, start] = useTransition();
  const competitorNeeded = needsCompetitor(kind);
  const valid = title.trim().length >= 5 && summary.trim().length >= 10 && excerpt.trim().length >= 20 && observedOn && (!competitorNeeded || competitorId);

  return (
    <form
      className="grid gap-4 md:grid-cols-2"
      onSubmit={(e) => {
        e.preventDefault();
        if (!valid || pending) return;
        setError(null);
        start(async () => {
          const res = await recordMarketSignalAction({
            kind,
            competitorId: competitorNeeded || competitorId ? competitorId : "",
            title: title.trim(),
            summary: summary.trim(),
            excerpt: excerpt.trim(),
            sourceUrl: sourceUrl.trim(),
            observedOn,
          });
          if (res.ok) {
            setTitle("");
            setSummary("");
            setExcerpt("");
            setSourceUrl("");
            router.refresh();
          } else setError(actionErrorText(res));
        });
      }}
    >
      <div className="grid grid-cols-2 gap-3">
        <div className="flex flex-col gap-1.5">
          <Label htmlFor="ms-kind">Kind</Label>
          <select id="ms-kind" className={selectClass} value={kind} onChange={(e) => setKind(e.target.value as MarketSignalKind)}>
            {Object.entries(SIGNAL_KIND_LABEL).map(([v, l]) => (
              <option key={v} value={v}>
                {l}
              </option>
            ))}
          </select>
        </div>
        <div className="flex flex-col gap-1.5">
          <Label htmlFor="ms-competitor">Competitor{competitorNeeded ? "" : " (optional)"}</Label>
          <select id="ms-competitor" className={selectClass} value={competitorId} onChange={(e) => setCompetitorId(e.target.value)}>
            {competitorNeeded ? null : <option value="">—</option>}
            {competitors.map((c) => (
              <option key={c.id} value={c.id}>
                {c.name}
              </option>
            ))}
          </select>
        </div>
      </div>
      <div className="grid grid-cols-2 gap-3">
        <div className="flex flex-col gap-1.5">
          <Label htmlFor="ms-date">Observed on</Label>
          <Input id="ms-date" type="date" value={observedOn} onChange={(e) => setObservedOn(e.target.value)} />
        </div>
        <div className="flex flex-col gap-1.5">
          <Label htmlFor="ms-url">Source URL (optional, https)</Label>
          <Input id="ms-url" type="url" value={sourceUrl} onChange={(e) => setSourceUrl(e.target.value)} placeholder="https://" />
        </div>
      </div>
      <div className="flex flex-col gap-1.5 md:col-span-2">
        <Label htmlFor="ms-title">Title</Label>
        <Input id="ms-title" value={title} onChange={(e) => setTitle(e.target.value)} maxLength={160} />
      </div>
      <div className="flex flex-col gap-1.5 md:col-span-2">
        <Label htmlFor="ms-summary">What was observed (your summary)</Label>
        <Input id="ms-summary" value={summary} onChange={(e) => setSummary(e.target.value)} maxLength={1000} />
      </div>
      <div className="flex flex-col gap-1.5 md:col-span-2">
        <Label htmlFor="ms-excerpt">Verbatim excerpt (stored as the source; no names or contact data)</Label>
        <Textarea id="ms-excerpt" rows={4} value={excerpt} onChange={(e) => setExcerpt(e.target.value)} />
      </div>
      <div className="flex flex-wrap items-center gap-3 md:col-span-2">
        <Button type="submit" disabled={!valid || pending}>
          {pending ? "Recording…" : "Record signal and analyse impact"}
        </Button>
        <span role="status" aria-live="polite" className="text-sm text-destructive">
          {error}
        </span>
      </div>
    </form>
  );
}
