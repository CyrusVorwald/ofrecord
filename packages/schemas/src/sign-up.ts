import { z } from "zod";
import { isTimeZone, named } from "./inputs.ts";

/**
 * Slugs no sign-up takes, so no organization's sign-in address reads as OfRecord's own or a
 * role's: OfRecord's name in any form, and the words of support, security, and the app's paths.
 */
const reservedSlugs = [
  "admin",
  "api",
  "auth",
  "email",
  "help",
  "new",
  "security",
  "support",
  "www",
];

/** A slug a sign-up may not take. */
export const isReservedSlug = (slug: string) =>
  slug.startsWith("ofrecord") || reservedSlugs.includes(slug);

/** A name that names an organization in mail OfRecord sends: no invisible format characters. */
const shown = (what: string) =>
  named(what, 80).refine(
    (s) => !/\p{Cf}/u.test(s),
    `A ${what} cannot hold invisible characters, such as a direction mark.`,
  );

/**
 * The address an organization's sign-in takes (`/auth/sign-in?organization=`): lowercase letters,
 * digits, and dashes, opening with a letter, 3 to 40 characters, none reserved. Left empty, the
 * service makes one from the name.
 */
const organizationSlug = z
  .string({ error: "Enter an address as text." })
  .trim()
  .toLowerCase()
  .refine(
    (s) => s === "" || /^[a-z][a-z0-9-]{2,39}$/.test(s),
    "An address is 3 to 40 lowercase letters, digits, and dashes, opening with a letter.",
  )
  .refine((s) => !isReservedSlug(s), "That address is kept for OfRecord. Choose another.")
  .optional();

/**
 * The sign-up form (DECISIONS.md, Self-serve sign-up for the commercial cloud profile): the new
 * Organization's name, its address if the person types one, and the person's own name, the one
 * check of what the page posts, which answers every problem at once beside its field. The address
 * the person signed in with is the identity provider's, never typed here.
 */
export const SignUpForm = z.strictObject({
  organization_name: shown("name for the organization"),
  organization_slug: organizationSlug,
  display_name: shown("name for yourself"),
  /**
   * The time zone the organization's deadlines count in (owner, 22 October): its working calendar
   * is made with it, Monday to Friday, with the zone's country's holidays.
   */
  time_zone: z
    .string({ error: "Choose the time zone deadlines count in." })
    .trim()
    .refine(isTimeZone, "Choose the time zone deadlines count in."),
});
export type SignUpForm = z.infer<typeof SignUpForm>;
