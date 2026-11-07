import type {
  CaseDetail,
  Check as CheckDef,
  FormSchema,
  Issue,
  ProcessDefinition,
} from "@ofrecord/schemas";
import { Button } from "@ofrecord/ui/components/button";
import { FieldGroup } from "@ofrecord/ui/components/field";
import { cn } from "@ofrecord/ui/lib/utils";
import { useForm } from "@tanstack/react-form";
import { Link } from "@tanstack/react-router";
import {
  type FormEvent,
  type ReactNode,
  useEffect,
  useEffectEvent,
  useId,
  useRef,
  useState,
} from "react";
import { CommandButton, OfflineNote } from "@/components/command-button";
import { ErrorMessage } from "@/components/error-message";
import { Check, useProblems } from "@/components/fields";
import { ValueControl } from "@/components/value-control";
import { useStickyBar } from "@/hooks/use-sticky-bar";
import { ApiError, valueChecksOrNothing } from "@/lib/api";
import { awaitsConfirmation } from "@/lib/case";
import { useCommand } from "@/lib/command";
import { focusShown } from "@/lib/focus";
import { useAnswer } from "@/lib/form-answer";
import { useHeldSubmit } from "@/lib/held";
import {
  comparedFields,
  fieldOfForm,
  fileReadFields,
  formValues,
  type SavedTo,
  submitsAtStart,
  useStartPreview,
} from "@/lib/intake";
import {
  confirmAsk,
  filesHold,
  filesToStart,
  type IntakeFile,
  type IntakeFiles,
  type KeptFile,
  type Offer,
  proposed,
  unconfirmed,
  useIntakeFiles,
} from "@/lib/intake-files";
import { arrival, keptIntake, keptText, tooLong } from "@/lib/kept-intake";
import { useLiveChecks } from "@/lib/live-checks";
import { useOnline } from "@/lib/online";
import { onSendKey, SEND_KEY, SendKeyHint } from "@/lib/send-keys";
import { say } from "@/lib/toasts";
import { UNSENT_DELAY_MS, useUnsentText } from "@/lib/unsent";
import { CheckList } from "./check-list";
import { type Chip, ChooseFiles, FILE_LIMITS, FileChips, FileSurface } from "./file-drop";
import { HeldChecks } from "./held-checks";

const OFFLINE = "You are offline. Starting a case needs a connection.";

type Sources = Record<string, { check_run_id: string }>;

/** With Create more, the case the last start made, and whom it went to (N1). */
type Made = { number: number; caseId: string; sent: string | null };

/** A file as its chip shows it in the form, its type proposed by the types `accepts` (EF-5). */
const chipOf =
  (accepts: IntakeFiles["accepts"]) =>
  (f: IntakeFile): Chip => ({
    key: f.key,
    name: f.name,
    rename: f.rename,
    size: f.size,
    status: f.status,
    progress: f.progress,
    problem: f.problem,
    type: f.type,
    proposed: proposed(f, accepts),
    sentence: f.sentence,
  });

/** What a start sends beyond its values: its files, `submit`, and where taken values came from. */
const startExtras = (
  files: ReturnType<typeof filesToStart>,
  submits: boolean,
  sources: Sources,
) => ({
  ...(files.length ? { files } : {}),
  ...(submits ? { submit: true } : {}),
  ...(Object.keys(sources).length ? { intake_sources: sources } : {}),
});

/**
 * A process's intake form, a new case's one Submit (wave 7; docs/client/starting-a-case.md, Starting a
 * case). Its files land anywhere on it, by drop, paste, or Choose files, each uploading as it lands
 * and shown as a chip with its type; a value a file's Check reads is offered under the field it
 * compares ("The quote says 1,050.00 USD · Use"), never filled. Submit (Cmd or Ctrl with Enter)
 * sends one `start-case` with the files and `submit`: the case starts, the files bind, and what
 * the starter is asked is submitted, all or nothing; a process that asks the starter nothing says
 * Start case. The server alone checks the values: each problem shows at its field until it is
 * edited. What was typed and the files are kept as the reader's draft on the server. Held by
 * TanStack Form, its values read from the fields as they change, as New record's are.
 */
