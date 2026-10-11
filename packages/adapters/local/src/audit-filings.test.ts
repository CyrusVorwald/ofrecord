import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { isPortError } from "@ofrecord/ports";
import { auditFilingsContract } from "@ofrecord/ports/testing";
import { afterAll, describe, expect, it } from "vitest";
import { fileAuditFilings } from "./audit-filings.ts";

const devFile = join(import.meta.dirname, "../../../../dev/audit-filings.json");
const dir = await mkdtemp(join(tmpdir(), "ofrecord-audit-filings-"));
afterAll(() => rm(dir, { recursive: true, force: true }));

/** A file at `name` in the test's directory holding `text`. */
async function file(name: string, text: string) {
  const path = join(dir, name);
  await writeFile(path, text);
  return path;
}

/** Ferncliff Housing Alliance, as dev/audit-filings.json holds it. */
const ferncliff = [
  {
    reportId: "2025-12-DEMO-0000417",
    fiscalYearEnd: "2025-12-31",
    acceptedOn: "2026-05-11",
    entityType: "non-profit" as const,
    federalExpenditures: 2900000,
    listingsWithFindings: ["93.568"],
  },
  {
    reportId: "2024-12-DEMO-0000362",
    fiscalYearEnd: "2024-12-31",
    acceptedOn: "2025-06-20",
    entityType: "non-profit" as const,
    federalExpenditures: 2700000,
    listingsWithFindings: ["93.568"],
  },
];

auditFilingsContract("file", async () => ({
  port: fileAuditFilings({ path: devFile }),
  broken: fileAuditFilings({ path: await file("broken.json", "{ not json") }),
  known: { uei: "DEMO0000FH01", filings: ferncliff },
  unknown: "DEMO0000ZZ99",
  malformed: "demo-0000-fh01",
}));

describe("file audit filings", () => {
  it("refuses a malformed file with provider_error naming the file, never the UEI", async () => {
    const files = [
      await file("list.json", JSON.stringify([ferncliff])),
      await file("shape.json", JSON.stringify({ DEMO0000FH01: [{ reportId: "x" }] })),
      await file("twice.json", JSON.stringify({ DEMO0000FH01: [ferncliff[0], ferncliff[0]] })),
      join(dir, "absent.json"),
    ];
    for (const path of files) {
      const failed = await fileAuditFilings({ path })
        .lookup({ uei: "DEMO0000FH01", since: "2020-01-01" })
        .catch((e) => e);
      expect(isPortError(failed, "provider_error"), path).toBe(true);
      expect(failed.message).toContain(path);
      expect(failed.message).not.toContain("DEMO0000FH01");
    }
  });

  it("answers a filing file in any order newest first, and reads it again on each lookup", async () => {
    const path = await file("order.json", JSON.stringify({ DEMO0000FH01: ferncliff.toReversed() }));
    const port = fileAuditFilings({ path });
    expect(await port.lookup({ uei: "DEMO0000FH01", since: "2020-01-01" })).toEqual(ferncliff);
    await writeFile(path, JSON.stringify({ DEMO0000FH01: [] }));
    expect(await port.lookup({ uei: "DEMO0000FH01", since: "2020-01-01" })).toEqual([]);
  });
});
