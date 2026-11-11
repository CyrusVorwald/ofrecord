/** The longest slug, and the length `slugOf` cuts to unless asked for less. */
export const SLUG_LENGTH_MAX = 100;

/**
 * The longest id an author gives a Requirement, Stage, Milestone, Rule table, Check or Outline (a
 * DNS label's length), so the ids the engine derives from one, `<id>-condition-<n>-provide`, stay
 * within the SLUG_LENGTH_MAX a reference to one takes (schemas N-1).
 */
export const DEFINITION_ID_MAX = 64;

/**
 * A name as a slug: lowercase words joined by dashes, accents dropped, opening with a letter, else
 * with `prefix`, cut to `max` with no dash left at the cut. The service derives a project's slug
 * with it, the web app shows a project's, a process's or an App's as its name is typed and mints a
 * requirement's id; it imports nothing, so the browser ships no zod with it.
 */
export const slugOf = (name: string, prefix: string, max = SLUG_LENGTH_MAX) => {
  const words = name
    .toLowerCase()
    .normalize("NFKD")
    .replace(/\p{M}/gu, "")
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+/, "");
  const slug = /^[a-z]/.test(words) ? words : `${prefix}-${words}`;
  return slug.slice(0, max).replace(/-+$/, "");
};
