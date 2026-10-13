/**
 * A subrecipient's single audits as a public registry reports them (docs/deployment-profiles.md,
 * Ports and adapters; ADR 0011). The port reads and never decides.
 */
export interface AuditFiling {
  reportId: string;
  /** ISO day. */
  fiscalYearEnd: string;
  /** ISO day of the registry's original acceptance, which a resubmission never moves. */
  acceptedOn: string;
  entityType: "state" | "local" | "tribal" | "higher-ed" | "non-profit" | "unknown";
  federalExpenditures: number | null;
  /** Assistance listings in `NN.NNN` form, sorted and unique. */
  listingsWithFindings: string[];
}

export interface AuditFilingsPort {
  /**
   * Filings with a fiscal year end on or after `since`, newest first, one per fiscal year end; an
   * empty list for a UEI the registry does not know. Refuses `invalid_input` for a malformed UEI or
   * day before any call, and `timeout` or `provider_error` as `boundedFetch` does. A message never
   * names the UEI.
   */
  lookup(input: { uei: string; since: string; signal?: AbortSignal }): Promise<AuditFiling[]>;
}

const entityTypes = ["state", "local", "tribal", "higher-ed", "non-profit", "unknown"];

/** Twelve letters and digits, as SAM.gov assigns a unique entity identifier. */
export const isUei = (uei: unknown) => typeof uei === "string" && /^[A-Z0-9]{12}$/.test(uei);

/** A calendar day written `YYYY-MM-DD`. */
export function isIsoDay(day: unknown): day is string {
  const at = new Date(`${day}T00:00:00Z`);
  return typeof day === "string" && !Number.isNaN(at.getTime()) && at.toISOString().startsWith(day);
}

const listing = /^\d{2}\.\d{3}$/;

/** Whether `filings` keep the port's shape: each filing well formed, one per fiscal year end. */
export function auditFilingsKept(filings: unknown): filings is AuditFiling[] {
  if (!Array.isArray(filings)) return false;
  const years = filings.map((f: Partial<AuditFiling>) => f?.fiscalYearEnd);
  return (
    new Set(years).size === years.length &&
    filings.every((f: Partial<AuditFiling>) => {
      const listings = f?.listingsWithFindings;
      const expended = f?.federalExpenditures;
      return (
        typeof f?.reportId === "string" &&
        f.reportId !== "" &&
        isIsoDay(f.fiscalYearEnd) &&
        isIsoDay(f.acceptedOn) &&
        entityTypes.includes(f.entityType as string) &&
        (expended === null || (typeof expended === "number" && expended >= 0)) &&
        Array.isArray(listings) &&
        listings.every((l, i) => listing.test(l) && (i === 0 || (listings[i - 1] as string) < l))
      );
    })
  );
}