export function IntakeForm({
  project,
  processId,
  schema,
  attributes = [],
  form: formSlug,
  checks = [],
  definition,
  offersCreateMore = false,
  layout = "page",
  onStarted,
}: {
  project: { id: string; slug?: string };
  processId: string;
  schema: FormSchema;
  /** The attributes of the process's object, which name the object a record field chooses from. */
  attributes?: readonly SavedTo[] | undefined;
  /** The form's slug, which its Checks are attached to. */
  form?: string | undefined;
  checks?: CheckDef[] | undefined;
  /** The process version's definition, which says whether a start submits and takes files. */
  definition?: ProcessDefinition | undefined;
  /** In a dialog: offers Create more, which keeps the form open and empties it after each start (EF-7). */
  offersCreateMore?: boolean;
  /** Where it is drawn, which its footer is held at the bottom of (S1). */
  layout?: "dialog" | "page";
  /** After a start, unless Create more is on; `sent` names whom the case went to. */
  onStarted: (detail: CaseDetail & { sent?: string | null | undefined }) => Promise<unknown>;
}) {
  const id = useId();
  const online = useOnline();
  const element = useRef<HTMLFormElement>(null);
  const submits = submitsAtStart(definition);
  const command = useCommand("start-case", { projectId: project.id });
  const { error } = command;
  // The browser's problems at once, the server's dry run's merged in as they arrive (owner, 24 October).
  const answer = useAnswer(error);
  const issues = answer instanceof ApiError ? (answer.issues ?? []) : [];
  const [round, setRound] = useState(0);
  const [more, setMore] = useState(false);
  const [made, setMade] = useState<Made | null>(null);
  const fieldId = (slug: string) => `${id}-${round}-${slug}`;
  // The fields edited since this answer, whose problems no longer show.
  const [edited, setEdited] = useState({ answer: error, slugs: new Set<string>() });
  const cleared = edited.answer === error ? edited.slugs : new Set<string>();
  const { problems } = useProblems(
    error,
    schema.fields.map((f) => [`intake_values.${f.slug}`, fieldId(f.slug)]),
  );
  const [started, setStarted] = useState(false);
  // The file a Submit found with its type still proposed, asked about at the files (minor 9).
  const [asked, setAsked] = useState<{ key: string } | null>(null);
  // Focus goes to the question once it shows, again on each Submit that asks (a new object).
  useEffect(() => {
    if (asked) focusShown(document.getElementById(`${id}-files-ask`));
  }, [asked, id]);
  const fields = schema.fields.map((f) => fieldOfForm(f, attributes));
  const kept = useKeptIntake(processId, fieldId);
  const files = useIntakeFiles({
    projectId: project.id,
    processId,
    form: formSlug ?? "",
    kept: kept.files,
    onKeep: kept.keepFiles,
  });
  const restoreFiles = useEffectEvent((arrived: KeptFile[]) => files.restore(arrived));
  useEffect(() => {
    if (kept.arrivedFiles) restoreFiles(kept.arrivedFiles);
  }, [kept.arrivedFiles]);
  const live = useLiveChecks({
    projectId: project.id,
    processId,
    form: formSlug ?? "",
    checks,
    fields: schema.fields.map((f) => f.slug),
  });
  const form = useForm({ defaultValues: { values: kept.values } });
  // A held Check goes once a field it reads changes or the list finds it clear.
  const held = useHeldSubmit(error, { holds: (h) => live.holds(h, command.sent) });
  const unshown = issues.filter(
    (i) => !schema.fields.some((f) => at(i, f.slug)) && !held.runOf(i, command.sent),
  );
  const valuesNow = () => formValues(fields, new FormData(element.current ?? undefined));
  const toStart = filesToStart(files.files);
  const body = () => ({
    process_id: processId,
    intake_values: valuesNow(),
    ...held.extra(),
    ...startExtras(toStart, submits, kept.sources),
  });
  const start = useStartPreview(project.id);
  // The dry run of the body a press now sends; what it refuses beyond a reason's field shows here.
  const shown = start.of(body());
  const dry = shown?.error;
  const unsaid = held.overriding ? held.beyond(dry, start.asked) : undefined;
  const stale = isStale(error);
  const waiting = filesHold(files.files);
  const busy = command.isPending || started;
  const watched = fileReadFields(definition);

  // On arrival and on each new round: a schema read again is a new object, and not an arrival.
  const first = schema.fields[0]?.slug;
  useEffect(
    () => focusShown(document.getElementById(`${id}-${round}-${first}`)),
    [id, first, round],
  );
  // A stale start's message stands in place of the list, which is asked for again, once a refusal.
  useAskAgainWhenStale(error, live, valuesNow);

  /**
   * Discard: the draft and its files go at once, a soft write, with Undo in a toast that brings
   * them back, as a soft delete is undone rather than confirmed (S9, FB-1).
   */
  const discard = () => {
    const was = { values: valuesNow(), sources: kept.sources, files: files.kept() };
    files.clear();
    form.reset({ values: {} });
    kept.clear();
    kept.reset();
    setRound((n) => n + 1);
    say("Draft discarded.", {
      action: {
        label: "Undo",
        run: () => {
          kept.restore(was);
          files.restore(was.files);
          setRound((n) => n + 1);
        },
      },
    });
  };

  /** After a start: closed and opened on the case, or, with Create more, emptied for the next. */
  const done = async (detail: CaseDetail & { sent?: string | null | undefined }) => {
    kept.clear();
    if (!more) {
      setStarted(true);
      await onStarted(detail);
      return;
    }
    files.clear();
    form.reset({ values: {} });
    kept.reset();
    setMade({ number: detail.case.number, caseId: detail.case.id, sent: detail.sent ?? null });
    setRound((n) => n + 1);
  };

  const submit = async (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    if (busy || waiting) return;
    const guess = unconfirmed(files.files, files.accepts)[0];
    if (guess) {
      setAsked({ key: guess.key });
      return;
    }
    const sent = body();
    // Past a held Check (tier 4), sent only once its confirmation shows; a press before asks.
    if (held.overriding && awaitsConfirmation(start.of(sent), () => start.ask(sent))) return;
    // The values checked against the form as the server stores them, refused at once with the
    // contract's problems, nothing sent but the dry run (owner, 24 October).
    // Without its checks (a chunk that cannot load), the form sends, and the server checks it.
    const checks = await valueChecksOrNothing();
    const problems = checks?.checkFormValues(schema, sent.intake_values, "intake_values").issues;
    const detail = await command.send(sent, problems ? { problems } : {});
    if (detail) await done(detail);
  };
  // A start's dry run is asked for on intent, so the line under Submit says whom it goes to.
  const intent = () => {
    live.ask(valuesNow());
    start.askSoon(body());
  };
  const sendByKeys = onSendKey(`${id}-send`);
  const change = (event: FormEvent<HTMLFormElement>) => {
    const { name } = event.target as HTMLInputElement;
    const slug = name.split(".")[0] ?? name;
    const now = valuesNow();
    form.setFieldValue("values", now);
    kept.keep(now, slug);
    live.onChange(now, slug);
    files.compare(now, kept.sources, watched);
    if (problems[`intake_values.${name}`] && !cleared.has(name))
      setEdited({ answer: error, slugs: new Set([...cleared, name]) });
  };
  /**
   * Takes the value a file's Check read into its field, recording where it came from (EF-3), then
   * puts focus in the next field still empty, or on Submit, so Use costs no second press (S3).
   */
  const use = (offer: Offer) => {
    const now = { ...valuesNow(), [offer.field]: offer.value };
    // Focus moves first, before the pressed Use goes, so the dialog never takes it back (S3).
    focusNextEmpty(nextEmpty(schema, offer.field, now), fieldId, `${id}-send`);
    kept.take(offer.field, offer.value, { check_run_id: offer.check_run_id });
    form.setFieldValue("values", now);
    files.compare(
      now,
      { ...kept.sources, [offer.field]: { check_run_id: offer.check_run_id } },
      watched,
    );
  };
  const compared = new Set(files.files.length ? comparedFields(definition) : []);

  const shownRefusal = refusalShown(answer, issues.length > 0, stale && !!live.list);
  return (
    // The browser's own checks would be a second copy of the server's rules.
    <form
      ref={element}
      noValidate
      onSubmit={submit}
      onKeyDown={sendByKeys}
      onChange={change}
      className="flex flex-col gap-6"
    >
      <FileSurface
        onFiles={files.add}
        disabled={!submits || files.full}
        className="flex flex-col gap-6"
      >
        <MadeLine made={made} projectSlug={project.slug} />
        <IntakeFields
          key={round}
          drawOf={kept.drawOf}
          schema={schema}
          attributes={attributes}
          values={kept.values}
          idOf={fieldId}
          problemOf={(slug) => (cleared.has(slug) ? undefined : problems[`intake_values.${slug}`])}
          notesOf={(slug) => [
            ...live.runsAt(slug).map((run) => run.requester_sentence ?? ""),
            ...fileNotes(files, slug),
          ]}
          busyOf={live.pendingAt}
          offerOf={(slug) =>
            compared.has(slug) ? (
              <OfferLine files={files} taken={!!kept.sources[slug]} slug={slug} onUse={use} />
            ) : undefined
          }
        />
        {submits && (
          <IntakeFilesSection
            id={`${id}-files-ask`}
            files={files}
            ask={missingAsk(shownRefusal) ?? askOf(files, asked)}
          />
        )}
      </FileSurface>
      <IntakeMessages
        id={id}
        error={missingAsk(shownRefusal) ? null : shownRefusal}
        issues={unshown}
        live={live}
        held={held}
        heldProblems={held.problemsOf([error, command.sent], [dry, start.asked])}
        kept={kept}
      />
      <IntakeFooter
        id={id}
        layout={layout}
        online={online}
        pending={busy}
        waiting={waiting}
        onIntent={intent}
        submits={submits}
        files={files}
        saved={kept.saved}
        onDiscard={discard}
        more={offersCreateMore ? { on: more, set: setMore } : null}
        confirmation={shown?.data?.confirmation}
        unsaid={unsaid}
      />
    </form>
  );
}

