import type { ProcessDefinition } from "@ofrecord/schemas";
import { sameDefinition } from "./process-draft";
import type { Session } from "./session";

// A process editor's unsaved draft, the one thing the app keeps in browser storage (DECISIONS.md):
// kept per Organization, Actor, and process, so it is never read for another, and cleared on save,
// on Discard changes, and on sign-out.

const PREFIX = "ofrecord:process-draft:";

export interface Draft {
  /** The version the draft was edited from; null for a process with no version. */
  base_version_id: string | null;
  definition: ProcessDefinition;
}

const keyOf = (session: Session, processId: string) =>
  `${PREFIX}${session.organization.id}:${session.actor.id}:${processId}`;

/** `fn`'s answer, or `fallback` where storage is blocked or full: a draft is a convenience. */
function safely<T>(fn: () => T, fallback: T): T {
  try {
    return fn();
  } catch {
    return fallback;
  }
}

/** The stored draft; one that does not parse as a draft is dropped. */
export function loadDraft(session: Session, processId: string): Draft | null {
  const key = keyOf(session, processId);
  const value = safely(
    () => JSON.parse(localStorage.getItem(key) ?? "null") as Partial<Draft> | null,
    null,
  );
  const definition = value?.definition;
  if (definition && Array.isArray(definition.requirements) && Array.isArray(definition.milestones))
    return { base_version_id: value?.base_version_id ?? null, definition };
  safely(() => localStorage.removeItem(key), undefined);
  return null;
}

/** Keeps the draft, or clears it once it equals `base`, the definition it was edited from. */
export function storeDraft(
  session: Session,
  processId: string,
  draft: Draft,
  base: ProcessDefinition,
) {
  if (sameDefinition(draft.definition, base)) clearDraft(session, processId);
  else
    safely(() => localStorage.setItem(keyOf(session, processId), JSON.stringify(draft)), undefined);
}

export const clearDraft = (session: Session, processId: string) =>
  safely(() => localStorage.removeItem(keyOf(session, processId)), undefined);

export const hasDraft = (session: Session, processId: string) =>
  safely(() => localStorage.getItem(keyOf(session, processId)) !== null, false);

/** Clears every draft in this browser, at sign-out. */
export const clearAllDrafts = () =>
  safely(() => {
    for (const key of Object.keys(localStorage))
      if (key.startsWith(PREFIX)) localStorage.removeItem(key);
  }, undefined);
