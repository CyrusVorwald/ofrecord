import type { FormSchema, ProcessDefinition } from "@ofrecord/schemas";
import { sameDefinition } from "./process-draft";
import type { Session } from "./session";

// An editor's unsaved draft, the one thing the app keeps in browser storage (DECISIONS.md): a
// process's definition or a form's schema, kept per kind, Organization, Actor, and what it edits,
// so it is never read for another, and cleared on save, on Discard changes, and on sign-out.

const PREFIX = "ofrecord:draft:";

/** What each kind of editor keeps, and how a stored value is known to be one. */
export type Kinds = { process: ProcessDefinition; form: FormSchema };
export type Kind = keyof Kinds;
const isDraft: { [K in Kind]: (value: Partial<Kinds[K]>) => boolean } = {
  process: (d) => Array.isArray(d.requirements) && Array.isArray(d.milestones),
  form: (d) => Array.isArray(d.fields),
};

export interface Draft<T> {
  /** The version the draft was edited from; null for a definition with no version. */
  base_version_id: string | null;
  value: T;
}

const keyOf = (session: Session, kind: Kind, id: string) =>
  `${PREFIX}${kind}:${session.organization.id}:${session.actor.id}:${id}`;

/** `fn`'s answer, or `fallback` where storage is blocked or full: a draft is a convenience. */
function safely<T>(fn: () => T, fallback: T): T {
  try {
    return fn();
  } catch {
    return fallback;
  }
}

/** The stored draft; one that does not parse as a draft of its kind is dropped. */
export function loadDraft<K extends Kind>(
  session: Session,
  kind: K,
  id: string,
): Draft<Kinds[K]> | null {
  const key = keyOf(session, kind, id);
  const stored = safely(
    () => JSON.parse(localStorage.getItem(key) ?? "null") as Partial<Draft<Kinds[K]>> | null,
    null,
  );
  const value = stored?.value;
  if (value && typeof value === "object" && isDraft[kind](value))
    return { base_version_id: stored?.base_version_id ?? null, value };
  safely(() => localStorage.removeItem(key), undefined);
  return null;
}

/** Keeps the draft, or clears it once it equals `base`, what it was edited from. */
export function storeDraft<K extends Kind>(
  session: Session,
  kind: K,
  id: string,
  draft: Draft<Kinds[K]>,
  base: Kinds[K],
) {
  if (sameDefinition(draft.value, base)) clearDraft(session, kind, id);
  else
    safely(() => localStorage.setItem(keyOf(session, kind, id), JSON.stringify(draft)), undefined);
}

export const clearDraft = (session: Session, kind: Kind, id: string) =>
  safely(() => localStorage.removeItem(keyOf(session, kind, id)), undefined);

export const hasDraft = (session: Session, kind: Kind, id: string) =>
  safely(() => localStorage.getItem(keyOf(session, kind, id)) !== null, false);

/** Clears every draft in this browser, of every kind, at sign-out, and those of the old process key. */
export const clearAllDrafts = () =>
  safely(() => {
    for (const key of Object.keys(localStorage))
      if (key.startsWith(PREFIX) || key.startsWith("ofrecord:process-draft:"))
        localStorage.removeItem(key);
  }, undefined);