/** What a file's Check said of a field, but where it offers a value, which its line says once. */
function fileNotes(files: IntakeFiles, slug: string) {
  const offered = new Set(files.offers.map((o) => o.check_run_id));
  return files.runs.flatMap((run) => {
    const answer = run.check_snapshot.answer;
    const compares = answer.type === "value" ? answer.compare.with : undefined;
    const here = compares && "field" in compares && compares.field === slug;
    return here && run.requester_sentence && !offered.has(run.id) ? [run.requester_sentence] : [];
  });
}

/** An offer's line: what the file says, or, where the field holds another value, the concern. */
const offerText = (files: IntakeFiles, offer: Offer) =>
  (offer.differs
    ? files.runs.find((r) => r.id === offer.check_run_id)?.requester_sentence
    : undefined) ?? offer.sentence;

/**
 * What to add, where the start was refused for files missing: the refusal's own words for the
 * person ("Add the quote."), said at the files, never the step's "not ready for Submit" under the
 * fields (clarity critique, requester).
 */
const missingAsk = (refused: unknown) =>
  refused instanceof ApiError && refused.refusal?.code === "evidence-missing"
    ? refused.refusal.ask
    : undefined;

/**
 * The refusal said whole under the fields: what the server's dry run refused beside the fields'
 * problems (owner, 24 October), else a refusal that names no field, unless a stale start's list
 * stands in its place.
 */
