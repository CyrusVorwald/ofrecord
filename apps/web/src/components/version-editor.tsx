import { Button, buttonVariants } from "@ofrecord/ui/components/button";
import { cn } from "@ofrecord/ui/lib/utils";
import { useQuery, useSuspenseQuery } from "@tanstack/react-query";
import { CircleXIcon, TriangleAlertIcon } from "lucide-react";
import {
  type ComponentProps,
  type ReactNode,
  useEffect,
  useLayoutEffect,
  useRef,
  useState,
} from "react";
import { ActorName } from "@/components/actor-name";
import { CommandButton } from "@/components/command-button";
import { ConfirmDialog } from "@/components/confirm-dialog";
import { NotHere } from "@/components/empty-states";
import { ErrorMessage } from "@/components/error-message";
import { TextareaField } from "@/components/fields";
import { type Crumb, PageHeader, PageHeading } from "@/components/shell/page-header";
import { textLink } from "@/components/tab-link";
import { type Action, bind, inGroup, useActions } from "@/lib/actions";
import { ApiError } from "@/lib/api";
import {
  type Act,
  arrivalOf,
  emptyHistory,
  type History,
  recorded,
  redone,
  undone,
} from "@/lib/draft-history";
import { focusShown, useFocusOn } from "@/lib/focus";
import { counted, formatAgo, grouped } from "@/lib/format";
import { useOnline } from "@/lib/online";
import { sameValue } from "@/lib/same-value";
import { mayRun, useSession } from "@/lib/session";
import type { Project } from "@/lib/tables";
import { afterLayers, say } from "@/lib/toasts";
import { useUnsentText } from "@/lib/unsent";
import {
  type Draft,
  draftChanged,
  draftIn,
  draftSubject,
  draftText,
  draftTooLong,
  type Kind,
  type Kinds,
  keepsDraft,
  keptDraft,
  keptDraftList,
  noteOf,
  otherDrafts,
  saveExtras,
  VERSION_PLACE,
} from "@/lib/version-drafts";

/**
 * Drops `?restore` from an editor's address once the editor has taken it (AU-3), so a reload or
 * Back opens the draft as it is kept, not the restore again.
 */
export function useDropRestore(
  restore: number | undefined,
  navigate: (options: { search: Record<string, never>; replace: true }) => Promise<void>,
) {
  useEffect(() => {
    if (restore !== undefined) void navigate({ search: {}, replace: true });
  }, [restore, navigate]);
}

/**
 * Asks before a restore the address names replaces a kept draft (review nit: a hand-typed
 * `?restore=N` skipped the version page's question): while the reader keeps a draft of `id`, the
 * editor waits for Replace draft, and Keep my draft opens it without the restore. Answers the
 * restore to open with, and the question to show in the editor's place until it is answered.
 */
export function useAskedRestore(
  kind: Kind,
  id: string,
  given: number | undefined,
  replace: boolean,
) {
  const kept = useQuery(keptDraftList(kind, id)).data?.items;
  // Held as the editor opened, since the address drops it at once.
  const [restore] = useState(given);
  const [answer, setAnswer] = useState<"replace" | "keep" | null>(replace ? "replace" : null);
  // Whether a draft was kept as the editor opened: the restore itself keeps one at once after.
  const [hadDraft] = useState(() => keepsDraft(kept));
  const asking = restore !== undefined && answer === null && hadDraft;
  return {
    restore: answer === "keep" ? undefined : restore,
    // Asked over the editor's empty frame, before the draft shows (Attio's warning).
    question: asking && (
      <ConfirmDialog
        open
        title="Replace your draft?"
        text={`Your draft will be replaced with version ${restore}. Its unsaved changes will be lost.`}
        action="Replace draft"
        onConfirm={() => setAnswer("replace")}
        onCancel={() => setAnswer("keep")}
        finalFocus={() => document.getElementById("main")}
      />
    ),
  };
}

/** A link the caller draws, given its classes and its text. */
export type LinkRender = (props: { className: string; children: ReactNode }) => ReactNode;

/** Ctrl or Cmd with Z undoes the draft's newest change, and with Shift too does it again (AU-2). */
const UNDO_KEY = bind("z", { mod: true });
const REDO_KEY = bind("z", { mod: true, shift: true });

