import type { BlockNode, Finding, PageDoc } from "@ofrecord/schemas";
import { pageChanges, renderPageText } from "@ofrecord/schemas/page-text";
import { Button } from "@ofrecord/ui/components/button";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuTrigger,
} from "@ofrecord/ui/components/dropdown-menu";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { useNavigate, useParams } from "@tanstack/react-router";
import { type RefObject, useCallback, useRef, useState } from "react";
import { ActorName } from "@/components/actor-name";
import { PageSelectionActions } from "@/components/assistant/page-selection";
import { CommandButton } from "@/components/command-button";
import { ErrorLines, ErrorMessage, Pending } from "@/components/error-message";
import { Section } from "@/components/section";
import { useDiscardDraft } from "@/lib/act-drafts";
import { ApiError } from "@/lib/api";
import { useCaseDetail } from "@/lib/case";
import { useCommand } from "@/lib/command";
import { keys } from "@/lib/keys";
import { bothChanged } from "@/lib/page-doc";
import {
  type PageDetail,
  pageKindLabels,
  pageOptions,
  revisionOptions,
  textHashOf,
} from "@/lib/pages";
import { mayRun, useSession } from "@/lib/session";
import { useWrite } from "@/lib/writes";
import { PageChanges } from "./page-changes";
import { PageEditor, type PageEditorHandle } from "./page-editor";
import { PageHistory } from "./page-history";
import { type MentionBlock, UnlinkedMentions } from "./unlinked-mentions";
import { type Clash, usePageWriting, type Writing } from "./use-page-writing";

interface OnPage {
  project_id: string;
  case_id: string;
  page_id: string;
}

/** The words the page shows for where the reader's edits stand, quiet while all is saved. */
const writingWords: Record<Writing["state"], string | null> = {
  saved: null,
  waiting: "Not saved yet",
  saving: "Saving…",
  suggesting: "Your change will be a suggestion",
  suggested: "Suggestion sent",
  replaced: null,
  failed: null,
};

/**
 * Freeze (ADR 0016, section 5), never optimistic: one press saves what waits, stops when that save
 * does not land (the page already says why), and then sends the head that save answered with its
 * text's hash, never the head read afterwards; the button reads "Sending" from the press through
 * both. A refusal with findings marks each reference it names in the text.
 */
function useFreeze(
  at: OnPage,
  editor: RefObject<PageEditorHandle | null>,
  writing: ReturnType<typeof usePageWriting>,
) {
  // Refused for anything but its findings, the page is read again, as it may have moved on.
  const send = useWrite("freeze-page", { invalidates: [] });
  const queryClient = useQueryClient();
  return useMutation({
    networkMode: "always",
    mutationFn: async () => {
      const head = await writing.save();
      if (!head) return null;
      editor.current?.flag([]);
      return send.mutateAsync({
        ...at,
        revision_id: head.id,
        text_hash: await textHashOf(head.content),
      });
    },
    onSuccess: (frozen) => {
      if (frozen) writing.answered(frozen.page);
    },
    onError: (error) => {
      if (error instanceof ApiError && error.report)
        editor.current?.flag(error.report.findings.flatMap((f) => f.referenceIds ?? []));
      else void queryClient.invalidateQueries({ queryKey: keys.page(at.case_id, at.page_id) });
    },
  });
}

/**
 * One page of a case (docs/client/pages.md, Pages and references): its kind and title, where
 * it stands, the editor, the suggestions waiting for its writer, and its history at the side; Freeze
 * in its row of actions, never showing a Version before the server answers.
 */
export function PageView({ at }: { at: OnPage }) {
  const page = useQuery(pageOptions(at, at.page_id)).data;
  return page ? <Loaded at={at} page={page} /> : null;
}

/**
 * Opens the page again from its route, for a toast that outlives the view (web-11b's late save):
 * it holds the router's `navigate` and the ids, not the component. None where no route names the
 * project, so the toast keeps its words alone.
 */
function useOpenPage(at: OnPage): (() => void) | undefined {
  const { projectSlug } = useParams({ strict: false });
  const navigate = useNavigate();
  const open = useCallback(() => {
    if (!projectSlug) return;
    void navigate({
      to: "/projects/$projectSlug/cases/$caseId/pages/$pageId",
      params: { projectSlug, caseId: at.case_id, pageId: at.page_id },
    });
  }, [navigate, projectSlug, at.case_id, at.page_id]);
  return projectSlug ? open : undefined;
}

