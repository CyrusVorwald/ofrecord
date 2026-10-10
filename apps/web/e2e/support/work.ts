import type { Page } from "@playwright/test";

/** A row's link on My work by its case's number, in the group the case is in. */
const byCase = (caseNumber: number) => new RegExp(`Case ${caseNumber}(?!\\d)`);

/** My work's row for a case waiting on the reader, under "Waiting on you", whichever group holds it. */
export const inboxRow = (page: Page, caseNumber: number) =>
  page
    .getByRole("region", { name: "Waiting on you" })
    .getByRole("link")
    .filter({ hasText: byCase(caseNumber) });

/** My work's row for a case under Comments: one the reader follows with nothing waiting on them. */
export const commentsRow = (page: Page, caseNumber: number) =>
  page
    .getByRole("list", { name: "Comments" })
    .getByRole("link")
    .filter({ hasText: byCase(caseNumber) });