/** The editor's columns: the stack, and beside it from 1280 px its rail. */
export const columns = "flex flex-col gap-6 xl:flex-row xl:items-start";

/** What a change to a draft is: an edit of its value, and, for Remove, Move, and Add, its act. */
type DraftChange<T> = (edit: (value: T) => T, act?: Act) => void;

/** The visible label of the control a typed change came from, as its undo names it. */
const labelOf = (element: Element | null) =>
  (element instanceof HTMLInputElement ||
  element instanceof HTMLTextAreaElement ||
  element instanceof HTMLSelectElement
    ? element.labels?.[0]?.textContent
    : undefined) ??
  element?.getAttribute("aria-label") ??
  undefined;

/**
 * Focuses the first of the ids given that the page shows, once it shows one: the card an undo
 * brought back, open or closed.
 */
function useFocusFirst() {
  const [ids, setIds] = useState<readonly string[] | null>(null);
  useEffect(() => {
    const target = ids?.map((id) => document.getElementById(id)).find(Boolean);
    if (!target) return;
    setIds(null);
    focusShown(target);
  });
  return setIds;
}

/**
 * The draft of what `id` names, kept as `kind` on the server for its writer (AU-11), edited from
 * `base`, one of `versions`, whose value `read` reads (null for none). `newer` is the number of the
 * current version when it is not the base and no save is under way; with nothing changed the draft
 * simply moves onto it, and `keep` bases the draft on it. Each change is kept a second after the
 * last; its history (AU-2), local to this editing, undoes and redoes it, and Remove, Move, and Add
 * say their act in a toast whose Undo is that step's. `restoreNumber`, an earlier version's, opens the
 * draft as that version on the current one (wave 7, AU-3), replacing any draft kept, which the
 * version's page asked about first, as Attio's "Restore this version" does; the save then records it.
 */