function Loaded({ at, page }: { at: OnPage; page: PageDetail }) {
  const session = useSession();
  const editor = useRef<PageEditorHandle>(null);
  const [history, setHistory] = useState(false);
  const [blocks, setBlocks] = useState<MentionBlock[]>([]);
  const readBlocks = () => setBlocks(editor.current?.mentionBlocks() ?? []);
  const mayWrite = mayRun(session, "save-page-revision", at.project_id);
  const open = useOpenPage(at);
  const writing = usePageWriting(at, page, session.actor.id, editor, open);
  const freeze = useFreeze(at, editor, writing);
  const queryClient = useQueryClient();
  const refresh = () =>
    void queryClient.invalidateQueries({ queryKey: keys.page(at.case_id, at.page_id) });
  return (
    <div className="flex flex-col md:min-h-0 md:flex-1 xl:flex-row xl:overflow-hidden">
      <div className="flex min-w-0 flex-col xl:flex-1 xl:overflow-y-auto">
        <div className="flex max-w-3xl flex-col gap-6 px-4 py-6 md:px-8">
          <div className="flex flex-col gap-1">
            <p className="text-sm text-muted-foreground">{pageKindLabels[page.kind]}</p>
            <h1 className="text-xl font-semibold tracking-tight text-balance wrap-anywhere">
              {page.title}
            </h1>
          </div>
          <div className="flex flex-wrap items-center gap-x-3 gap-y-2 text-sm text-muted-foreground">
            <Standing page={page} writing={writing.writing} heldByOther={writing.heldByOther} />
            <span className="ml-auto flex flex-wrap gap-2">
              {writing.writing.state === "suggesting" && (
                <>
                  <Button touch size="sm" variant="ghost" onClick={writing.discard}>
                    Discard
                  </Button>
                  <Button touch size="sm" onClick={() => void writing.suggest()}>
                    Suggest change
                  </Button>
                </>
              )}
              <Button
                touch
                size="sm"
                variant="ghost"
                aria-pressed={history}
                onClick={() => setHistory(!history)}
              >
                History
              </Button>
              {mayWrite && !writing.heldByOther && !frozenHere(page) && (
                <CommandButton
                  touch
                  size="sm"
                  variant="outline"
                  write={freeze}
                  showError={false}
                  disabled={!page.head}
                  onClick={() => freeze.mutate()}
                >
                  Freeze
                </CommandButton>
              )}
              {mayWrite && <AddToRequirement at={at} page={page} />}
              {mayWrite && page.head && (
                <PageSelectionActions
                  at={at}
                  selected={() => editor.current?.cursorBlock() ?? null}
                  beforeAsk={async () => (await writing.save()) !== null}
                  onAnswered={refresh}
                />
              )}
            </span>
          </div>
          {freeze.error && <FreezeRefusal error={freeze.error} />}
          <TurnedBack at={at} page={page} writing={writing} />
          {page.head && (
            <PageEditor
              at={at}
              ref={editor}
              initial={writing.opening ?? page.head.content}
              label={page.title}
              editable={mayWrite && !writing.puttingBack.isPending}
              onChange={(doc) => {
                writing.changed(doc);
                readBlocks();
              }}
              onDocSet={readBlocks}
              onBlur={() => void writing.save()}
            />
          )}
          <UnlinkedMentions
            at={at}
            source={editor}
            blocks={blocks}
            enabled={mayWrite && !writing.heldByOther}
          />
          {page.suggestions.length > 0 && <Suggestions at={at} page={page} onDone={refresh} />}
        </div>
      </div>
      {history && (
        <div className="border-t px-4 py-6 md:px-8 xl:w-96 xl:overflow-y-auto xl:border-t-0 xl:border-l xl:px-6">
          <PageHistory
            at={at}
            pageId={page.id}
            headId={page.head?.id ?? null}
            mayRestore={mayWrite && !writing.heldByOther}
            restoring={writing.restoring}
            onRestore={(id) => void writing.restore(id)}
          />
        </div>
      )}
    </div>
  );
}

/** Whether the head is the revision last frozen. */
const frozenHere = (page: PageDetail) =>
  page.frozen_revision_id !== null && page.frozen_revision_id === page.head?.id;

/** Who is editing, where the reader's edits stand, and the Version the page was frozen into. */
function Standing({
  page,
  writing,
  heldByOther,
}: {
  page: PageDetail;
  writing: Writing;
  heldByOther: boolean;
}) {
  const words = writingWords[writing.state];
  const frozen = page.frozen_version_number;
  return (
    <>
      {writing.state === "failed" && (
        <div role="alert" className="flex basis-full flex-col gap-0.5 text-sm">
          <p className="text-destructive">{writing.what}</p>
          <ErrorLines error={writing.error} />
        </div>
      )}
      {heldByOther && page.writer_actor_id && (
        <span>
          <ActorName id={page.writer_actor_id} /> is editing
        </span>
      )}
      {words && <span aria-live="polite">{words}</span>}
      {frozen !== null && (
        <span>
          {frozenHere(page) ? `Frozen as version ${frozen}` : `Changed since version ${frozen}`}
        </span>
      )}
    </>
  );
}

