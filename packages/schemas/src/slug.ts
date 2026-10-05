/**
 * A name as a slug: lower-case words joined by dashes, accents dropped, opening with a letter, else
 * with `prefix`. The service derives a project's slug with it and the web app shows the same as it
 * is typed, and mints a requirement's id; it imports nothing, so the browser ships no zod with it.
 */
export const slugOf = (name: string, prefix = "project") => {
  const words = name
    .toLowerCase()
    .normalize("NFKD")
    .replace(/\p{M}/gu, "")
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+/, "");
  return (/^[a-z]/.test(words) ? words : `${prefix}-${words}`).slice(0, 100).replace(/-+$/, "");
};