export function useVersionDraft<K extends Kind>(
  kind: K,
  id: string,
  current: string | null,
  versions: { id: string; version_number: number }[],
  read: (versionId: string | null) => Kinds[K],
  save: { isPending: boolean; isSuccess: boolean; reset: () => void },
  restoreNumber?: number,
) {
  // The earlier version the address names to restore; none for the current one or no such version.
  const restore = versions.find((v) => v.version_number === restoreNumber && v.id !== current)?.id;
  // The kept draft is read before the editor shows, by its route's loader or here, once even offline.
  useSuspenseQuery({ ...keptDraftList(kind, id), networkMode: "offlineFirst" });
  const [arrived, setArrived] = useState<Draft<Kinds[K]> | null>(null);
  // A draft changed on another device (AU-11): read when its notice arrives, adopted or asked about.
  const arrive = useRef<(body: string) => void>(() => {});
  const kept = useUnsentText(draftSubject(kind, id), VERSION_PLACE, (body) => arrive.current(body));
  const [stored] = useState(() =>
    restore
      ? {
          base_version_id: current,
          value: structuredClone(read(restore)),
          restored_from_version_id: restore,
        }
      : draftIn(kind, kept.text),
  );
  const [base, setBase] = useState(stored ? stored.base_version_id : current);
  const [state, setState] = useState(() => ({
    value: stored?.value ?? structuredClone(read(current)),
    history: emptyHistory<Kinds[K]>(),
  }));
  // The earlier version the draft was restored from, until it is saved or the draft is cleared:
  // drawn from state, and read by the handlers from the ref, set together.
  const [restoredFrom, setRestoredFrom] = useState(stored?.restored_from_version_id);
  const restored = useRef(restoredFrom);
  // Why the version is published (AU-13), kept with the draft, so a reload keeps what was typed.
  const [note, setNoteState] = useState(noteOf(stored));
  const noteRef = useRef(note);
  const [tooLong, setTooLong] = useState(false);
  // The version this draft was saved as elsewhere, once it moved onto it.
  const [savedAs, setSavedAs] = useState<number>();
  // The newer version last moved onto.
  const [movedTo, setMovedTo] = useState<string | null>(null);
  const focusFirst = useFocusFirst();
  // Read as they are now by a toast's Undo, pressed after this render.
  const latest = useRef({ ...state, base });
  useLayoutEffect(() => {
    latest.current = { ...state, base };
  });
  const watchers = useRef(new Set<() => void>());
  // Every open toast of this editor, closed once its Undo could no longer apply (B2).
  const closers = useRef(new Set<() => void>());
  const closeAll = () => {
    for (const close of [...closers.current]) close();
    closers.current.clear();
  };
  // Whether this tab changed the draft since it opened or last took one from another device.
  const changedHere = useRef(false);
  // Once the draft is saved, discarded, or left, nothing undoes or redoes it again (B2).
  const ended = useRef(false);
  useEffect(() => {
    const open = closers.current;
    // Mounted again, as React's development mode mounts twice, editing has not ended.
    ended.current = false;
    return () => {
      ended.current = true;
      for (const close of [...open]) close();
      open.clear();
    };
  }, []);
  const { value, history } = state;
  // A reason typed alone is a change too: it is published with the version it names (review S2).
  const changed = draftChanged(value, read(base), note);

  const keepOn = (next: Kinds[K], on: string | null, now = false) => {
    const text = draftText(keptDraft(on, next, restored.current, noteRef.current), read(on));
    setTooLong(draftTooLong(text));
    if (draftTooLong(text)) return;
    if (text) kept.keep(text, now);
    else {
      // A draft back to what it was edited from is no longer a restore.
      restored.current = undefined;
      setRestoredFrom(undefined);
      kept.clear();
    }
  };
  // A restore replaces what was kept at once, so the version's page, another tab, and a reload read it.
  const keptRestore = useRef(false);
  useEffect(() => {
    if (!restore || keptRestore.current) return;
    keptRestore.current = true;
    // At once, so a reload right after the editor opens reads the restore, not the draft before it.
    keepOn(latest.current.value, latest.current.base, true);
  });
  const apply = (next: Kinds[K], after: History<Kinds[K]>) => {
    latest.current = { value: next, history: after, base: latest.current.base };
    setState({ value: next, history: after });
    keepOn(next, latest.current.base);
    for (const watch of watchers.current) watch();
  };
  /** Undoes the newest step, said in a toast unless the toast's own Undo pressed it. */
  const undo = (aloud = true) => {
    if (ended.current) return;
    const back = undone(latest.current.history, latest.current.value);
    if (!back) return;
    apply(back.value, back.history);
    focusFirst([back.step.act.undoFocus ?? [], "editor-heading"].flat());
    if (aloud) say(`Undone: ${back.step.act.said}`);
  };
  const redo = () => {
    if (ended.current) return;
    const again = redone(latest.current.history, latest.current.value);
    if (!again) return;
    apply(again.value, again.history);
    focusFirst([again.step.act.redoFocus ?? [], "editor-heading"].flat());
    say(`Redone: ${again.step.act.said}`);
  };
  /** Says an act with Undo, which undoes its step while it is the newest, and closes once it is not. */
  const sayAct = (stepId: number, act: Act) =>
    say(act.said, {
      undo: () => {
        if (ended.current) {
          say("Not undone: the draft was already saved or discarded.");
          return false;
        }
        if (latest.current.history.past.at(-1)?.id !== stepId) {
          // Said, as the toast's contract asks of an undo that cannot be done.
          say(`Not undone: a later change to the draft came after ${act.said.toLowerCase()}.`);
          return false;
        }
        undo(false);
      },
      until: (gone) => {
        const watch = () => {
          if (latest.current.history.past.at(-1)?.id !== stepId) gone();
        };
        watchers.current.add(watch);
        closers.current.add(gone);
        return () => {
          watchers.current.delete(watch);
          closers.current.delete(gone);
        };
      },
    });
  const change: DraftChange<Kinds[K]> = (edit, act) => {
    const before = latest.current.value;
    const next = edit(before);
    const control = document.activeElement;
    changedHere.current = true;
    // An act's undo returns focus to what made it, where it names nowhere else: an Add button.
    const named = act && { ...act, undoFocus: act.undoFocus ?? (control?.id || undefined) };
    const after = recorded(latest.current.history, before, {
      act: named,
      from: act ? undefined : control?.id || undefined,
      label: act ? undefined : labelOf(control),
    });
    apply(next, after);
    const step = after.past.at(-1);
    if (named && step) afterLayers(() => sayAct(step.id, named));
  };
  /** Takes a draft from another device: its value and base, the one replaced left to Undo. */
  const take = (draft: Draft<Kinds[K]>, said: string) => {
    restored.current = draft.restored_from_version_id;
    setRestoredFrom(draft.restored_from_version_id);
    // The reason travels with the draft it was typed for (review S2).
    noteRef.current = noteOf(draft);
    setNoteState(noteRef.current);
    const before = latest.current.value;
    const after = recorded(latest.current.history, before, { act: { said } });
    setBase(draft.base_version_id);
    latest.current = { ...latest.current, base: draft.base_version_id };
    latest.current = { value: draft.value, history: after, base: draft.base_version_id };
    setState({ value: draft.value, history: after });
    for (const watch of watchers.current) watch();
    changedHere.current = false;
    setArrived(null);
  };
  useLayoutEffect(() => {
    arrive.current = (body) => {
      const draft = draftIn(kind, body) ?? {
        base_version_id: current,
        value: structuredClone(read(current)),
      };
      // A draft that differs only by its reason has arrived too (review S2).
      const what = arrivalOf(
        { value: draft.value, note: noteOf(draft) },
        { value: latest.current.value, note: noteRef.current },
        changedHere.current,
        (a, b) => a.note === b.note && sameValue(a.value, b.value),
      );
      if (what === "adopt") {
        take(draft, "Brought in your changes from another device");
        say("Brought in your changes from another device.");
      } else if (what === "ask") setArrived(draft);
    };
  });
  const newer =
    base !== current && !save.isPending && !save.isSuccess
      ? versions.find((v) => v.id === current)
      : undefined;
  // The draft as it stands is the newer version, as when this person saved it in another tab: it
  // moves onto it and says so, never as a conflict with themselves (IN-3).
  const savedElsewhere = newer !== undefined && changed && sameValue(value, read(newer.id));
  if (newer && (!changed || savedElsewhere)) {
    setMovedTo(newer.id);
    setRestoredFrom(undefined);
    setNoteState("");
    setBase(newer.id);
    // Ids go on from the last, and any open act's toast closes, so no Undo meets a later step (S4).
    setState({ value: structuredClone(read(newer.id)), history: emptyHistory(history.next) });
    queueMicrotask(closeAll);
    if (savedElsewhere) setSavedAs(newer.version_number);
  }
  // A move onto a newer version, set while rendering, forgets what the version before carried: what
  // it was restored from, and its reason, since the next version asks afresh (review S2).
  useLayoutEffect(() => {
    if (movedTo === null) return;
    restored.current = undefined;
    noteRef.current = "";
  }, [movedTo]);
  // Said once per version moved to, after the page has drawn it: StrictMode's repeated effect
  // cancels the first before it is said.
  useEffect(() => {
    if (savedAs === undefined) return;
    const later = setTimeout(() => say(`Your changes were published as version ${savedAs}.`));
    return () => clearTimeout(later);
  }, [savedAs]);
  const keep = () => {
    if (!newer) return;
    setBase(newer.id);
    latest.current = { ...latest.current, base: newer.id };
    keepOn(value, newer.id);
    save.reset();
  };
  return {
    kind,
    id,
    value,
    base,
    baseNumber: versions.find((v) => v.id === base)?.version_number,
    newer: newer?.version_number,
    /** The earlier version the draft was restored from, while it holds a change (AU-3). */
    restored: changed ? versions.find((v) => v.id === restoredFrom) : undefined,
    /** What a save sends of the restore and of why it is published, spread into its input. */
    restoring: saveExtras(changed ? restoredFrom : undefined, note),
    /** Why the version is published, as typed (AU-13). */
    note,
    /** Types why the version is published, kept with the draft. */
    setNote: (text: string) => {
      noteRef.current = text;
      setNoteState(text);
      keepOn(latest.current.value, latest.current.base);
    },
    changed,
    change,
    keep,
    /** Whether the draft is past what the server keeps, so it lives only in this tab. */
    tooLong,
    undo: history.past.length ? () => undo() : undefined,
    redo: history.future.length ? redo : undefined,
    /** A draft changed on another device while this tab changed it too, to use or set aside. */
    arrived: arrived
      ? {
          use: () => arrived && take(arrived, "Used the draft from another device"),
          keepThis: () => {
            setArrived(null);
            keepOn(latest.current.value, latest.current.base);
          },
        }
      : undefined,
    /** Forgets the draft on the server, and closes every toast whose Undo would bring it back. */
    clear: () => {
      ended.current = true;
      closeAll();
      kept.clear();
    },
  };
}