/** Why Freeze was refused: its findings, or the server's sentence with its reference. */
function FreezeRefusal({ error }: { error: Error }) {
  return error instanceof ApiError && error.report ? (
    <FreezeFindings findings={error.report.findings} />
  ) : (
    <ErrorMessage error={error} />
  );
}

/** Why Freeze was refused, each finding at its reference, which the editor marks in the text. */
function FreezeFindings({ findings }: { findings: Pick<Finding, "message" | "referenceIds">[] }) {
  return (
    <div
      role="alert"
      className="flex flex-col gap-1 rounded-md border border-destructive/40 px-3 py-2 text-sm"
    >
      <p className="font-medium">The page was not frozen.</p>
      <ul className="flex flex-col gap-0.5 text-muted-foreground">
        {findings.map((f) => (
          <li key={`${f.message}-${(f.referenceIds ?? []).join()}`}>{f.message}</li>
        ))}
      </ul>
    </div>
  );
}

/** A save turned back by a newer head, and a put-back refused where both changed one part. */
function TurnedBack({
  at,
  page,
  writing,
}: {
  at: OnPage;
  page: PageDetail;
  writing: ReturnType<typeof usePageWriting>;
}) {
  return (
    <>
      {writing.writing.state === "replaced" && (
        <Replaced
          mine={writing.writing.mine}
          held={writing.writing.held === true}
          head={page.head?.content ?? null}
          putting={writing.puttingBack}
          onPutBack={writing.putBack}
        />
      )}
      {writing.clash && page.head && (
        <ClashNotice
          at={at}
          clash={writing.clash}
          head={page.head.content}
          putting={writing.puttingBack}
          onRest={writing.putBackRest}
          onMine={writing.takeMine}
          onDone={writing.closeClash}
        />
      )}
    </>
  );
}

/**
 * A save turned back by a newer head, or because someone else was writing: the page as it is now
 * shows, and the reader's change goes back on request.
 */
function Replaced({
  mine,
  held,
  head,
  putting,
  onPutBack,
}: {
  mine: PageDoc;
  /** Turned back because someone else held the writer's place, not for a newer save. */
  held: boolean;
  head: PageDoc | null;
  putting: { isPending: boolean };
  onPutBack: () => void;
}) {
  return (
    <div role="status" className="flex flex-col gap-2 rounded-md border px-3 py-2 text-sm">
      <p>
        {held
          ? "Someone else was writing this page, so your change was not saved. This is the page now."
          : "Someone saved this page while you wrote, so your change was not saved. This is theirs."}
      </p>
      <PageChanges changes={pageChanges(head, mine)} />
      <CommandButton
        touch
        size="sm"
        variant="outline"
        className="self-start"
        write={putting}
        onClick={onPutBack}
      >
        Put my change back
      </CommandButton>
    </div>
  );
}

/** A block's text as the reader reads it, or that it was removed. */
const blockText = (block: BlockNode | undefined) =>
  block ? renderPageText({ type: "doc", content: [block] }) : "Removed";

/**
 * A put-back refused because both changed one part: the server's sentence, each such part as it is
 * now and as the reader had it, read against the revision the change was written on. Put back the
 * rest merges the others; Use mine takes the reader's version of one part, before or after.
 */
function ClashNotice({
  at,
  clash,
  head,
  putting,
  onRest,
  onMine,
  onDone,
}: {
  at: OnPage;
  clash: Clash;
  head: PageDoc;
  putting: { isPending: boolean };
  onRest: (conflicts: string[]) => void;
  onMine: (blockId: string) => void;
  onDone: () => void;
}) {
  const base = useQuery(revisionOptions(at, at.page_id, clash.base));
  const [taken, setTaken] = useState<string[]>([]);
  const both = base.data ? bothChanged(base.data.content, head, clash.mine) : [];
  return (
    <div role="status" className="flex flex-col gap-2 rounded-md border px-3 py-2 text-sm">
      {clash.rest ? (
        <p>The rest of your change is back. Where you both changed a part, theirs shows.</p>
      ) : (
        <ErrorMessage error={clash.error} />
      )}
      {base.data ? (
        <ul className="flex flex-col gap-2">
          {both
            .filter((b) => !taken.includes(b.id))
            .map((b) => (
              <li key={b.id} className="flex flex-col gap-1 border-t pt-2">
                <p className="text-xs text-muted-foreground">Now</p>
                <p className="wrap-anywhere whitespace-pre-wrap">{blockText(b.head)}</p>
                <p className="text-xs text-muted-foreground">Yours</p>
                <p className="wrap-anywhere whitespace-pre-wrap">{blockText(b.mine)}</p>
                <Button
                  touch
                  size="sm"
                  variant="outline"
                  className="self-start"
                  disabled={putting.isPending}
                  onClick={() => {
                    setTaken((was) => [...was, b.id]);
                    onMine(b.id);
                  }}
                >
                  Use mine
                </Button>
              </li>
            ))}
        </ul>
      ) : (
        <Pending error={base.error} what="parts you both changed" />
      )}
      {clash.rest ? (
        <Button touch size="sm" variant="outline" className="self-start" onClick={onDone}>
          Done
        </Button>
      ) : (
        <CommandButton
          touch
          size="sm"
          variant="outline"
          className="self-start"
          write={putting}
          disabled={!base.data}
          onClick={() => onRest(both.map((b) => b.id))}
        >
          Put back the rest
        </CommandButton>
      )}
    </div>
  );
}

