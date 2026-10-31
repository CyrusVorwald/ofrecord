import { sql } from "drizzle-orm";

/**
 * Whether a package leaves as a bulk export, which needs `project.export` of whoever asked for it
 * when it is asked for, built and read (review R2-8; eow-c C16): one of several cases, one a filter
 * chose (even when it matched one case), and one made for an organization export. A package of one
 * case named by its id is that case's auditor's alone.
 */
export const isBulk = (row: {
  case_id: string | null;
  case_filter: unknown;
  export_id: string | null;
}): boolean => row.case_id === null || row.case_filter !== null || row.export_id !== null;

/** `isBulk` as a column of `audit_packages`, for a read that loads no more of the row. */
export const bulkColumn = sql`(case_id IS NULL OR case_filter IS NOT NULL OR export_id IS NOT NULL)`;
