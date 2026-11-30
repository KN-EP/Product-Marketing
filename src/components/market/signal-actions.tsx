"use client";

import { useRouter } from "next/navigation";
import { useState, useTransition } from "react";
import { addCompetitorWatchAction, checkCompetitorWatchesAction, decideMarketSignalAction } from "@/app/actions/market";
import { actionErrorText } from "@/components/review/action-message";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";

function useAct() {
  const router = useRouter();
  const [error, setError] = useState<string | null>(null);
  const [pending, start] = useTransition();
  const run = (fn: () => Promise<{ ok: boolean } & Record<string, unknown>>) =>
    start(async () => {
      setError(null);
      const res = await fn();
      if (res.ok) router.refresh();
      else setError(actionErrorText(res as never));
    });
  return { error, pending, run };
}

/** Confirm or dismiss a proposed signal (M14b, editors). */
export function DecideSignalButtons({ signalId }: { signalId: string }) {
  const { error, pending, run } = useAct();
  return (
    <div className="flex flex-wrap items-center gap-2">
      <Button size="sm" disabled={pending} onClick={() => run(() => decideMarketSignalAction({ signalId, decision: "confirm" }))}>
        Confirm
      </Button>
      <Button size="sm" variant="outline" disabled={pending} onClick={() => run(() => decideMarketSignalAction({ signalId, decision: "dismiss" }))}>
        Dismiss
      </Button>
      <span role="status" aria-live="polite" className="text-sm text-destructive">
        {error}
      </span>
    </div>
  );
}

/** Check all watched pages now (M16b, editors). */
export function CheckWatchesButton() {
  const { error, pending, run } = useAct();
  return (
    <div className="flex items-center gap-2">
      <Button variant="outline" disabled={pending} onClick={() => run(() => checkCompetitorWatchesAction())}>
        {pending ? "Checking…" : "Check watched pages now"}
      </Button>
      <span role="status" aria-live="polite" className="text-sm text-destructive">
        {error}
      </span>
    </div>
  );
}

/** Watch a page on a competitor's own website (M16b, editors). */
export function AddWatchForm({ competitors }: { competitors: { id: string; name: string; website: string | null }[] }) {
  const { error, pending, run } = useAct();
  const withSite = competitors.filter((c) => c.website);
  const [competitorId, setCompetitorId] = useState(withSite[0]?.id ?? "");
  const [url, setUrl] = useState("");
  const [label, setLabel] = useState("");
  if (!withSite.length) return <p className="text-sm text-muted-foreground">Set a competitor's website first — only pages on that website can be watched.</p>;
  return (
    <form
      className="flex flex-wrap items-end gap-3"
      onSubmit={(e) => {
        e.preventDefault();
        run(() => addCompetitorWatchAction({ competitorId, url: url.trim(), label: label.trim() }));
      }}
    >
      <div className="flex flex-col gap-1.5">
        <Label htmlFor="cw-comp">Competitor</Label>
        <select id="cw-comp" className="h-9 rounded-md border bg-background px-2 text-sm" value={competitorId} onChange={(e) => setCompetitorId(e.target.value)}>
          {withSite.map((c) => (
            <option key={c.id} value={c.id}>
              {c.name} ({c.website})
            </option>
          ))}
        </select>
      </div>
      <div className="flex flex-col gap-1.5">
        <Label htmlFor="cw-url">Page URL</Label>
        <Input id="cw-url" type="url" className="w-80" value={url} onChange={(e) => setUrl(e.target.value)} placeholder="https://" />
      </div>
      <div className="flex flex-col gap-1.5">
        <Label htmlFor="cw-label">Label</Label>
        <Input id="cw-label" className="w-56" value={label} onChange={(e) => setLabel(e.target.value)} placeholder="Pricing page" />
      </div>
      <Button type="submit" variant="outline" disabled={pending || !url || label.trim().length < 3}>
        Watch page
      </Button>
      <span role="status" aria-live="polite" className="w-full text-sm text-destructive">
        {error}
      </span>
    </form>
  );
}
