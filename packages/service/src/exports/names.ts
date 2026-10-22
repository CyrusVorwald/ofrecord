/**
 * The job that assembles an export once its parts are ready (wave 7, SET-X6), named apart so the
 * audit package job tells it of a package settling without importing the exports, which import it.
 */
export const ASSEMBLE_EXPORT_JOB = "assemble-export";
/** One waiting assembly per export: a package settling while one runs queues the next behind it. */
export const assembleKey = (exportId: string) => `export:${exportId}`;