function refusalShown(answer: unknown, atFields: boolean, listShown: boolean) {
  if (answer instanceof ApiError && answer.also) return answer.also;
  return answer && !atFields && !listShown ? answer : null;
}

const isStale = (error: unknown) =>
  error instanceof ApiError && error.refusal?.code === "check-stale";

/** A stale start's refusal asks for the list again, once a refusal, with the values typed now. */
function useAskAgainWhenStale(
  error: unknown,
  live: ReturnType<typeof useLiveChecks>,
  valuesNow: () => Record<string, unknown>,
) {
  const askedFor = useRef<unknown>(null);
  const read = useRef(valuesNow);
  read.current = valuesNow;
  const stale = isStale(error) ? error : null;
  useEffect(() => {
    if (!stale || askedFor.current === stale) return;
    askedFor.current = stale;
    live.ask(read.current(), { again: true });
  }, [stale, live]);
}

/** Focus in the field `next` names, else on Submit; neither is drawn again by a Use. */
const focusNextEmpty = (next: string | null, idOf: (slug: string) => string, send: string) =>
  focusShown(document.getElementById(next ? idOf(next) : send));

/** The first field after `after` that holds nothing, else the first before it; null when all hold. */
function nextEmpty(
  schema: FormSchema,
  after: string,
  values: Record<string, unknown>,
): string | null {
  const empty = (slug: string) => {
    const v = values[slug];
    return v === undefined || v === null || v === "" || (typeof v === "object" && !("amount" in v));
  };
  const at = schema.fields.findIndex((f) => f.slug === after);
  const order = [...schema.fields.slice(at + 1), ...schema.fields.slice(0, Math.max(at, 0))];
  return order.find((f) => f.required && empty(f.slug))?.slug ?? null;
}

