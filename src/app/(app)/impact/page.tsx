import { PageHeader, Section } from "@/components/app/page-header";
import { ExportImpactCsvButton } from "@/components/impact/export-button";
import { Alert, AlertDescription, AlertTitle } from "@/components/ui/alert";
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table";
import { impactRows } from "@/domain/impact/pmm-impact";
import { requirePageActor } from "@/server/auth/actor";
import { getDb } from "@/server/db";
import { pmmImpact } from "@/server/impact/service";

export const dynamic = "force-dynamic";

/**
 * M13f: what product marketing contributed, computed from the Street's own
 * records — approvals, versions, gate results, consented win/loss interviews,
 * human launch decisions and imported KPI measurements. No model involved.
 */
export default async function ImpactPage({ searchParams }: { searchParams: Promise<Record<string, string | string[] | undefined>> }) {
  const actor = await requirePageActor();
  const sp = await searchParams;
  const since = typeof sp.since === "string" && /^\d{4}-\d{2}-\d{2}$/.test(sp.since) ? sp.since : undefined;
  const r = await pmmImpact(actor, getDb(), since ? { since } : {});
  const rows = impactRows(r);

  return (
    <>
      <PageHeader
        title="PMM impact"
        description="Throughput, speed and quality of product marketing work plus the market signals it supports — computed from the approval log, the gates, the win/loss station, launch decisions and imported KPIs."
        actions={<ExportImpactCsvButton since={since} />}
      />
      <Alert>
        <AlertTitle>Computed, not estimated</AlertTitle>
        <AlertDescription>
          Every number is calculated from records in the Street as of {r.asOf}
          {r.since ? ` (deliverables created since ${r.since})` : ""}. It shows what was recorded, not what caused a market result: there is no attribution model.
        </AlertDescription>
      </Alert>
      <form className="flex items-end gap-2 text-sm" method="get">
        <label className="flex flex-col gap-1">
          <span>Deliverables created since</span>
          <input type="date" name="since" defaultValue={since} className="h-9 rounded-md border bg-background px-2" />
        </label>
        <button type="submit" className="h-9 rounded-md border px-3">
          Apply
        </button>
      </form>
      <Section id="metrics" title="Metrics">
        <Table>
          <TableHeader>
            <TableRow>
              <TableHead>Metric</TableHead>
              <TableHead className="text-right">Value</TableHead>
              <TableHead>How it is computed</TableHead>
            </TableRow>
          </TableHeader>
          <TableBody>
            {rows.map((x) => (
              <TableRow key={x.metric}>
                <TableCell className="font-medium">{x.metric}</TableCell>
                <TableCell className="text-right tabular-nums">{x.value}</TableCell>
                <TableCell className="text-muted-foreground">{x.definition}</TableCell>
              </TableRow>
            ))}
          </TableBody>
        </Table>
      </Section>
      <Section id="groups" title="Approved deliverables by area">
        {r.deliverables.approvedByGroup.length ? (
          <Table>
            <TableHeader>
              <TableRow>
                <TableHead>Area</TableHead>
                <TableHead className="text-right">Approved</TableHead>
              </TableRow>
            </TableHeader>
            <TableBody>
              {r.deliverables.approvedByGroup.map((g) => (
                <TableRow key={g.group}>
                  <TableCell>{g.label}</TableCell>
                  <TableCell className="text-right tabular-nums">{g.approved}</TableCell>
                </TableRow>
              ))}
            </TableBody>
          </Table>
        ) : (
          <p className="text-sm text-muted-foreground">No approved deliverables in this period yet.</p>
        )}
      </Section>
    </>
  );
}
