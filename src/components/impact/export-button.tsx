"use client";

import { useState, useTransition } from "react";
import { exportImpactCsvAction } from "@/app/actions/impact";
import { actionErrorText } from "@/components/review/action-message";
import { Button } from "@/components/ui/button";

export function ExportImpactCsvButton({ since }: { since?: string }) {
  const [pending, start] = useTransition();
  const [error, setError] = useState<string | null>(null);
  return (
    <div className="flex items-center gap-2">
      <Button
        variant="outline"
        disabled={pending}
        onClick={() =>
          start(async () => {
            setError(null);
            const res = await exportImpactCsvAction(since ? { since } : {});
            if (!res.ok) return setError(actionErrorText(res));
            const url = URL.createObjectURL(new Blob([res.data.csv], { type: "text/csv;charset=utf-8" }));
            const a = document.createElement("a");
            a.href = url;
            a.download = `pmm-impact${since ? `-since-${since}` : ""}.csv`;
            document.body.appendChild(a);
            a.click();
            a.remove();
            URL.revokeObjectURL(url);
          })
        }
      >
        {pending ? "Preparing…" : "Download CSV"}
      </Button>
      <span role="status" aria-live="polite" className="text-sm text-destructive">
        {error}
      </span>
    </div>
  );
}
