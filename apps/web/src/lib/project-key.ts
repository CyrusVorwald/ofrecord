/** A Project's short key beside a case's number, and its name, which the key stands for. */
export interface ProjectKey {
  key: string;
  name: string;
}

type Named = { id: string; name: string; slug: string };

/**
 * The key a Project's name suggests, as Linear and Jira suggest one from a team's or project's
 * name: the initials of its first three words, or a single word's first three letters, uppercase.
 */
export function projectKeyOf(name: string): string {
  const words = name.split(/[^\p{L}\p{N}]+/u).filter(Boolean);
  const key =
    words.length > 1 ? words.slice(0, 3).map((word) => word.charAt(0)) : [...(words[0] ?? "")];
  return key.slice(0, 3).join("").toUpperCase() || "P";
}

/**
 * Each Project's key by its id, when the reader sees more than one; with one, none, since its
 * cases' numbers are already unambiguous. The Projects go in slug order, which never changes, and a
 * key another already holds takes the next free number ("SM2"), so two keys are never the same.
 */
export function projectKeys(projects: readonly Named[]): ReadonlyMap<string, ProjectKey> {
  const keys = new Map<string, ProjectKey>();
  if (projects.length < 2) return keys;
  const taken = new Set<string>();
  const sorted = [...projects].sort((a, b) => (a.slug < b.slug ? -1 : a.slug > b.slug ? 1 : 0));
  for (const project of sorted) {
    const base = projectKeyOf(project.name);
    let key = base;
    for (let n = 2; taken.has(key); n++) key = `${base}${n}`;
    taken.add(key);
    keys.set(project.id, { key, name: project.name });
  }
  return keys;
}
