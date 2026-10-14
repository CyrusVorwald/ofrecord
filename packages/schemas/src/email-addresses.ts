import type { emailAddressStates } from "./lists.ts";

/**
 * Why mail to an address is failing, as a person reads it beside the address (wave 5; docs/api-
 * surface.md, Notices): the Members list and a Party's people say it. No zod, so the web app
 * imports it.
 */
export const emailStateText: Record<(typeof emailAddressStates)[number], string> = {
  bounced: "Mail bounces",
  blocked: "Mail is blocked",
  complained: "Marked our mail as spam",
};
