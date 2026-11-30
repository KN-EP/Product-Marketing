import Link from "next/link";
import { EmptyState, PageHeader, Section } from "@/components/app/page-header";
import { StateBadge } from "@/components/app/badges";
import { StartRunButton } from "@/components/campaign/generate-button";
import { RecordSignalForm } from "@/components/market/signal-form";
import { AddWatchForm, CheckWatchesButton, DecideSignalButtons } from "@/components/market/signal-actions";
import { Alert, AlertDescription, AlertTitle } from "@/components/ui/alert";
import { Badge } from "@/components/ui/badge";
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table";
import { hasRole } from "@/domain/actor";
import { SIGNAL_IMPACT_REASON_LABEL, SIGNAL_KIND_LABEL, type MarketSignalKind, type SignalImpact } from "@/domain/market/signals";
import { fmtDate, fmtDay } from "@/lib/format";
import { requirePageActor } from "@/server/auth/actor";
import { getDb } from "@/server/db";
import { tenantDb } from "@/server/db/tenant-scope";

export const dynamic = "force-dynamic";

/**
 * M14b market & competitive loop + M16b watcher: signal → check → classify →
 * recommend → approve → roll out. Signals are recorded by people or proposed by
 * the watcher (a person confirms); confirmed signals show their computed impact;
 * the insight brief turns them into recommendations for human approval.
 */