/** With Create more, the case the last start made and whom it went to. */
function MadeLine({ made, projectSlug }: { made: Made | null; projectSlug?: string | undefined }) {
  if (!made) return null;
  return (
    <p role="status" className="text-sm text-muted-foreground">
      {made.sent ?? `Started Case ${made.number}.`}{" "}
      {projectSlug && (
        <Link
          to="/projects/$projectSlug/cases/$caseId"
          params={{ projectSlug, caseId: made.caseId }}
          className="font-medium text-foreground underline underline-offset-4"
        >
          View Case {made.number}
        </Link>
      )}
    </p>
  );
}

/** What a Submit asked of the file it found proposed, while that file's type is still proposed. */
function askOf(files: IntakeFiles, asked: { key: string } | null) {
  const file = unconfirmed(files.files, files.accepts).find((f) => f.key === asked?.key);
  return file ? confirmAsk(file, files.accepts) : undefined;
}

/**
 * The form's files: a chip each, and what a drop takes; Choose files is in the footer (S1). What
 * the files lack is said at their top, `id`: the files a refusal asks for, or the type of one a
 * Submit found still proposed.
 */
function IntakeFilesSection({
  id,
  files,
  ask,
}: {
  id: string;
  files: IntakeFiles;
  ask?: string | undefined;
}) {
  return (
    <section aria-label="Files" className="flex flex-col gap-2">
      <p id={id} role="alert" tabIndex={-1} className="text-sm text-destructive empty:hidden">
        {ask}
      </p>
      <FileChips
        label="Files"
        chips={files.files.map(chipOf(files.accepts))}
        accepts={files.accepts}
        acts={{
          choose: files.choose,
          remove: files.remove,
          retry: files.retry,
          rename: files.rename,
          confirm: files.confirm,
        }}
      />
      <p className="text-sm text-muted-foreground">{FILE_LIMITS}</p>
    </section>
  );
}

/** Under the fields: what the server said, the Checks, and the draft's notes. */
function IntakeMessages({
  id,
  error,
  issues,
  live,
  held,
  heldProblems,
  kept,
}: {
  id: string;
  /** A refusal no field shows, said whole. */
  error: unknown;
  /** The problems at no field. */
  issues: readonly Issue[];
  live: ReturnType<typeof useLiveChecks>;
  held: ReturnType<typeof useHeldSubmit>;
  heldProblems: ReturnType<ReturnType<typeof useHeldSubmit>["problemsOf"]>;
  kept: { elsewhere: boolean; unkept: boolean };
}) {
  return (
    <div className="flex flex-col gap-2 empty:hidden">
      {/* A stale start's message stands until the list asked for again arrives. */}
      {error ? <ErrorMessage error={error} /> : null}
      {issues.length > 0 && (
        <div role="alert">
          <ul className="ml-4 list-disc text-sm text-destructive">
            {issues.map((i) => (
              <li key={i.path.join(".")}>{i.message}</li>
            ))}
          </ul>
        </div>
      )}
      {held.held.length > 0 ? (
        <HeldChecks id={id} submit={held} problems={heldProblems} />
      ) : (
        live.list && <CheckList {...live.list} />
      )}
      <KeptNotes elsewhere={kept.elsewhere} unkept={kept.unkept} />
      {live.offline && (
        <p className="text-sm text-muted-foreground">You are offline. Checks need a connection.</p>
      )}
    </div>
  );
}

