/**
 * The facts the single audit watch fills on an Audit year without a person, which verification
 * counts as filled on a Process the watch starts (wave 7, authoring review S4).
 */
export const watchedFacts = [
  "fac_report_id",
  "audit_accepted",
  "federal_expenditures",
  "fac_findings",
] as const;
