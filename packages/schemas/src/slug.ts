/** The longest slug, and the length `slugOf` cuts to. */
export const SLUG_LENGTH_MAX = 100;

/**
 * A name as a slug: lowercase words joined by dashes, accents dropped, opening with a letter, else
 * with `prefix`. The service derives a project's slug with it, the web app shows a project's or a
 * process's as its name is typed and mints a requirement's id; it imports nothing, so the browser
 * ships no zod with it.
 */
export const slugOf = (name: string, prefix: string) => {
  const words = name
    .toLowerCase()
    .normalize("NFKD")
    .replace(/\p{M}/gu, "")
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+/, "");
  const slug = /^[a-z]/.test(words) ? words : `${prefix}-${words}`;
  return slug.slice(0, SLUG_LENGTH_MAX).replace(/-+$/, "");
};
