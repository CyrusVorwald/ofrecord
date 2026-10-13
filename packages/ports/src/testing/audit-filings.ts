import { describe, expect, it } from "vitest";
import { type AuditFiling, type AuditFilingsPort, auditFilingsKept } from "../audit-filings.ts";
import { isPortError } from "../errors.ts";

/**
 * What the audit filings contract runs against: the adapter; the same adapter over a registry that
 * fails every read; a UEI the registry knows with every filing it holds for it, newest first, two at
 * least; a UEI it does not know; and a malformed one.
 */
export interface AuditFilingsFixture {
  port: AuditFilingsPort;
  broken: AuditFilingsPort;
  known: { uei: string; filings: AuditFiling[] };
  unknown: string;
  malformed: string;
}

const always = "1900-01-01";

/**
 * Behaviour every audit filings adapter must show (docs/deployment-profiles.md, Ports and
 * adapters). `make` returns a fresh fixture for each case.
 */
export function auditFilingsContract(
  name: string,
  make: () => AuditFilingsFixture | Promise<AuditFilingsFixture>,
) {
  describe(`${name} audit filings contract`, () => {
    it("answers a known UEI's filings newest first, one per fiscal year end, in ISO days and NN.NNN listings", async () => {
      const { port, known } = await make();
      expect(known.filings.length).toBeGreaterThanOrEqual(2);
      const filings = await port.lookup({ uei: known.uei, since: always });
      expect(filings).toEqual(known.filings);
      expect(auditFilingsKept(filings)).toBe(true);
      const years = filings.map((f) => f.fiscalYearEnd);
      expect(years).toEqual(years.toSorted().reverse());
    });

    it("answers only filings with a fiscal year end on or after since", async () => {
      const { port, known } = await make();
      for (const { fiscalYearEnd: since } of known.filings)
        expect(await port.lookup({ uei: known.uei, since })).toEqual(
          known.filings.filter((f) => f.fiscalYearEnd >= since),
        );
      expect(await port.lookup({ uei: known.uei, since: "9999-12-31" })).toEqual([]);
    });

    it("answers an empty list for a UEI the registry does not know", async () => {
      const { port, unknown } = await make();
      expect(await port.lookup({ uei: unknown, since: always })).toEqual([]);
    });

    it("refuses a malformed UEI or day with invalid_input before any call, and names no UEI when the registry fails", async () => {
      const { broken, known, malformed } = await make();
      for (const input of [
        { uei: malformed, since: always },
        { uei: known.uei, since: "2026-02-30" },
        { uei: known.uei, since: "30 June 2026" },
      ])
        await expect(broken.lookup(input)).rejects.toSatisfy((e) =>
          isPortError(e, "invalid_input"),
        );
      const failed = await broken.lookup({ uei: known.uei, since: always }).catch((e) => e);
      expect(isPortError(failed, "provider_error") || isPortError(failed, "timeout")).toBe(true);
      expect((failed as Error).message).not.toContain(known.uei);
    });

    it("reads without changing anything: two lookups answer the same", async () => {
      const { port, known } = await make();
      const first = await port.lookup({ uei: known.uei, since: always });
      expect(await port.lookup({ uei: known.uei, since: always })).toEqual(first);
    });
  });
}