/**
 * The form's footer, held at the bottom of the dialog or the page while the fields scroll, so
 * Choose files and Submit are always in view (S1, S10, as Jira's create keeps its footer):
 * Choose files, Submit, why it waits, the draft's line, Discard, Create more, and the confirmation.
 */
function IntakeFooter({
  id,
  layout,
  online,
  pending,
  waiting,
  onIntent,
  submits,
  files,
  saved,
  onDiscard,
  more,
  confirmation,
  unsaid,
}: {
  id: string;
  layout: "dialog" | "page";
  online: boolean;
  pending: boolean;
  waiting: string | null;
  onIntent: () => void;
  /** The start also submits, and the form takes files: Submit request and Choose files. */
  submits: boolean;
  files: IntakeFiles;
  saved: boolean;
  onDiscard: (() => void) | null;
  more: { on: boolean; set: (on: boolean) => void } | null;
  confirmation: string | undefined;
  unsaid: unknown;
}) {
  const held = useStickyBar<HTMLDivElement>();
  return (
    <div
      ref={layout === "page" ? held : undefined}
      data-sticky-bar={layout === "page" ? "" : undefined}
      className={cn(
        "sticky z-10 flex flex-col gap-2 border-t",
        layout === "dialog"
          ? "-bottom-4 -mx-4 -mb-4 bg-popover px-4 pt-3 pb-4"
          : "bottom-0 bg-background py-3",
      )}
    >
      {/*
        The footer is held at the bottom, so what comes and goes is above its buttons: a line
        that arrives grows the footer upward and moves no control (ST-1, ST-2).
      */}
      {unsaid ? <ErrorMessage error={unsaid} /> : null}
      {/*
        On a phone Discard sits beside the confirmation's kept lines, never on a row of its own
        below Submit: it comes and goes with the kept draft, and a row of its own grew and shrank
        the bar, which moved the whole page while it sat at its end (end of wave 7).
      */}
      <div className="flex items-start gap-3">
        <p
          id={`${id}-confirm`}
          className="min-h-5 flex-1 text-sm text-pretty text-muted-foreground max-md:min-h-15"
        >
          {confirmation}
        </p>
        {onDiscard && saved && (
          <Button
            type="button"
            variant="ghost"
            size="sm"
            touch
            onClick={onDiscard}
            className="md:hidden"
          >
            Discard
          </Button>
        )}
      </div>
      <OfflineNote id={`${id}-offline`}>{OFFLINE}</OfflineNote>
      <div className="flex flex-wrap items-center gap-3">
        {submits && <ChooseFiles onFiles={files.add} disabled={files.full} compact />}
        <CommandButton
          id={`${id}-send`}
          type="submit"
          write={{ isPending: pending }}
          disabled={waiting !== null}
          aria-describedby={
            [online ? `${id}-confirm` : `${id}-offline`, waiting && `${id}-waiting`]
              .filter(Boolean)
              .join(" ") || undefined
          }
          aria-keyshortcuts={SEND_KEY.aria}
          onFocus={onIntent}
          onPointerEnter={onIntent}
          touch
          className="max-md:flex-1"
        >
          {submits ? "Submit request" : "Start case"}
        </CommandButton>
        <SendKeyHint className="max-md:hidden" />
        <p id={`${id}-waiting`} className="text-sm text-muted-foreground empty:hidden">
          {waiting}
        </p>
        <div className="ml-auto flex items-center gap-4">
          {saved && <span className="text-sm text-muted-foreground max-md:hidden">Draft kept</span>}
          {onDiscard && saved && (
            <Button
              type="button"
              variant="ghost"
              size="sm"
              touch
              onClick={onDiscard}
              className="max-md:hidden"
            >
              Discard
            </Button>
          )}
          {more && (
            <span className="max-md:hidden">
              <Check id={`${id}-more`} label="Create more" checked={more.on} onChange={more.set} />
            </span>
          )}
        </div>
      </div>
    </div>
  );
}

/**
 * Under a field a file's Check compares: what the file says, offered with Use (EF-3), the line held
 * while a file is in the form so its value arriving moves nothing below it.
 */
