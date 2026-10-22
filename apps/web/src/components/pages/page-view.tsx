import type { Finding, PageDoc } from "@ofrecord/schemas";
import { pageChanges } from "@ofrecord/schemas/page-text";
import { Button } from "@ofrecord/ui/components/button";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuTrigger,
} from "@ofrecord/ui/components/dropdown-menu";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { Link, useParams } from "@tanstack/react-router";
import { CheckIcon } from "lucide-react";
import { type RefObject, useRef, useState } from "react";
import { ActorName } from "@/components/actor-name";
import { PageSelectionActions } from "@/components/assistant/page-selection";
import { requirementSearch } from "@/components/case/requirement-detail";
import { Section } from "@/components/section";
import { ApiError, apiFetch } from "@/lib/api";
import { useCaseDetail } from "@/lib/case";
import { useCommand } from "@/lib/command";
import { keys } from "@/lib/keys";
import { type PageDetail, pageKindLabels, pageOptions, textHashOf } from "@/lib/pages";
import { mayRun, useSession } from "@/lib/session";
import { PageChanges } from "./page-changes";
import { PageEditor, type PageEditorHandle } from "./page-editor";
import { PageHistory } from "./page-history";
import { UnlinkedMentions } from "./unlinked-mentions";
import { usePageWriting, type Writing } from "./use-page-writing";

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

/** Freeze, as the server decides it: "Freezing" until it answers, its findings when it refuses. */
type Freezing =
  | { state: "idle" }
  | { state: "freezing" }
  | { state: "refused"; findings: Finding[] };

/**
 * Freeze (ADR 0016, section 5), never optimistic: unsaved text is saved first, then the head the
 * page shows is sent with its text's hash, and the page reads "Freezing" until the server answers.
 * A refusal marks each reference it names in the text and lists why.
 */
function useFreeze(
  at: OnPage,
  editor: RefObject<PageEditorHandle | null>,
  writing: ReturnType<typeof usePageWriting>,
) {
  const [freezing, setFreezing] = useState<Freezing>({ state: "idle" });
  const queryClient = useQueryClient();
  const refused = (error: unknown) => {
    if (error instanceof ApiError && error.report) {
      editor.current?.flag(error.report.findings.flatMap((f) => f.referenceIds ?? []));
      return setFreezing({ state: "refused", findings: error.report.findings });
    }
    void queryClient.invalidateQueries({ queryKey: keys.page(at.case_id, at.page_id) });
    const message = error instanceof Error ? error.message : "The page could not be frozen.";
    setFreezing({ state: "refused", findings: [{ code: "failed", level: "blocking", message }] });
  };
  const freeze = async () => {
    if (writing.isDirty()) await writing.save();
    const head = queryClient.getQueryData<PageDetail>(keys.page(at.case_id, at.page_id))?.head;
    if (!head) return;
    setFreezing({ state: "freezing" });
    editor.current?.flag([]);
    try {
      const frozen = await apiFetch("freeze-page", {
        ...at,
        revision_id: head.id,
        text_hash: await textHashOf(head.content),
      });
      writing.answered(frozen.page);
      setFreezing({ state: "idle" });
    } catch (error) {
      refused(error);
    }
  };
  return { freezing, freeze };
}

/**
 * One page of a case (docs/client-architecture.md, Pages and references): its kind and title, where
 * it stands, the editor, the suggestions waiting for its writer, and its history at the side; Freeze
 * in its row of actions, never showing a Version before the server answers.
 */
export function PageView({ at }: { at: OnPage }) {
  const page = useQuery(pageOptions(at, at.page_id)).data;
  return page ? <Loaded at={at} page={page} /> : null;
}