interface EditorProps<K extends Kind> {
  crumbs: Crumb[];
  name: string;
  refusal: string | null;
  back: LinkRender;
  confirmation: string;
  draft: ReturnType<typeof useVersionDraft<K>>;
  save: { isPending: boolean; error: Error | null };
  reason: string | null;
  disabled?: boolean;
  onSave: () => void;
  onLeave: () => void;
  /** The newer version's page. */
  see: (number: number, props: Parameters<LinkRender>[0]) => ReactNode;
  /** What the save's problem shows in place of its message. */
  failure?: ReactNode;
  adds: Pick<Action, "id" | "label" | "run">[];
  cards: { id: string; label: string; open: () => void }[];
  /** The report's count beside Publish below 1280 px (AUT-X4); none for an editor with no report. */
  findings?: { blocking: number; warnings: number } | undefined;
  head?: ReactNode;
  stack: ReactNode;
  rail: ReactNode;
  /** What lies over the editor's right side, the process editor's side panel from 1024 px. */
  overlay?: ReactNode;
  /** That panel's state, while it covers the rail: the report's count stays one press away. */
  panel?: { open: boolean; close: () => void } | undefined;
}

/**
 * An editor of a definition's next version (docs/client/process-editor.md, The process editor;
 * docs/client/forms.md, Forms): Discard changes and "Publish version N" in the header; the heading, the registry's
 * confirmation, and why Save is disabled; the discard confirmation, the save's problem, and the
 * newer version's notice over `head`, `stack`, and beside it `rail`; and the palette's `adds`,
 * Discard changes, and Go to each of `cards`. A reader with a `refusal` is told it, with `back`.
 */