function OfferLine({
  files,
  slug,
  taken,
  onUse,
}: {
  files: IntakeFiles;
  slug: string;
  /** The field's value was taken from a file already. */
  taken: boolean;
  onUse: (offer: Offer) => void;
}) {
  const offer = files.offers.find((o) => o.field === slug);
  const text = offer && !taken ? offerText(files, offer) : undefined;
  return (
    <p className="flex min-h-6 flex-wrap items-center gap-x-2 text-sm text-muted-foreground">
      {text && (
        <>
          <span>{text.replace(/\.$/, "")}</span>
          <span aria-hidden>·</span>
          <Button
            type="button"
            variant="link"
            onClick={() => offer && onUse(offer)}
            className="h-auto p-0 pointer-coarse:min-h-11"
            aria-label={`Use what the file says: ${text}`}
          >
            Use
          </Button>
        </>
      )}
    </p>
  );
}

/**
 * What was typed and not started, the files held, and where a value was taken from, kept on the
 * server for the reader alone, as a comment's words are, so a reload or another device opens the
 * form with it (wave 7, CP-5). A read that arrives after the form showed draws again only the
 * fields not touched here, a focused one taking focus back; one typed in another tab while this one
 * is being filled is drawn nowhere, and the form says so (`elsewhere`). A form past what the server
 * keeps says so too (`unkept`), never dropped unsaid.
 */
function useKeptIntake(processId: string, idOf: (slug: string) => string) {
  const touched = useRef(new Set<string>());
  const [draws, setDraws] = useState<Readonly<Record<string, number>>>({});
  const [elsewhere, setElsewhere] = useState(false);
  const [unkept, setUnkept] = useState(false);
  const [saved, setSaved] = useState(false);
  const [arrivedFiles, setArrivedFiles] = useState<KeptFile[] | null>(null);
  const savedTimer = useRef<ReturnType<typeof setTimeout>>(undefined);
  useEffect(() => () => clearTimeout(savedTimer.current), []);
  const refocus = useRef<string | undefined>(undefined);
  const unsent = useUnsentText({ process_id: processId }, "intake", (body) => {
    const kept = keptIntake(body);
    const { redraw, elsewhere: other } = arrival(kept, touched.current);
    setElsewhere(other);
    // Its files too, into a form that holds none yet.
    if (!other && kept.files.length) setArrivedFiles(kept.files);
    if (!redraw.length) return;
    const drawn = Object.fromEntries(redraw.map((s) => [s, kept.values[s]]));
    const taken = Object.fromEntries(
      redraw.flatMap((s) => (kept.sources[s] ? [[s, kept.sources[s]]] : [])),
    );
    setValues((was) => ({ ...was, ...drawn }));
    setSources((was) => ({ ...was, ...taken }));
    // What is drawn is what the next save keeps: restoring the kept files saves at once, and a
    // save from the values the form opened with, before this read came, wrote the fields away.
    now.current.values = { ...now.current.values, ...drawn };
    now.current.sources = { ...now.current.sources, ...taken };
    const focused = (document.activeElement as HTMLInputElement | null)?.name?.split(".")[0];
    refocus.current = focused && redraw.includes(focused) ? focused : undefined;
    setDraws((was) => ({
      ...was,
      ...Object.fromEntries(redraw.map((s) => [s, (was[s] ?? 0) + 1])),
    }));
  });
  // What the fields are drawn with: only a field drawn again takes a value read later.
  const initial = keptIntake(unsent.text);
  const [values, setValues] = useState(() => initial.values);
  const [sources, setSources] = useState<Sources>(() => initial.sources);
  const now = useRef({ values: initial.values, files: initial.files, sources: initial.sources });
  useEffect(() => {
    const slug = refocus.current;
    // Once the field it had is drawn again.
    if (!slug || !draws[slug]) return;
    focusShown(document.getElementById(idOf(slug)));
    refocus.current = undefined;
  }, [draws, idOf]);
  const store = () => {
    const { values: v, files, sources: s } = now.current;
    const text = keptText(v, undefined, { files, sources: s });
    setUnkept(tooLong(text));
    if (tooLong(text)) return;
    unsent.keep(text);
    setSaved(false);
    clearTimeout(savedTimer.current);
    if (text) savedTimer.current = setTimeout(() => setSaved(true), UNSENT_DELAY_MS);
  };
  return {
    values,
    sources,
    files: initial.files,
    /** The files a draft read after the form opened names. */
    arrivedFiles,
    elsewhere,
    unkept,
    /** Once the server holds the draft: the footer says "Draft kept". */
    saved,
    drawOf: (slug: string) => draws[slug] ?? 0,
    /** The form's values after a change to the field `slug`; a value typed over one taken drops its source. */
    keep(next: Record<string, unknown>, slug: string) {
      touched.current.add(slug);
      if (sources[slug]) {
        const { [slug]: _, ...rest } = sources;
        setSources(rest);
        now.current.sources = rest;
      }
      now.current.values = next;
      store();
    },
    /** A value taken from a file into `slug`: drawn there, with where it came from. */
    take(slug: string, value: unknown, source: { check_run_id: string }) {
      touched.current.add(slug);
      setValues((was) => ({ ...was, [slug]: value }));
      setDraws((was) => ({ ...was, [slug]: (was[slug] ?? 0) + 1 }));
      const next = { ...sources, [slug]: source };
      setSources(next);
      now.current.values = { ...now.current.values, [slug]: value };
      now.current.sources = next;
      store();
    },
    keepFiles(files: KeptFile[]) {
      now.current.files = files;
      store();
    },
    clear: unsent.clear,
    /** Brings back a draft just discarded, its values and where they came from, kept again. */
    restore(was: { values: Record<string, unknown>; sources: Sources; files: KeptFile[] }) {
      touched.current = new Set();
      setValues(was.values);
      setSources(was.sources);
      now.current = { values: was.values, files: was.files, sources: was.sources };
      store();
    },
    /** Empties the form for the next case, after a start with Create more. */
    reset() {
      touched.current = new Set();
      setValues({});
      setSources({});
      now.current = { values: {}, files: [], sources: {} };
      setSaved(false);
    },
  };
}