function Loaded({ at, page }: { at: OnPage; page: PageDetail }) {
  const session = useSession();
  const editor = useRef<PageEditorHandle>(null);
  const [history, setHistory] = useState(false);
  const [edits, setEdits] = useState(0);
  const mayWrite = mayRun(session, "save-page-revision", at.project_id);
  const writing = usePageWriting(at, page, session.actor.id, editor);
  const { freezing, freeze } = useFreeze(at, editor, writing);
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
                <FreezeButton page={page} freezing={freezing} onFreeze={() => void freeze()} />
              )}
              {mayWrite && <AddToRequirement at={at} page={page} />}
              {mayWrite && page.head && (
                <PageSelectionActions
                  at={at}
                  selected={() => editor.current?.cursorBlock() ?? null}
                  beforeAsk={async () => {
                    if (writing.isDirty()) await writing.save();
                  }}
                  onAnswered={refresh}
                />
              )}
            </span>
          </div>
          {freezing.state === "refused" && <FreezeFindings findings={freezing.findings} />}
          {writing.writing.state === "replaced" && (
            <Replaced
              mine={writing.writing.mine}
              head={page.head?.content ?? null}
              onPutBack={writing.putBack}
            />
          )}
          {page.head && (
            <PageEditor
              at={at}
              ref={editor}
              initial={page.head.content}
              label={page.title}
              editable={mayWrite}
              onChange={(doc) => {
                writing.changed(doc);
                setEdits((n) => n + 1);
              }}
              onBlur={() => void writing.save()}
            />
          )}
          <UnlinkedMentions
            at={at}
            source={editor}
            edits={edits + (page.head_number ?? 0)}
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
  const words = writing.state === "failed" ? writing.message : writingWords[writing.state];
  const frozen = page.frozen_version_number;
  return (
    <>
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

function FreezeButton({
  page,
  freezing,
  onFreeze,
}: {
  page: PageDetail;
  freezing: Freezing;
  onFreeze: () => void;
}) {
  return (
    <Button
      touch
      size="sm"
      variant="outline"
      disabled={freezing.state === "freezing" || !page.head}
      onClick={onFreeze}
    >
      {freezing.state === "freezing" ? "Freezing…" : "Freeze"}
    </Button>
  );
}

/** Why Freeze was refused, each finding at its reference, which the editor marks in the text. */
function FreezeFindings({ findings }: { findings: Finding[] }) {
  return (
    <div
      role="alert"
      className="flex flex-col gap-1 rounded-md border border-destructive/40 px-3 py-2 text-sm"
    >
      <p className="font-medium">The page was not frozen.</p>
      <ul className="flex flex-col gap-0.5 text-muted-foreground">
        {findings.map((f) => (
          <li key={`${f.code}-${(f.referenceIds ?? []).join()}`}>{f.message}</li>
        ))}
      </ul>
    </div>
  );
}

/** A save turned back by a newer head: the newer text shows, and the reader's change goes back on request. */
function Replaced({
  mine,
  head,
  onPutBack,
}: {
  mine: PageDoc;
  head: PageDoc | null;
  onPutBack: (doc: PageDoc) => void;
}) {
  return (
    <div role="status" className="flex flex-col gap-2 rounded-md border px-3 py-2 text-sm">
      <p>Someone saved this page while you wrote, so your change was not saved. This is theirs.</p>
      <PageChanges changes={pageChanges(head, mine)} />
      <Button
        touch
        size="sm"
        variant="outline"
        className="self-start"
        onClick={() => onPutBack(mine)}
      >
        Put my change back
      </Button>
    </div>
  );
}

/** The suggestions waiting for the writer, each accepted or discarded in place, as Drafts are sent. */
function Suggestions({ at, page, onDone }: { at: OnPage; page: PageDetail; onDone: () => void }) {
  const detail = useCaseDetail(at.project_id, at.case_id);
  const [error, setError] = useState<string | null>(null);
  const act = async (s: PageDetail["suggestions"][number], send: boolean) => {
    setError(null);
    try {
      if (send)
        await apiFetch("send-draft", {
          draft_id: s.draft_id,
          input: { ...at, base_revision_id: s.base_revision_id, content: s.content },
          base_version: detail.case.version,
        });
      else await apiFetch("discard-draft", { draft_id: s.draft_id });
      onDone();
    } catch (e) {
      setError(e instanceof Error ? e.message : "That did not work.");
    }
  };
  return (
    <Section title="Suggestions">
      <ul className="flex flex-col gap-4">
        {page.suggestions.map((s) => (
          <li key={s.draft_id} className="flex flex-col gap-2 rounded-md border px-3 py-2">
            <p className="text-sm">
              <ActorName id={s.suggested_by_actor_id} /> suggested a change
            </p>
            <PageChanges changes={s.changes} />
            <div className="flex gap-2">
              <Button touch size="sm" onClick={() => void act(s, true)}>
                Accept
              </Button>
              <Button touch size="sm" variant="ghost" onClick={() => void act(s, false)}>
                Discard
              </Button>
            </div>
          </li>
        ))}
      </ul>
      {error && (
        <p role="alert" className="text-sm text-destructive">
          {error}
        </p>
      )}
    </Section>
  );
}

/**
 * A state, not an act: a muted mark that the frozen page is Evidence, linking to the requirement it
 * was added to, where one is named (CP-9).
 */
function AddedAsEvidence({
  caseId,
  requirementId,
}: {
  caseId: string;
  requirementId: string | null;
}) {
  const { projectSlug } = useParams({ strict: false }) as { projectSlug?: string };
  const label = (
    <>
      <CheckIcon aria-hidden className="size-4 text-success" />
      Added as evidence
    </>
  );
  const quiet = "inline-flex items-center gap-1.5 self-center text-sm text-muted-foreground";
  if (!requirementId || !projectSlug) return <span className={quiet}>{label}</span>;
  return (
    <Link
      to="/projects/$projectSlug/cases/$caseId"
      params={{ projectSlug, caseId }}
      search={requirementSearch(requirementId)({})}
      className={`${quiet} rounded-sm underline-offset-4 outline-none hover:text-foreground hover:underline focus-visible:ring-3 focus-visible:ring-ring/50`}
    >
      {label}
    </Link>
  );
}

/** "Add to" a requirement: the frozen Version as Evidence, by `add-evidence`, a command. */
function AddToRequirement({ at, page }: { at: OnPage; page: PageDetail }) {
  const detail = useCaseDetail(at.project_id, at.case_id);
  const add = useCommand("add-evidence", { projectId: at.project_id, caseId: at.case_id });
  const versionId = page.frozen_version_id;
  if (!versionId || !frozenHere(page)) return null;
  const added = detail.evidence.find((e) => e.document_version_id === versionId);
  if (added) return <AddedAsEvidence caseId={at.case_id} requirementId={added.requirement_id} />;
  const open = detail.evaluation.requirements.filter((r) => r.status === "open");
  return (
    <DropdownMenu>
      <DropdownMenuTrigger render={<Button touch size="sm" disabled={add.isPending} />}>
        {add.isPending ? "Adding…" : "Add to"}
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
          The case, toward no requirement
        </DropdownMenuItem>
      </DropdownMenuContent>
    </DropdownMenu>
  );
}
