import type { FormSchema, ProcessDefinition } from "@ofrecord/schemas";
import { VERSION_DRAFT_MAX } from "@ofrecord/schemas/limits";
import { type QueryClient, queryOptions } from "@tanstack/react-query";
import { apiFetch } from "./api";
import { keys } from "./keys";
import { sameDefinition } from "./process-draft";
import { mayRun, type Session } from "./session";
import { unsentList } from "./unsent";

// An editor's unsaved draft of a definition's next version, kept on the server for its writer as
// unsent words are (wave 7, AU-11; DECISIONS.md, Process and form editor drafts move to the server):
// at the place `version` of the Process, Form, or Policy, as JSON naming the version it was edited
// from, so it follows them to another device and survives a cleared browser; emptied when they save
// the version or discard their changes, and purged 30 days after it last changed.

/** A policy's next version as its editor holds it (AUT-X3). */
export interface PolicyDraft {
  text: string;
  effective_from: string;
  /** Empty for none. */
  effective_until: string;
  /** Empty for none. */
  source_url: string;
}

/** What each kind of editor keeps, and how a stored value is known to be one. */
export type Kinds = { process: ProcessDefinition; form: FormSchema; policy: PolicyDraft };
export type Kind = keyof Kinds;
const isDraft: { [K in Kind]: (value: Partial<Kinds[K]>) => boolean } = {
  process: (d) => Array.isArray(d.requirements) && Array.isArray(d.milestones),
  form: (d) => Array.isArray(d.fields),
  policy: (d) => typeof d.text === "string" && typeof d.effective_from === "string",
};

/** The place an editor's draft is kept at. */
export const VERSION_PLACE = "version";

export interface Draft<T> {
  /** The version the draft was edited from; null for a definition with no version. */
  base_version_id: string | null;
  value: T;
  /** The earlier version the draft was restored from (wave 7, AU-3), which its save records. */
  restored_from_version_id?: string;
  /** Why the version is published, as typed so far (wave 7, AU-13), which its save sends as `reason`. */
  note?: string;
}

/** What a draft of `kind` is kept on: the definition it is the next version of. */
type DefinitionSubject = { process_id: string } | { form_id: string } | { policy_id: string };
export const draftSubject = (kind: Kind, id: string): DefinitionSubject =>
  kind === "process" ? { process_id: id } : kind === "form" ? { form_id: id } : { policy_id: id };

/** The caller's own kept words on the definition, read before its editor or page shows. */
export const keptDraftList = (kind: Kind, id: string) => unsentList(draftSubject(kind, id));

/**
 * A page's read of the reader's own draft of the definition, for Edit to say Continue editing,
 * made only for a reader who may save its versions.
 */
export const loadKeptDraft = (
  queryClient: QueryClient,
  session: Session,
  kind: Kind,
  definition: { id: string; project_id: string | null },
) =>
  mayRun(session, `save-${kind}-version`, definition.project_id ?? undefined)
    ? queryClient.ensureQueryData(keptDraftList(kind, definition.id))
    : undefined;

/**
 * The draft in a kept text: none for nothing kept, or for words that do not parse as a draft of its
 * kind, which the editor then overwrites.
 */
export function draftIn<K extends Kind>(kind: K, text: string): Draft<Kinds[K]> | null {
  if (!text) return null;
  try {
    const stored = JSON.parse(text) as Partial<Draft<Kinds[K]>> | null;
    const value = stored?.value;
    if (value && typeof value === "object" && isDraft[kind](value))
      return {
        base_version_id: stored?.base_version_id ?? null,
        value,
        ...(typeof stored?.restored_from_version_id === "string"
          ? { restored_from_version_id: stored.restored_from_version_id }
          : {}),
        ...(typeof stored?.note === "string" && stored.note ? { note: stored.note } : {}),
      };
  } catch {
    // Not a draft of this kind: none is drawn from it.
  }
  return null;
}

/** The draft as kept: on `base`, its value, and what it was restored from and why, where it says. */
export const keptDraft = <T>(
  base: string | null,
  value: T,
  restored: string | undefined,
  note: string,
): Draft<T> => ({
  base_version_id: base,
  value,
  ...(restored ? { restored_from_version_id: restored } : {}),
  ...(note ? { note } : {}),
});

/** Whether a draft is a change to publish: its value differs from its base, or it says why (review S2). */
export const draftChanged = <T>(value: T, base: T, note: string) =>
  !sameDefinition(value, base) || note.trim() !== "";

/** Why a kept draft's version is published, as typed so far; empty for none. */
export const noteOf = (draft: { note?: string } | null) => draft?.note ?? "";

/** What a save sends beside the value: the version it was restored from, and why (AU-3, AU-13). */
export const saveExtras = (restored: string | undefined, note: string) => ({
  ...(restored ? { restored_from_version_id: restored } : {}),
  ...(note.trim() ? { reason: note.trim() } : {}),
});

/** The text that keeps `draft`, or empty, which clears it, once it equals `base`, what it was edited from. */
export const draftText = <T>(draft: Draft<T>, base: T): string =>
  sameDefinition(draft.value, base) && !draft.note ? "" : JSON.stringify(draft);

/** Whether a draft is past what the server keeps, which the editor then says rather than sends. */
export const draftTooLong = (text: string): boolean => text.length > VERSION_DRAFT_MAX;

/** Whether the caller keeps a draft of the definition, as a kept read answers it. */
export const keepsDraft = (items: readonly { place: string; body: string }[] | undefined) =>
  !!items?.some((u) => u.place === VERSION_PLACE && u.body !== "");

/**
 * Who else keeps an unsaved draft of the definition, and when they last changed it, to a reader
 * who may save its versions: never what it holds.
 */
export const otherDrafts = (kind: Kind, id: string) => {
  const subject = draftSubject(kind, id);
  return queryOptions({
    queryKey: keys.lists("version-drafts", subject),
    queryFn: ({ signal }) => apiFetch("list-version-drafts", subject, { signal }),
    // Live through `version_draft.changed`, and read again on focus should the stream have dropped.
    refetchOnWindowFocus: true,
  });
};

/**
 * What an editor's address may carry (wave 7, AU-3): `restore`, the number of an earlier version
 * to open the draft as, which the editor takes once and drops from the address, and `asked`, set
 * by a version's page that already asked before replacing a kept draft.
 */
export const restoreSearch = (
  search: Record<string, unknown>,
): { restore?: number; asked?: true } => {
  const n = Number(search.restore);
  if (!(Number.isInteger(n) && n > 0)) return {};
  // `asked`: the version's page already asked before replacing a kept draft.
  return search.asked === true || search.asked === "true"
    ? { restore: n, asked: true }
    : { restore: n };
};