export function VersionEditor<K extends Kind>(props: EditorProps<K>) {
  return props.refusal ? <EditRefusal {...props} refusal={props.refusal} /> : <Editor {...props} />;
}

/** An editor's page to a reader who may not save: the `refusal`, with the way `back` to `name`. */
const EditRefusal = (props: {
  crumbs: Crumb[];
  name: string;
  refusal: string;
  back: LinkRender;
}) => (
  <>
    <PageHeader crumbs={props.crumbs} />
    <NotHere
      title={props.refusal}
      action={props.back({
        // A long name wraps inside the screen; each size stays the least height.
        className: cn(
          buttonVariants({ variant: "outline", touch: true }),
          "h-auto min-h-8 max-w-full py-1 whitespace-normal break-words pointer-coarse:h-auto pointer-coarse:min-h-11",
        ),
        children: `Back to ${props.name}`,
      })}
    />
  </>
);

/**
 * Why the reader may not save the versions of `row`, a `what`, or null when they may: where it
 * lives, open, the definition not archived, with the permission there or, for one of no project,
 * across the organization.
 */
export function useSaveRefusal(
  project: Project,
  row: { project_id: string | null; archived_at?: string | null },
  what: "form" | "policy" | "process",
): string | null {
  const session = useSession();
  if (row.project_id && project.archived_at) return "This project is archived";
  // An archived definition is restored before it is edited (AU-4).
  if (row.archived_at) return `This ${what} is archived`;
  return mayRun(session, `save-${what}-version`, row.project_id ?? undefined)
    ? null
    : `You cannot publish a version of this ${what}`;
}

/**
 * Whether the reader may rename, archive, and restore `row` (AU-4): its project open, with the
 * permission to save its versions there, or across the organization for one of no project.
 */
export function useDefines(project: Project, row: { project_id: string | null }, what: Kind) {
  const session = useSession();
  return (
    !(row.project_id && project.archived_at) &&
    mayRun(session, `save-${what}-version`, row.project_id ?? undefined)
  );
}

/** Why Save is disabled: `reason`, else offline. */
const useSaveReason = (reason: string | null) => {
  const online = useOnline();
  return reason ?? (online ? null : "You are offline. Publishing needs a connection.");
};

/**
 * "Publish version N", on a phone "Publish" (authoring A30: saving puts the version in use, as
 * Zapier's Publish does), described while it may not publish by `why`; the line under the heading
 * says what publishing does, so a screen reader does not hear it again on every focus (A8).
 */
