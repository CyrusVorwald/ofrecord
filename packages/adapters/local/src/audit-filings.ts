import { readFile } from "node:fs/promises";
import {
  type AuditFiling,
  type AuditFilingsPort,
  auditFilingsKept,
  byCodeUnit,
  isIsoDay,
  isUei,
  PortError,
} from "@ofrecord/ports";

/**
 * Audit filings from one JSON file of answers in the port's own shape, keyed by UEI, as `fixtureModel`
 * reads its answers (docs/public-records-plan.md, The adapters). Read on each lookup, so a file an
 * operator refreshes needs no restart. A file that is not in that shape refuses with
 * `provider_error` naming the file.
 */
export function fileAuditFilings({ path }: { path: string }): AuditFilingsPort {
  const unreadable = (cause?: unknown) =>
    new PortError(
      "provider_error",
      `The audit filings file ${path} is not filings keyed by UEI in the port's shape.`,
      { cause },
    );
  async function read(signal?: AbortSignal): Promise<Record<string, AuditFiling[]>> {
    let file: unknown;
    try {
      file = JSON.parse(await readFile(path, { encoding: "utf8", signal }));
    } catch (cause) {
      throw unreadable(cause);
    }
    if (!file || typeof file !== "object" || Array.isArray(file)) throw unreadable();
    if (!Object.values(file).every(auditFilingsKept)) throw unreadable();
    return file as Record<string, AuditFiling[]>;
  }
  return {
    async lookup({ uei, since, signal }) {
      if (!isUei(uei) || !isIsoDay(since))
        throw new PortError("invalid_input", "Send a UEI of 12 letters and digits and a day.");
      return ((await read(signal))[uei] ?? [])
        .filter((f) => f.fiscalYearEnd >= since)
        .toSorted((a, b) => byCodeUnit(b.fiscalYearEnd, a.fiscalYearEnd));
    },
  };
}