/** The suggestions waiting for the writer, each accepted or discarded in place, as Drafts are sent. */
function Suggestions({ at, page, onDone }: { at: OnPage; page: PageDetail; onDone: () => void }) {
  return (
    <Section title="Suggestions">
      <ul className="flex flex-col gap-4">
        {page.suggestions.map((s) => (
          <SuggestionRow key={s.draft_id} at={at} suggestion={s} onDone={onDone} />
        ))}
      </ul>
    </Section>
  );
}

/**
 * One suggestion: Accept sends its Draft, as a Draft's own page sends one; Discard is done at once
 * with Undo in a toast, as every Draft's is (`useDiscardDraft`). Each reads "Sending" while out, the
 * other waits meanwhile, and a refusal shows under this suggestion alone.
 */
function SuggestionRow({
  at,
  suggestion: s,
  onDone,
}: {
  at: OnPage;
  suggestion: PageDetail["suggestions"][number];
  onDone: () => void;
}) {
  const detail = useCaseDetail(at.project_id, at.case_id);
  const pageKey = keys.page(at.case_id, at.page_id);
  const accept = useWrite("send-draft", { invalidates: [pageKey] });
  const discard = useDiscardDraft(s.draft_id, {
    invalidates: [pageKey],
    title: "Discarded the suggestion",
  });
  const out = accept.isPending || discard.pending;
  const error = accept.error ?? discard.error;
  return (
    <li className="flex flex-col gap-2 rounded-md border px-3 py-2">
      <p className="text-sm">
        <ActorName id={s.suggested_by_actor_id} /> suggested a change
      </p>
      <PageChanges changes={s.changes} />
      <div className="flex gap-2">
        <CommandButton
          touch
          size="sm"
          write={accept}
          showError={false}
          disabled={out}
          onClick={() => {
            discard.reset();
            accept.mutate(
              {
                draft_id: s.draft_id,
                input: { ...at, base_revision_id: s.base_revision_id, content: s.content },
                base_version: detail.case.version,
              },
              { onSuccess: onDone },
            );
          }}
        >
          Accept
        </CommandButton>
        <CommandButton
          touch
          size="sm"
          variant="ghost"
          write={{ isPending: discard.pending }}
          showError={false}
          disabled={out}
          onClick={() => {
            accept.reset();
            discard.reset();
            discard.hold();
          }}
        >
          Discard
        </CommandButton>
      </div>
      {error && <ErrorMessage error={error} />}
    </li>
  );
}

/**
 * "Add to" a requirement: the frozen Version as Evidence, by `add-evidence`, a command, reading
 * "Sending" while out and its refusal said under the header's row.
 */
function AddToRequirement({ at, page }: { at: OnPage; page: PageDetail }) {
  const detail = useCaseDetail(at.project_id, at.case_id);
  const add = useCommand("add-evidence", { projectId: at.project_id, caseId: at.case_id });
  const versionId = page.frozen_version_id;
  if (!versionId || !frozenHere(page)) return null;
  if (detail.evidence.some((e) => e.document_version_id === versionId))
    return <span className="self-center">Added as evidence</span>;
  const open = detail.evaluation.requirements.filter((r) => r.status === "open");
  return (
    <>
      <DropdownMenu>
        <DropdownMenuTrigger
          render={<CommandButton touch size="sm" write={add} showError={false} />}
        >
          Add to
        </DropdownMenuTrigger>
        <DropdownMenuContent align="end" className="min-w-52">
          {open.map((r) => (
            <DropdownMenuItem
              key={r.id}
              onClick={() =>
                void add.send({
                  kind: "document",
                  document_version_id: versionId,
                  requirement_id: r.id,
                })
              }
            >
              {r.name}
            </DropdownMenuItem>
          ))}
          <DropdownMenuItem
            onClick={() => void add.send({ kind: "document", document_version_id: versionId })}
          >
            The case, toward no step
          </DropdownMenuItem>
        </DropdownMenuContent>
      </DropdownMenu>
      {add.error && (
        <div className="basis-full">
          <ErrorMessage error={add.error} />
        </div>
      )}
    </>
  );
}