const SaveButton = ({
  next,
  why,
  disabled,
  ...button
}: { next: number; why: string | null } & ComponentProps<typeof CommandButton>) => (
  <CommandButton
    {...button}
    disabled={why !== null || disabled}
    aria-label={button.write.isPending ? undefined : `Publish version ${next}`}
    {...(why ? { "aria-describedby": "save-reason" } : {})}
    touch
  >
    <span>
      Publish<span className="max-md:hidden"> version {next}</span>
    </span>
  </CommandButton>
);

/**
 * Below 1280 px, where the report sits under the stack, its count beside Publish (AUT-X4), as
 * Attio's publish check sits at its button: "1 blocking" or "3 warnings", a press away from the
 * report, which it focuses; nothing while there is nothing to say.
 */
function ReportCount({
  findings,
  panel,
}: {
  findings: { blocking: number; warnings: number } | undefined;
  /** A side panel over the rail from 1024 px, which the count closes to reach the report. */
  panel?: { open: boolean; close: () => void } | undefined;
}) {
  const { blocking, warnings } = findings ?? { blocking: 0, warnings: 0 };
  const words = [
    ...(blocking ? [`${grouped(blocking)} blocking`] : []),
    ...(warnings ? [counted(warnings, "warning")] : []),
  ].join(", ");
  if (!words) return null;
  return (
    <Button
      variant="ghost"
      touch
      className={panel?.open ? undefined : "xl:hidden"}
      aria-label={`${words}: go to the verification report`}
      onClick={() => {
        const toReport = () => {
          const heading = document.getElementById("report-heading");
          heading?.scrollIntoView({ block: "start" });
          focusShown(heading);
        };
        if (!panel?.open) return toReport();
        panel.close();
        // Once the panel has given the report back its place.
        requestAnimationFrame(toReport);
      }}
    >
      {/* On a phone each count alone with its mark, blocking apart from warnings, so the
          header's actions fit 390 px and a blocking finding is never read as a warning (N6). */}
      {blocking > 0 && (
        <span className="flex items-center gap-1 text-destructive md:hidden">
          <CircleXIcon aria-hidden />
          {blocking}
        </span>
      )}
      {warnings > 0 && (
        <span className="flex items-center gap-1 md:hidden">
          <TriangleAlertIcon aria-hidden />
          {warnings}
        </span>
      )}
      <span className="max-md:hidden">{words}</span>
    </Button>
  );
}

/**
 * Why this version is published (AU-13), optional, as GitHub keeps a revision's message and
 * Zapier names a version at publish: one field in the rail, kept with the draft and sent with
 * Publish, shown first on the version's page and in the versions list.
 */
export function VersionNote({ draft }: { draft: { note: string; setNote: (t: string) => void } }) {
  return (
    <TextareaField
      id="version-note"
      label="Why this version (optional)"
      rows={2}
      maxLength={500}
      value={draft.note}
      onChange={(event) => draft.setNote(event.target.value)}
    />
  );
}

/** Under an editor's heading, the registry's `confirmation` and, while Save is disabled, `why`. */
const SaveNotes = ({ confirmation, why }: { confirmation: string; why: string | null }) => (
  <>
    <p id="save-confirmation" className="text-xs text-muted-foreground">
      {confirmation}
    </p>
    {/* Its line keeps its space whether or not there is a reason, so nothing below moves as the
        draft changes (ST-2, authoring A20). */}
    <p id="save-reason" className="min-h-4 text-xs text-muted-foreground">
      {why}
    </p>
  </>
);

/**
 * Publish from the palette too, so the keyboard reaches it with no walk to the header (N5;
 * interaction checklist 10); offered only while it may publish, and says why not otherwise.
 */
const publishAction = (
  next: number,
  why: string | null,
  held: (boolean | undefined)[],
  run: () => void,
) => ({
  id: "publish",
  label: `Publish version ${next}`,
  kind: "command" as const,
  enabled: why === null && !held.some(Boolean),
  ...(why ? { disabledReason: why } : {}),
  run,
});