export default async function MarketPage() {
  const actor = await requirePageActor();
  const tdb = tenantDb(actor, getDb());
  const [signals, competitors, watches, briefs] = await Promise.all([
    tdb.market.listSignals(),
    tdb.market.listCompetitors(),
    tdb.market.listWatches(),
    tdb.market.insightBriefs(),
  ]);
  const canEdit = hasRole(actor, "editor");
  const proposed = signals.filter((s) => s.status === "proposed");
  const confirmed = signals.filter((s) => s.status === "confirmed");

  return (
    <>
      <PageHeader
        title="Market & competition"
        description="A continuous loop instead of a quarterly report: record or confirm signals, see which battlecards and assets they touch, and turn them into recommendations your team approves."
        actions={
          canEdit ? <StartRunButton input={{ kind: "market_insight" }} disabled={confirmed.length === 0} label="Generate insight brief (last 90 days)" /> : null
        }
      />
      {proposed.length ? (
        <Alert variant="destructive">
          <AlertTitle>{proposed.length} proposed signal(s) waiting for a person</AlertTitle>
          <AlertDescription>The watcher found changes on watched competitor pages. Nothing is used until someone confirms it.</AlertDescription>
        </Alert>
      ) : null}

      {proposed.length ? (
        <Section id="proposed" title="Proposed by the watcher">
          <Table>
            <TableHeader>
              <TableRow>
                <TableHead>Signal</TableHead>
                <TableHead>Observed</TableHead>
                <TableHead>Decision</TableHead>
              </TableRow>
            </TableHeader>
            <TableBody>
              {proposed.map((s) => (
                <TableRow key={s.id}>
                  <TableCell className="max-w-xl">
                    <div className="font-medium">{s.title}</div>
                    <div className="whitespace-pre-line text-sm text-muted-foreground">{s.summary}</div>
                  </TableCell>
                  <TableCell>{fmtDay(s.observedOn)}</TableCell>
                  <TableCell>{canEdit ? <DecideSignalButtons signalId={s.id} /> : "Editor required"}</TableCell>
                </TableRow>
              ))}
            </TableBody>
          </Table>
        </Section>
      ) : null}

      <Section id="signals" title="Confirmed signals" description="Each signal's excerpt is stored as a source, so every insight can cite it verbatim.">
        {confirmed.length ? (
          <Table>
            <TableHeader>
              <TableRow>
                <TableHead>Signal</TableHead>
                <TableHead>Kind</TableHead>
                <TableHead>Observed</TableHead>
                <TableHead>Impact</TableHead>
              </TableRow>
            </TableHeader>
            <TableBody>
              {confirmed.map((s) => {
                const impact = s.impact as SignalImpact | null;
                return (
                  <TableRow key={s.id}>
                    <TableCell className="max-w-xl">
                      <div className="font-medium">{s.title}</div>
                      <div className="text-sm text-muted-foreground">{s.summary}</div>
                      {s.source.url ? (
                        <a href={s.source.url} className="text-xs underline underline-offset-2" rel="noreferrer noopener" target="_blank">
                          Source
                        </a>
                      ) : null}
                    </TableCell>
                    <TableCell>
                      <Badge variant="outline">{SIGNAL_KIND_LABEL[s.kind as MarketSignalKind]}</Badge>
                      {s.competitor ? <div className="mt-1 text-xs text-muted-foreground">{s.competitor.name}</div> : null}
                    </TableCell>
                    <TableCell>{fmtDay(s.observedOn)}</TableCell>
                    <TableCell className="text-sm">
                      {impact?.affectedAssets.length ? (
                        <ul className="list-disc pl-4">
                          {impact.affectedAssets.slice(0, 5).map((a) => (
                            <li key={a.assetId}>
                              <Link href={`/assets/${a.assetId}`} className="underline underline-offset-2">
                                {a.title}
                              </Link>{" "}
                              — {a.reasons.map((r) => SIGNAL_IMPACT_REASON_LABEL[r]).join(", ")}
                            </li>
                          ))}
                        </ul>
                      ) : (
                        <span className="text-muted-foreground">No asset affected</span>
                      )}
                      {impact?.evidenceToRecheck.length ? <div className="mt-1 text-xs">{impact.evidenceToRecheck.length} competitor evidence item(s) to re-check</div> : null}
                    </TableCell>
                  </TableRow>
                );
              })}
            </TableBody>
          </Table>
        ) : (
          <EmptyState>No confirmed signals yet. Record what you observed — a competitor release, sales feedback, a trend — or watch competitor pages.</EmptyState>
        )}
      </Section>

      {canEdit ? (
        <Section id="record" title="Record a signal">
          <RecordSignalForm competitors={competitors.map((c) => ({ id: c.id, name: c.name }))} />
        </Section>
      ) : null}

      <Section id="watches" title="Watched competitor pages" description="Only https pages on the competitor's own website. The scheduled check (npm run watch:check) proposes a signal when a page changes.">
        {watches.length ? (
          <Table>
            <TableHeader>
              <TableRow>
                <TableHead>Page</TableHead>
                <TableHead>Competitor</TableHead>
                <TableHead>Last check</TableHead>
                <TableHead>Last change</TableHead>
              </TableRow>
            </TableHeader>
            <TableBody>
              {watches.map((w) => (
                <TableRow key={w.id}>
                  <TableCell>
                    <div className="font-medium">{w.label}</div>
                    <div className="text-xs text-muted-foreground">{w.url}</div>
                    {w.lastError ? <div className="text-xs text-destructive">{w.lastError}</div> : null}
                  </TableCell>
                  <TableCell>{w.competitor.name}</TableCell>
                  <TableCell>{fmtDate(w.lastCheckedAt)}</TableCell>
                  <TableCell>{fmtDate(w.lastChangedAt)}</TableCell>
                </TableRow>
              ))}
            </TableBody>
          </Table>
        ) : (
          <p className="text-sm text-muted-foreground">No pages watched yet.</p>
        )}
        {canEdit ? (
          <div className="flex flex-col gap-3">
            <AddWatchForm competitors={competitors} />
            {watches.length ? <CheckWatchesButton /> : null}
          </div>
        ) : null}
      </Section>

      <Section id="briefs" title="Insight briefs">
        {briefs.length ? (
          <ul className="flex flex-col gap-2 text-sm">
            {briefs.map((b) => (
              <li key={b.id} className="flex items-center gap-2">
                <Link href={`/assets/${b.id}`} className="underline underline-offset-2">
                  {b.title}
                </Link>
                <StateBadge state={b.state} />
                <span className="text-muted-foreground">{fmtDate(b.createdAt)}</span>
              </li>
            ))}
          </ul>
        ) : (
          <p className="text-sm text-muted-foreground">No insight brief yet.</p>
        )}
      </Section>
    </>
  );
}
