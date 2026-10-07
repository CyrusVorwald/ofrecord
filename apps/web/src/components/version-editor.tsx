import { Button, buttonVariants } from "@ofrecord/ui/components/button";
import { cn } from "@ofrecord/ui/lib/utils";
import {
  type ComponentProps,
  cloneElement,
  type ReactElement,
  type ReactNode,
  useMemo,
  useRef,
  useState,
} from "react";
import { CommandButton } from "@/components/command-button";
import { NotHere } from "@/components/empty-states";
import { ErrorMessage } from "@/components/error-message";
import { InlineConfirm } from "@/components/inline-confirm";
import { type PaletteItem, usePaletteGroups } from "@/components/shell/command-palette";
import { type Crumb, PageHeader } from "@/components/shell/page-header";
import { ApiError } from "@/lib/api";
import { clearDraft, hasDraft, type Kind, type Kinds, loadDraft, storeDraft } from "@/lib/drafts";
import { focusShown, useFocusOn } from "@/lib/focus";
import { useOnline } from "@/lib/online";
import { sameDefinition } from "@/lib/process-draft";
import { mayRun, useSession } from "@/lib/session";
import type { Project } from "@/lib/tables";

type LinkElement = ReactElement<{ className?: string; children?: string }>;

/** The editor's columns: the stack, and beside it from 1280 px its rail. */
export const columns = "flex flex-col gap-6 xl:flex-row xl:items-start";

/**
 * The draft of what `id` names, kept as `kind`, edited from `base`, one of `versions`, whose value
 * `read` reads (null for none). `newer` is the number of the current version when it is not the
 * base and no save is under way; with nothing changed the draft simply moves onto it, and `keep`
 * bases the draft on it.
 */
export function useVersionDraft<K extends Kind>(
  kind: K,
  id: string,
  current: string | null,
  versions: { id: string; version_number: number }[],
  read: (versionId: string | null) => Kinds[K],
  save: { isPending: boolean; isSuccess: boolean; reset: () => void },
) {
  const session = useSession();
  const [stored] = useState(() => loadDraft(session, kind, id));
  const [base, setBase] = useState(stored ? stored.base_version_id : current);
  const [value, setValue] = useState(() => stored?.value ?? structuredClone(read(current)));
  const changed = !sameDefinition(value, read(base));
  const keepOn = (next: Kinds[K], on: string | null) =>
    storeDraft(session, kind, id, { base_version_id: on, value: next }, read(on));
  const change = (edit: (value: Kinds[K]) => Kinds[K]) => {
    const next = edit(value);
    keepOn(next, base);
    setValue(next);
  };
  const newer =
    base !== current && !save.isPending && !save.isSuccess
      ? versions.find((v) => v.id === current)
      : undefined;
  if (newer && !changed) {
    setBase(newer.id);
    setValue(structuredClone(read(newer.id)));
  }
  const keep = () => {
    if (!newer) return;
    setBase(newer.id);
    keepOn(value, newer.id);
    save.reset();
  };
  return {
    kind,
    value,
    base,
    baseNumber: versions.find((v) => v.id === base)?.version_number,
    newer: newer?.version_number,
    changed,
    change,
    keep,
    clear: () => clearDraft(session, kind, id),
  };
}

interface EditorProps<K extends Kind> {
  crumbs: Crumb[];
  name: string;
  refusal: string | null;
  back: LinkElement;
  confirmation: string;
  draft: ReturnType<typeof useVersionDraft<K>>;
  save: { isPending: boolean; error: Error | null };
  reason: string | null;
  disabled?: boolean;
  onSave: () => void;
  onLeave: () => void;
  /** The newer version's page, a link with no text. */
  see: (number: number) => LinkElement;
  /** What the save's problem shows in place of its message. */
  failure?: ReactNode;
  adds: PaletteItem[];
  cards: { id: string; label: string; open: () => void }[];
  head?: ReactNode;
  stack: ReactNode;
  rail: ReactNode;
}

/**
 * An editor of a definition's next version (docs/client-architecture.md, The process editor,
 * Forms): Discard changes and "Save as version N" in the header; the heading, the registry's
 * confirmation, and why Save is disabled; the discard confirmation, the save's problem, and the
 * newer version's notice over `head`, `stack`, and beside it `rail`; and the palette's `adds`,
 * Discard changes, and Go to each of `cards`. A reader with a `refusal` is told it, with `back`.
 */
export function VersionEditor<K extends Kind>(props: EditorProps<K>) {
  return props.refusal ? <EditRefusal {...props} refusal={props.refusal} /> : <Editor {...props} />;
}

/** An editor's page to a reader who may not save: the `refusal`, with the way `back` to `name`. */
export const EditRefusal = (props: {
  crumbs: Crumb[];
  name: string;
  refusal: string;
  back: LinkElement;
}) => (
  <>
    <PageHeader crumbs={props.crumbs} />
    <NotHere
      title={props.refusal}
      action={cloneElement(props.back, {
        // A long name wraps inside the screen; each size stays the least height.
        className: cn(
          buttonVariants({ variant: "outline", touch: true }),
          "h-auto min-h-8 max-w-full py-1 whitespace-normal break-words max-md:h-auto max-md:min-h-11",
        ),
        children: `Back to ${props.name}`,
      })}
    />
  </>
);

/**
 * Why the reader may not save the versions of `row`, a `what`, or null when they may: where it
 * lives, open, with the permission there or, for one of no project, across the organization.
 */
export function useSaveRefusal(
  project: Project,
  row: { project_id: string | null },
  what: "form" | "policy" | "process",
): string | null {
  const session = useSession();
  if (row.project_id && project.archived_at) return "This project is archived";
  return mayRun(session, `save-${what}-version`, row.project_id ?? undefined)
    ? null
    : `You cannot save a version of this ${what}`;
}

