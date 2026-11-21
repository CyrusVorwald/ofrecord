import { MAX_EXPORTED_EVENTS } from "@ofrecord/schemas/contracts/audit";
import { MAX_EXPORT_BYTES } from "@ofrecord/schemas/contracts/exports";
import { LIST_EXPORT_ROWS_MAX, LIST_EXPORT_SYNC_ROWS } from "@ofrecord/schemas/limits";
import { groupDigits } from "@ofrecord/schemas/number-format";

/**
 * The limits an export holds to (wave 7): the most bytes one file may hold, the most events one
 * audit log export may hold, the most rows one list export may hold, and the most it answers at
 * once rather than build in the background, the contracts' own, kept in one object so a test can
 * lower them and see them refuse, rather than build a gigabyte or a hundred thousand cases.
 */
export const exportLimits = {
  bytes: MAX_EXPORT_BYTES,
  events: MAX_EXPORTED_EVENTS,
  rows: LIST_EXPORT_ROWS_MAX,
  syncRows: LIST_EXPORT_SYNC_ROWS,
};

/**
 * What a list too long to export is told, when it is asked for and again when its file is built
 * in the background (eow-c C18), since it may have grown between the two.
 */
export const tooManyRows = (many: string) =>
  `An export holds at most ${groupDigits(String(exportLimits.rows))} ${many}. Narrow the filter or the search.`;