function Editor<K extends Kind>({
  crumbs,
  name,
  confirmation,
  draft,
  save,
  reason,
  disabled = false,
  onSave,
  onLeave,
  see,
  failure,
  adds,
  cards,
  findings,
  head,
  stack,
  rail,
  overlay,
  panel,
}: EditorProps<K>) {
  const focusOn = useFocusOn();
  const [discarding, setDiscarding] = useState(false);
  const newer =
    draft.newer === undefined
      ? null
      : `Version ${draft.newer} was published after the version you edited. Keep my changes to publish over it.`;
  const why = useSaveReason(reason ?? newer);
  const next = (draft.baseNumber ?? 0) + 1;
  const stale =
    save.error instanceof ApiError && save.error.refusal?.code === `${draft.kind}-changed`;
  const discard = {
    id: "discard",
    label: "Discard changes",
    run: () => setDiscarding(true),
  };
  const publish = publishAction(next, why, [disabled, save.isPending], onSave);
  useActions([
    ...inGroup(
      "Edit",
      (draft.changed ? [...adds, discard] : adds).map((a) => ({ ...a, kind: "focus" })),
    ),
    ...inGroup("Edit", [publish]),
    // The draft's own undo and redo, over the toasts' Undo, which on this page is the same (AU-2).
    ...inGroup("Edit", [
      ...(draft.undo
        ? [
            {
              id: "draft-undo",
              label: "Undo",
              key: UNDO_KEY,
              rank: 1,
              kind: "soft" as const,
              run: draft.undo,
            },
          ]
        : []),
      ...(draft.redo
        ? [
            {
              id: "draft-redo",
              label: "Redo",
              key: REDO_KEY,
              rank: 1,
              kind: "soft" as const,
              run: draft.redo,
            },
          ]
        : []),
    ]),
    ...inGroup(
      "Go to",
      cards.map((c) => ({
        id: `go-${c.id}`,
        label: `Go to ${c.label}`,
        kind: "focus",
        run: c.open,
      })),
    ),
  ]);
  return (
    <>
      <PageHeader
        crumbs={crumbs}
        actions={
          // Closer on a phone, so the count, Discard, and Publish fit 390 px beside the crumbs and
          // the palette's control with no sideways scroll (PH-2).
          <div className="flex items-center gap-2 max-md:gap-1">
            {/* First, so a change in its width moves nothing to its right (review S3). */}
            <ReportCount findings={findings} panel={panel} />
            {draft.changed && (
              <ConfirmDialog
                open={discarding && !save.isPending}
                onOpen={() => setDiscarding(true)}
                trigger={
                  <Button
                    id="discard-changes"
                    variant="ghost"
                    touch
                    aria-label="Discard changes"
                    disabled={save.isPending}
                  >
                    <span>
                      Discard<span className="max-md:hidden"> changes</span>
                    </span>
                  </Button>
                }
                title="Discard changes?"
                text={`Your changes to ${name} will be lost.`}
                action="Discard changes"
                onConfirm={onLeave}
                onCancel={() => setDiscarding(false)}
                finalFocus={() => document.getElementById("discard-changes")}
              />
            )}
            <SaveButton
              next={next}
              why={why}
              write={save}
              showError={false}
              disabled={disabled}
              onClick={onSave}
            />
          </div>
        }
      />
      {/* The scrolling columns, with what lies over their right side (`overlay`). */}
      <div className="md:relative md:flex md:min-h-0 md:flex-1 md:flex-col">
        <div
          className={`${columns} px-4 py-6 text-sm md:min-h-0 md:flex-1 md:overflow-y-auto md:px-8`}
        >
          <div className="flex max-w-3xl min-w-0 flex-col gap-6 xl:flex-1">
            <div className="flex flex-col gap-4">
              <div className="flex flex-col gap-1">
                <PageHeading id="editor-heading">{name}</PageHeading>
                <SaveNotes confirmation={confirmation} why={why} />
                {draft.restored && (
                  <p className="text-xs text-muted-foreground">
                    Restored from version {draft.restored.version_number}.
                  </p>
                )}
                <OtherDrafts kind={draft.kind} id={draft.id} />
                {draft.arrived && <ArrivedNotice arrived={draft.arrived} />}
                {draft.tooLong && (
                  <p className="text-xs text-muted-foreground">
                    This draft is too long to keep. Save it, or it is lost when you leave.
                  </p>
                )}
              </div>
              {save.error && !stale && (failure ?? <ErrorMessage error={save.error} />)}
              {draft.newer !== undefined && (
                <NewerNotice
                  base={draft.baseNumber}
                  newer={draft.newer}
                  see={see}
                  // After a newer version refused the save, the notice opens with focus on its keep.
                  refused={stale}
                  onKeep={() => {
                    draft.keep();
                    focusOn("editor-heading");
                  }}
                />
              )}
              {head}
            </div>
            {stack}
          </div>
          {rail}
        </div>
        {overlay}
      </div>
    </>
  );
}

