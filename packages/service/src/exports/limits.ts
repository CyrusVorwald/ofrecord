import { MAX_EXPORTED_EVENTS } from "@ofrecord/schemas/contracts/audit";
import { MAX_EXPORT_BYTES } from "@ofrecord/schemas/contracts/exports";

/**
 * The limits an export holds to (wave 7): the most bytes one file may hold and the most events one
 * audit log export may hold, the contracts' own, kept in one object so a test can lower them and see
 * them refuse, rather than build a gigabyte.
 */
export const exportLimits = { bytes: MAX_EXPORT_BYTES, events: MAX_EXPORTED_EVENTS };