/** What the kept form says of itself: typed in another tab, or too long to keep. */
const KeptNotes = ({ elsewhere, unkept }: { elsewhere: boolean; unkept: boolean }) => (
  <>
    {elsewhere && (
      <p className="text-sm text-muted-foreground">This form is open in another tab.</p>
    )}
    {unkept && (
      <p className="text-sm text-muted-foreground">Not kept: the form is too long to keep.</p>
    )}
  </>
);

/** A form's fields as the new case form draws them, each by its control. */
export const IntakeFields = ({
  schema,
  attributes,
  idOf,
  problemOf = () => undefined,
  notesOf = () => [],
  busyOf = () => false,
  offerOf = () => undefined,
  values = {},
  drawOf = () => 0,
}: {
  schema: FormSchema;
  attributes?: readonly SavedTo[] | undefined;
  /** What each field holds as it is drawn, by its slug. */
  values?: Record<string, unknown>;
  idOf: (slug: string) => string;
  problemOf?: (slug: string) => string | undefined;
  /** What the form's Checks say under a field. */
  notesOf?: (slug: string) => string[];
  busyOf?: (slug: string) => boolean;
  /** Under a field a file's Check compares: what the file says, with Use (wave 7). */
  offerOf?: (slug: string) => ReactNode;
  /** How many times a field was drawn again with a kept value, which draws it anew. */
  drawOf?: (slug: string) => number;
}) => (
  <FieldGroup>
    {schema.fields.map((field) => {
      const offer = offerOf(field.slug);
      const control = (
        <ValueControl
          // A control's held value follows its type, so a new type draws a new control.
          key={`${field.slug}:${field.type}:${drawOf(field.slug)}`}
          field={fieldOfForm(field, attributes)}
          id={idOf(field.slug)}
          problem={problemOf(field.slug)}
          notes={notesOf(field.slug)}
          busy={busyOf(field.slug)}
          value={values[field.slug]}
        />
      );
      // One wrapper whether or not a file's offer shows, so a file landing never draws the
      // control anew and loses what was typed in it.
      return (
        <div key={field.slug} className="flex flex-col gap-1">
          {control}
          {offer}
        </div>
      );
    })}
  </FieldGroup>
);

const at = (issue: Issue, slug: string) =>
  issue.path[0] === "intake_values" && issue.path[1] === slug;
