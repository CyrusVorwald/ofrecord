import type { CaseDetail, Check, FormSchema, Issue } from "@ofrecord/schemas";
import { FieldGroup } from "@ofrecord/ui/components/field";
import { type FormEvent, useEffect, useId, useRef, useState } from "react";
import { CommandButton, OfflineNote } from "@/components/command-button";
import { ErrorMessage } from "@/components/error-message";
import { useProblems } from "@/components/fields";
import { ValueControl } from "@/components/value-control";
import { ApiError } from "@/lib/api";
import { awaitsConfirmation } from "@/lib/case";
import { useCommand } from "@/lib/command";
import { focusShown } from "@/lib/focus";
import { useHeldSubmit } from "@/lib/held";
import { fieldOfForm, formValues, type SavedTo, useStartPreview } from "@/lib/intake";
import { arrival, keptIntake, keptText, tooLong } from "@/lib/kept-intake";
import { useLiveChecks } from "@/lib/live-checks";
import { useOnline } from "@/lib/online";
import { SEND_KEYS, SendKeyHint, sendKeys } from "@/lib/send-keys";
import { useUnsentText } from "@/lib/unsent";
import { CheckList } from "./check-list";
import { HeldChecks } from "./held-checks";

const OFFLINE = "You are offline. Starting a case needs a connection.";

/**
 * A process's intake form, read on submit and sent as `start-case`. The server alone checks the
 * values: each problem it names shows at its field until the field is edited, focus goes to the
 * first in the form's order, and the summary by the button says only what no field shows. Cmd or
 * Ctrl with Enter presses the button. The form's `checks` run as it is filled, each concern under
 * the field it is about, and their list stands above the button from the first answer; a Check
 * that holds the start asks for a reason in place, and a start with reasons is sent only once its
 * confirmation shows.
 */
export function IntakeForm({
  project,
  processId,
  schema,
  attributes = [],
  form: formSlug,
  checks = [],
  onStarted,
}: {
  project: { id: string };
  processId: string;
  schema: FormSchema;
  /** The attributes of the process's object, which name the object a record field chooses from. */
  attributes?: readonly SavedTo[] | undefined;
  /** The form's slug, which its Checks are attached to. */
  form?: string | undefined;
  checks?: Check[] | undefined;
  onStarted: (detail: CaseDetail) => Promise<unknown>;
}) {
  const id = useId();
  const online = useOnline();
  const form = useRef<HTMLFormElement>(null);
  const command = useCommand("start-case", { projectId: project.id });
  const { error } = command;
  const issues = error instanceof ApiError ? (error.issues ?? []) : [];
  // The fields edited since this answer, whose problems no longer show.
  const [edited, setEdited] = useState({ answer: error, slugs: new Set<string>() });
  const cleared = edited.answer === error ? edited.slugs : new Set<string>();
  const { problems } = useProblems(
    error,
    schema.fields.map((f) => [`intake_values.${f.slug}`, `${id}-${f.slug}`]),
  );
  const [started, setStarted] = useState(false);
  const fields = schema.fields.map((f) => fieldOfForm(f, attributes));
  const kept = useKeptIntake(processId, id);
  const live = useLiveChecks({
    projectId: project.id,
    processId,
    form: formSlug ?? "",
    checks,
    fields: schema.fields.map((f) => f.slug),
  });
  // A held Check goes once a field it reads changes or the list finds it clear.
  const held = useHeldSubmit(error, {
    holds: (h) => live.holds(h, command.sent),
  });
  const unshown = issues.filter(
    (i) => !schema.fields.some((f) => at(i, f.slug)) && !held.runOf(i, command.sent),
  );
  const valuesNow = () => formValues(fields, new FormData(form.current ?? undefined));
  const body = () => ({ process_id: processId, intake_values: valuesNow(), ...held.extra() });
  const start = useStartPreview(project.id);
  // The dry run of the body a press now sends; what it refuses beyond a reason's field shows here.
  const shown = start.of(body());
  const dry = shown?.error;
  // An unfinished form's dry run refuses what the press will say at each field; only a start past a
  // held Check says here what its dry run refused beyond a reason.
  const unsaid = held.overriding ? held.beyond(dry, start.asked) : undefined;
  const stale = error instanceof ApiError && error.refusal?.code === "check-stale";

  // Once, on arrival: a schema read again is a new object, and not an arrival.
  const first = schema.fields[0]?.slug;
  useEffect(() => focusShown(document.getElementById(`${id}-${first}`)), [id, first]);
  // A stale start's message stands in place of the list, which is asked for again, once a refusal.
  const askedFor = useRef<unknown>(null);
  const read = useRef(valuesNow);
  read.current = valuesNow;
  useEffect(() => {
    if (!stale || askedFor.current === error) return;
    askedFor.current = error;
    live.ask(read.current(), { again: true });
  }, [stale, error, live]);

  const submit = async (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    if (command.isPending || started) return;
    const sent = body();
    // Past a held Check (tier 4), sent only once its confirmation shows; a press before asks.
    if (held.overriding && awaitsConfirmation(start.of(sent), () => start.ask(sent))) return;
    const detail = await command.send(sent);
    if (!detail) return;
    // The start spent what was kept; the server cleared it in the same transaction.
    kept.clear();
    // Pending until the case's page has opened, so the form never shows ready to send again.
    setStarted(true);
    await onStarted(detail);
  };
  // A start's dry run is asked for on intent, so the line under Start case says what it will do.
  const intent = () => {
    live.ask(valuesNow());
    start.askSoon(body());
  };
  const sendByKeys = sendKeys(`${id}-send`);
  const change = (event: FormEvent<HTMLFormElement>) => {
    const { name } = event.target as HTMLInputElement;
    const now = valuesNow();
    kept.keep(now, name.split(".")[0] ?? name);
    live.onChange(now, name.split(".")[0] ?? name);
    if (problems[`intake_values.${name}`] && !cleared.has(name))
      setEdited({ answer: error, slugs: new Set([...cleared, name]) });
  };

  return (
    // The browser's own checks would be a second copy of the server's rules.
    <form
      ref={form}
      noValidate
      onSubmit={submit}
      onKeyDown={sendByKeys}
      onChange={change}
      className="flex max-w-2xl flex-col gap-6"
    >
      <IntakeFields
        drawOf={kept.drawOf}
        schema={schema}
        attributes={attributes}
        values={kept.values}
        idOf={(slug) => `${id}-${slug}`}
        problemOf={(slug) => (cleared.has(slug) ? undefined : problems[`intake_values.${slug}`])}
        notesOf={(slug) => live.runsAt(slug).map((run) => run.requester_sentence ?? "")}
        busyOf={live.pendingAt}
      />
      <div className="flex flex-col gap-2">
        {/* A stale start's message stands until the list asked for again arrives. */}
        {error && issues.length === 0 && !(stale && live.list) && <ErrorMessage error={error} />}
        {unshown.length > 0 && (
          <div role="alert">
            <ul className="ml-4 list-disc text-sm text-destructive">
              {unshown.map((i) => (
                <li key={i.path.join(".")}>{i.message}</li>
              ))}
            </ul>
          </div>
        )}
        {held.held.length > 0 ? (
          <HeldChecks
            id={id}
            submit={held}
            problems={held.problemsOf([error, command.sent], [dry, start.asked])}
          />
        ) : (
          live.list && <CheckList {...live.list} />
        )}
        <KeptNotes elsewhere={kept.elsewhere} unkept={kept.unkept} />
        {live.offline && (
          <p className="text-sm text-muted-foreground">
            You are offline. Checks need a connection.
          </p>
        )}
        <OfflineNote id={`${id}-offline`}>{OFFLINE}</OfflineNote>
        <div className="flex items-center gap-3">
          <CommandButton
            id={`${id}-send`}
            type="submit"
            pending={command.isPending || started}
            aria-describedby={online ? `${id}-confirm` : `${id}-offline`}
            aria-keyshortcuts={SEND_KEYS}
            onFocus={intent}
            onPointerEnter={intent}
            touch
            className="max-md:w-full"
          >
            Start case
          </CommandButton>
          <SendKeyHint className="max-md:hidden" />
        </div>
        <p id={`${id}-confirm`} className="text-sm text-pretty text-muted-foreground empty:hidden">
          {shown?.data?.confirmation}
        </p>
        {unsaid ? <ErrorMessage error={unsaid} /> : null}
      </div>
    </form>
  );
}

