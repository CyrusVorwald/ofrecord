import type { Page } from "@playwright/test";

/** A row's link on My work by its case's number, in the group the case is in. */
const byCase = (caseNumber: number) => new RegExp(`Case ${caseNumber}(?!\\d)`);

/** My work's row for a case waiting on the reader, under "Waiting on you", whichever group holds it. */
export const inboxRow = (page: Page, caseNumber: number) =>
  page
    .getByRole("region", { name: "Waiting on you" })
    .getByRole("link")
    .filter({ hasText: byCase(caseNumber) });

/** The Inbox's row for a case, by its number. */
export const noticeRow = (page: Page, caseNumber: number) =>
  page
    .getByRole("region", { name: "Notices" })
    .getByRole("link")
    .filter({ hasText: byCase(caseNumber) });