/** A draft changed on another device while this one changed too: use that one, or keep this one. */
const ArrivedNotice = ({ arrived }: { arrived: { use: () => void; keepThis: () => void } }) => (
  <div role="status" className="flex flex-wrap items-center gap-x-3 gap-y-1 text-sm">
    <p>This draft changed on another device.</p>
    <Button variant="outline" size="sm" touch onClick={arrived.use}>
      Use that one
    </Button>
    <Button variant="ghost" size="sm" touch onClick={arrived.keepThis}>
      Keep this one
    </Button>
  </div>
);

/** Says the draft's version is no longer current, with Keep my changes and See version N. */
const NewerNotice = ({
  base,
  newer,
  see,
  refused,
  onKeep,
}: {
  base: number | undefined;
  newer: number;
  see: EditorProps<Kind>["see"];
  refused: boolean;
  onKeep: () => void;
}) => (
  <div role="status" className="flex flex-col gap-2">
    <p>
      Your changes are based on {base ? `version ${base}` : "no version"}; version {newer} is now
      current.
    </p>
    <p>Keep my changes publishes your draft over version {newer}.</p>
    <div className="flex flex-wrap items-center gap-3">
      <Button variant="outline" size="sm" touch autoFocus={refused} onClick={onKeep}>
        Keep my changes
      </Button>
      {see(newer, { className: cn(textLink, "text-foreground"), children: `See version ${newer}` })}
    </div>
  </div>
);

/**
 * Who else keeps an unsaved draft of the definition (AU-11), each "Avery Admin has an unsaved
 * draft, changed 2 hours ago.", as Linear and Notion say who else is editing, so no one edits over
 * it unknowing; read by a reader who may save its versions. Nothing while no one does.
 */
export function OtherDrafts({
  kind,
  id,
  enabled = true,
}: {
  kind: Kind;
  id: string;
  enabled?: boolean;
}) {
  const others = useQuery({ ...otherDrafts(kind, id), enabled }).data?.items ?? [];
  if (!others.length) return null;
  return (
    <ul className="flex flex-col text-xs text-muted-foreground">
      {others.map((d) => (
        <li key={d.actor_id}>
          <ActorName id={d.actor_id} /> has an unsaved draft, changed {formatAgo(d.updated_at)}.
        </li>
      ))}
    </ul>
  );
}

/**
 * The page's way into its editor, for a reader who may edit: the palette's `label` in `group`, and
 * a link in the header, which reads Continue editing while the reader keeps a draft of `kind` on
 * the server, else Edit, or for a policy, whose editor makes its next version, `label`.
 */
export function useEditEntry({
  editable,
  kind,
  id,
  group,
  label,
  link,
  open,
}: {
  editable: boolean;
  kind?: Kind;
  id: string;
  group: string;
  label: string;
  link: LinkRender;
  open: () => Promise<unknown>;
}) {
  const kept = useQuery({ ...keptDraftList(kind ?? "process", id), enabled: editable && !!kind });
  // The palette keeps its groups past a render; the open it runs is the latest.
  const opening = useRef(open);
  useLayoutEffect(() => {
    opening.current = open;
  });
  useActions(
    editable
      ? inGroup(group, [
          {
            id: label.toLowerCase().replaceAll(" ", "-"),
            label,
            run: async () => {
              await opening.current();
              focusShown(document.getElementById("editor-heading"));
            },
          },
        ])
      : [],
  );
  return (
    editable &&
    link({
      className: buttonVariants({ variant: "outline", touch: true }),
      // "Continue" alone on a phone, so the header's actions fit 390 px (the re-check's main bug 2);
      // its name says the whole of it.
      children: keepsDraft(kept.data?.items) ? (
        <>
          Continue<span className="max-md:sr-only"> editing</span>
        </>
      ) : kind && kind !== "policy" ? (
        "Edit"
      ) : (
        label
      ),
    })
  );
}