/**
 * What was typed and not started, kept on the server for the reader alone, as a comment's words
 * are, so a reload or another device opens the form with it (wave 7, CP-5). A read that arrives
 * after the form showed draws again only the fields not touched here, a focused one taking focus
 * back; one typed in another tab while this one is being filled is drawn nowhere, and the form says
 * so (`elsewhere`). A form past what the server keeps says so too (`unkept`), never dropped unsaid.
 */
function useKeptIntake(processId: string, id: string) {
  const touched = useRef(new Set<string>());
  const [draws, setDraws] = useState<Readonly<Record<string, number>>>({});
  const [elsewhere, setElsewhere] = useState(false);
  const [unkept, setUnkept] = useState(false);
  const refocus = useRef<string | undefined>(undefined);
  const unsent = useUnsentText({ process_id: processId }, "intake", (body) => {
    const kept = keptIntake(body);
    const { redraw, elsewhere: other } = arrival(kept, touched.current);
    setElsewhere(other);
    if (!redraw.length) return;
    setValues((was) => ({ ...was, ...Object.fromEntries(redraw.map((s) => [s, kept.values[s]])) }));
    const focused = (document.activeElement as HTMLInputElement | null)?.name?.split(".")[0];
    refocus.current = focused && redraw.includes(focused) ? focused : undefined;
    setDraws((was) => ({
      ...was,
      ...Object.fromEntries(redraw.map((s) => [s, (was[s] ?? 0) + 1])),
    }));
  });
  // What the fields are drawn with: only a field drawn again takes a value read later.
  const [values, setValues] = useState(() => keptIntake(unsent.text).values);
  useEffect(() => {
    const slug = refocus.current;
    // Once the field it had is drawn again.
    if (!slug || !draws[slug]) return;
    focusShown(document.getElementById(`${id}-${slug}`));
    refocus.current = undefined;
  }, [draws, id]);
  return {
    values,
    elsewhere,
    unkept,
    drawOf: (slug: string) => draws[slug] ?? 0,
    /** The form's values after a change to the field `slug`. */
    keep(values: Record<string, unknown>, slug: string) {
      touched.current.add(slug);
      const text = keptText(values);
      setUnkept(tooLong(text));
      if (!tooLong(text)) unsent.keep(text);
    },
    clear: unsent.clear,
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

/** A form's fields as the new case page draws them, each by its control. */
export const IntakeFields = ({
  schema,
  attributes,
  idOf,
  problemOf = () => undefined,
  notesOf = () => [],
  busyOf = () => false,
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
  /** How many times a field was drawn again with a kept value, which draws it anew. */
  drawOf?: (slug: string) => number;
}) => (
  <FieldGroup>
    {schema.fields.map((field) => (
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
    ))}
  </FieldGroup>
);

const at = (issue: Issue, slug: string) =>
  issue.path[0] === "intake_values" && issue.path[1] === slug;