/** Why Save is disabled: `reason`, else offline. */
export const useSaveReason = (reason: string | null) => {
  const online = useOnline();
  return reason ?? (online ? null : "You are offline. Saving needs a connection.");
};

/** "Save as version N", on a phone "Save", described by the confirmation and, while it may not save, `why`. */
export const SaveButton = ({
  next,
  why,
  disabled,
  ...button
}: { next: number; why: string | null } & ComponentProps<typeof CommandButton>) => (
  <CommandButton
    {...button}
    disabled={why !== null || disabled}
    aria-label={button.pending ? undefined : `Save as version ${next}`}
    aria-describedby={why ? "save-confirmation save-reason" : "save-confirmation"}
    touch
  >
    <span>
      Save<span className="max-md:hidden"> as version {next}</span>
    </span>
  </CommandButton>
);

/** Under an editor's heading, the registry's `confirmation` and, while Save is disabled, `why`. */
export const SaveNotes = ({ confirmation, why }: { confirmation: string; why: string | null }) => (
  <>
    <p id="save-confirmation" className="text-xs text-muted-foreground">
      {confirmation}
    </p>
    {why && (
      <p id="save-reason" className="text-xs text-muted-foreground">
        {why}
      </p>
    )}
  </>
);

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
  head,
  stack,
  rail,
}: EditorProps<K>) {
  const focusOn = useFocusOn();
  const [discarding, setDiscarding] = useState(false);
  const why = useSaveReason(reason);
  const next = (draft.baseNumber ?? 0) + 1;
  const stale =
    save.error instanceof ApiError && save.error.refusal?.code === `${draft.kind}-changed`;
  const discard = {
    value: "discard",
    label: "Discard changes",
    run: () => {
      setDiscarding(true);
      focusOn("discard-cancel");
    },
  };
  usePaletteGroups([
    { value: "Edit", items: draft.changed ? [...adds, discard] : adds },
    {
      value: "Go to",
      items: cards.map((c) => ({ value: `go-${c.id}`, label: `Go to ${c.label}`, run: c.open })),
    },
  ]);
  return (
    <>
      <PageHeader
        crumbs={crumbs}
        actions={
          <>
            {draft.changed && (
              <Button
                id="discard-changes"
                variant="ghost"
                touch
                aria-expanded={discarding}
                aria-label="Discard changes"
                disabled={save.isPending}
                onClick={() => setDiscarding(true)}
              >
                <span>
                  Discard<span className="max-md:hidden"> changes</span>
                </span>
              </Button>
            )}
            <SaveButton
              next={next}
              why={why}
              pending={save.isPending}
              disabled={disabled || draft.newer !== undefined}
              onClick={onSave}
            />
          </>
        }
      />
      <div
        className={`${columns} px-4 py-6 text-sm md:min-h-0 md:flex-1 md:overflow-y-auto md:px-8`}
      >
        <div className="flex max-w-3xl min-w-0 flex-col gap-6 xl:flex-1">
          <div className="flex flex-col gap-4">
            <div className="flex flex-col gap-1">
              <h1
                id="editor-heading"
                tabIndex={-1}
                className="min-w-0 text-xl font-semibold tracking-tight break-words outline-none"
              >
                {name}
              </h1>
              <SaveNotes confirmation={confirmation} why={why} />
            </div>
            {discarding && !save.isPending && (
              <InlineConfirm
                text={`Discard your changes to ${name}.`}
                action="Discard changes"
                cancelId="discard-cancel"
                onConfirm={onLeave}
                onCancel={() => {
                  setDiscarding(false);
                  focusOn("discard-changes");
                }}
              />
            )}
            {save.error && !stale && (failure ?? <ErrorMessage error={save.error} />)}
            {draft.newer !== undefined && (
              <NewerNotice
                base={draft.baseNumber}
                newer={draft.newer}
                see={see(draft.newer)}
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
    </>
  );
}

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
  see: LinkElement;
  refused: boolean;
  onKeep: () => void;
}) => (
  <div role="status" className="flex flex-col gap-2">
    <p>
      Your changes are based on {base ? `version ${base}` : "no version"}; version {newer} is now
      current.
    </p>
    <p>Keep my changes saves your draft over version {newer}.</p>
    <div className="flex flex-wrap items-center gap-3">
      <Button variant="outline" size="sm" touch autoFocus={refused} onClick={onKeep}>
        Keep my changes
      </Button>
      {cloneElement(see, {
        className: "text-foreground underline underline-offset-4 max-md:py-3",
        children: `See version ${newer}`,
      })}
    </div>
  </div>
);

/**
 * The page's way into its editor, for a reader who may edit: the palette's `label` in `group`, and
 * a link in the header, which reads Edit, or Continue editing while a draft of `kind` is kept, or
 * for a definition with no draft, `label`.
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
  link: LinkElement;
  open: () => Promise<unknown>;
}) {
  const session = useSession();
  // The palette keeps its groups past a render; the open it runs is the latest.
  const opening = useRef(open);
  opening.current = open;
  usePaletteGroups(
    useMemo(
      () =>
        editable
          ? [
              {
                value: group,
                items: [
                  {
                    value: label.toLowerCase().replaceAll(" ", "-"),
                    label,
                    run: async () => {
                      await opening.current();
                      focusShown(document.getElementById("editor-heading"));
                    },
                  },
                ],
              },
            ]
          : [],
      [editable, group, label],
    ),
  );
  return (
    editable &&
    cloneElement(link, {
      className: buttonVariants({ variant: "outline", touch: true }),
      children: !kind ? label : hasDraft(session, kind, id) ? "Continue editing" : "Edit",
    })
  );
}
