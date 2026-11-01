import { buttonVariants } from "@ofrecord/ui/components/button";
import { LoadingBar } from "@ofrecord/ui/components/loading-bar";
import { NativeSelectOption } from "@ofrecord/ui/components/native-select";
import { cn } from "@ofrecord/ui/lib/utils";
import { useForm } from "@tanstack/react-form";
import { useQueryClient, useSuspenseQuery } from "@tanstack/react-query";
import { Link, useNavigate } from "@tanstack/react-router";
import { ArrowRightIcon } from "lucide-react";
import { type ReactNode, useEffect, useId, useRef, useState } from "react";
import { ActorName } from "@/components/actor-name";
import { CommandButton } from "@/components/command-button";
import { ErrorMessage } from "@/components/error-message";
import { problemAt, Select } from "@/components/fields";
import { UndoImport, useUndoOpen } from "@/components/imports/import-list";
import { ValueReview } from "@/components/imports/value-review";
import { RelativeTime } from "@/components/list-rows";
import { RadioChoice } from "@/components/radio-choice";
import { textLink } from "@/components/tab-link";
import { inGroup, useActions } from "@/lib/actions";
import { ApiError } from "@/lib/api";
import { countedNames } from "@/lib/format";
import { followImport } from "@/lib/import-toast";
import {
  APPLYING_POLL_MS,
  applyLabel,
  doneSentence,
  type ImportJob,
  importOptions,
  matchChoices,
  matchSentence,
  missingRequired,
  planSentence,
  undoAsks,
  undoUntilSentence,
} from "@/lib/imports";
import { keys } from "@/lib/keys";
import { useAfter } from "@/lib/pending";
import { mayRun, useSession } from "@/lib/session";
import type { DataObject, Project } from "@/lib/tables";
import { say } from "@/lib/toasts";
import { sendWrite, useWrite } from "@/lib/writes";

type Names = { one: string; many: string };
type Row = ImportJob["rows"][number];

const APPLY = "import-apply";
const STATUS = "import-status";
/** The mapping key of a list's own Record ID column, which names the record a row updates. */
const RECORD_ID = "@id";
const UNDO = "import-undo";

/** What a write to an import reads again: every import, and the records it may have changed. */
const reads = { invalidates: [keys.lists("imports"), keys.lists("records")] };

/**
 * An import's page (wave 7, OR-7): while a draft, its columns matched to attributes and the plan,
 * as Attio's Map columns and Preview import, on one page as Airtable keeps its mapping beside its
 * summary; once applied, what it did, who confirmed it, and Undo while its window lasts.
 */
export function ImportJobView({
  project,
  object,
  importId,
}: {
  project: Project;
  object: DataObject;
  importId: string;
}) {
  // Read again while it is applied or undone in the background, so it turns in place (R2-S4, C10).
  const job = useSuspenseQuery({
    ...importOptions(importId),
    refetchInterval: (query) =>
      query.state.data?.applying_at || query.state.data?.undoing_at ? APPLYING_POLL_MS : false,
  }).data;
  const names = { one: object.name, many: object.plural_name };
  const records = { projectSlug: project.slug, objectSlug: object.slug };
  if (job.discarded_at) return <DiscardedImport job={job} records={records} />;
  if (job.applying_at) return <ApplyingImport job={job} names={names} />;
  return job.status === "draft" ? (
    <DraftImport job={job} names={names} records={records} />
  ) : (
    <DoneImport job={job} names={names} records={records} />
  );
}

/**
 * How many columns still fill what their headers named (records-lists RL-5a): "Matched by name: 4
 * of 5 columns." Null when none was.
 */
function matchedSentence(job: ImportJob, mapping: readonly string[]) {
  const matched = job.columns.filter((c, n) => c.auto_mapped && mapping[n] === c.attribute).length;
  if (!matched) return null;
  return `Matched by name: ${matched} of ${job.columns.length} ${job.columns.length === 1 ? "column" : "columns"}.`;
}

/** How long a run of mapping changes waits for the next before the plan is asked again. */
const REPLAN_MS = 300;

/**
 * The columns' attributes as a form, then the plan, asked again after each change (records-lists
 * RL-5b) as Airtable's summary follows its mapping: the last plan stays until the next arrives,
 * with a thin bar meanwhile, so nothing moves and no second press is asked for; Import says "Checking…" meanwhile
 * and sends nothing, so it never applies a plan the person has not seen.
 */
function DraftImport({
  job,
  names,
  records,
}: {
  job: ImportJob;
  names: Names;
  records: { projectSlug: string; objectSlug: string };
}) {
  const session = useSession();
  const mayAddOption = mayRun(session, "update-attribute", job.project_id ?? undefined);
  // A draft is imported by the person who started it, as only they discard it (R3-N4).
  const mine = job.created_by_actor_id === session.actor.id;
  const id = useId();
  const queryClient = useQueryClient();
  const navigate = useNavigate();
  // One import's mappings are sent one after another, so the last one sent is the one stored (B2).
  const map = useWrite("map-import", { invalidates: [], scope: `map-import:${job.id}` });
  // Its answer is handled here, which runs even after the page has moved on to what it did.
  const apply = useWrite("apply-import", {
    ...reads,
    onSuccess: (applied) => {
      queryClient.setQueryData(importOptions(job.id).queryKey, applied);
      // A large import is applied in the background, followed in a toast (R2-S4).
      if (applied.applying_at)
        return followImport(queryClient, applied, names, () =>
          navigate({
            to: "/projects/$projectSlug/objects/$objectSlug/imports/$importId",
            params: { ...records, importId: applied.id },
          }),
        );
      say(`Imported ${countedNames(applied.counts.create + applied.counts.update, names)}`, {
        // An Undo of more than 15 records asks first here too, on the import's page (S6).
        undo: () => {
          if (!undoAsks(applied.counts)) return undoImport(queryClient, applied.id);
          const button = document.getElementById(UNDO);
          if (button) button.click();
          else
            void navigate({
              to: "/projects/$projectSlug/objects/$objectSlug/imports/$importId",
              params: { ...records, importId: applied.id },
            });
          return true;
        },
      });
    },
  });
  const replan = useReplan(job.id, map);
  const form = useForm({ defaultValues: { mapping: job.columns.map((c) => c.attribute ?? "") } });
  const run = () => {
    // A refused mapping is fixed first: its column has the sentence, and focus.
    const refused = job.columns.findIndex((_, n) => problemAt(map.error, `mapping.${n}`));
    if (refused !== -1) return document.getElementById(`${id}-column-${refused}`)?.focus();
    apply.mutate(
      // The plan's version proves the import applies the plan on screen and no other (B2).
      { import_id: job.id, expected: job.counts, plan_version: job.plan_version },
      {
        // A plan that moved since the preview answers 409 with the plan as it is now (review S2).
        onError: (error) => {
          const current = error instanceof ApiError && (error.current as unknown as ImportJob);
          if (current && "counts" in current)
            queryClient.setQueryData(importOptions(job.id).queryKey, current);
        },
      },
    );
  };
  const writes = job.counts.create + job.counts.update;
  // The server's own words before Import is pressed, as it refuses it (R3-S1, R4-N2).
  const tooLarge = job.too_large;
  const late = useAfter(350, replan.planning);
  const choose = (onMatch?: ImportJob["on_match"]) =>
    replan.send(form.state.values.mapping, onMatch);
  return (
    <div className="flex min-w-0 flex-col gap-8">
      {/* The columns are the form; the review's own forms sit beside it, never inside. */}
      <form
        noValidate
        aria-labelledby={`${id}-columns`}
        className="flex flex-col gap-3"
        onSubmit={(event) => event.preventDefault()}
      >
        <h2 id={`${id}-columns`} className="font-medium">
          Columns
        </h2>
        {/* Said once for the file, not on every row, as HubSpot's mapping counts its columns. */}
        <form.Subscribe selector={(state) => state.values.mapping.join("\n")}>
          {() => {
            const said = matchedSentence(job, form.state.values.mapping);
            return said && <p className="-mt-2 text-sm text-muted-foreground">{said}</p>;
          }}
        </form.Subscribe>
        <ol className="flex flex-col divide-y border-y">
          {job.columns.map((column, n) => (
            <form.Field key={column.name + String(n)} name={`mapping[${n}]`}>
              {(field) => (
                <ColumnRow
                  id={`${id}-column-${n}`}
                  job={job}
                  column={column}
                  value={field.state.value}
                  problem={problemAt(map.error, `mapping.${n}`)}
                  onChange={(key) => {
                    field.handleChange(key);
                    replan.soon(form.state.values.mapping);
                  }}
                />
              )}
            </form.Field>
          ))}
        </ol>
        {problemAt(map.error, "mapping") && (
          <p className="text-sm text-destructive">{problemAt(map.error, "mapping")}</p>
        )}
      </form>
      <ValueReview job={job} objectId={job.object_id} mayAddOption={mayAddOption} />
      <section
        aria-labelledby={`${id}-preview`}
        aria-busy={replan.planning || undefined}
        className="flex min-w-0 flex-col gap-3"
      >
        <h2 id={`${id}-preview`} className="font-medium">
          Preview
        </h2>
        <Duplicates
          job={job}
          names={names}
          choosing={replan.choosing}
          error={replan.choiceError}
          onChoose={choose}
        />
        {/*
         * The last plan stays as it was, in full contrast, while the next is asked for, so the
         * page never jumps (ST-3); a thin bar in room kept for it says so after 350 ms (ST-5).
         */}
        <div className="h-0.5">
          {late && (
            <LoadingBar aria-label="Planning the import again" className="relative z-auto" />
          )}
        </div>
        <Plan job={job} names={names} />
        {apply.error && <ErrorMessage error={apply.error} />}
        {/* A background apply set back, and why: the plan above is as it stands now (R2-S4). */}
        {job.apply_error && (
          <p className="text-sm text-destructive">Not imported: {job.apply_error}</p>
        )}
        {tooLarge && <p className="text-sm text-destructive">{tooLarge}</p>}
        {!mine && (
          <p className="text-sm text-muted-foreground">
            Only <ActorName id={job.created_by_actor_id} />, who started this import, can import it.
          </p>
        )}
        <div className="flex flex-wrap gap-2">
          {mine && (
            <CommandButton
              id={APPLY}
              touch
              pending={apply.isPending}
              checking={replan.planning}
              disabled={writes === 0 || !!tooLarge}
              onClick={run}
            >
              {applyLabel(job.counts, names)}
            </CommandButton>
          )}
          <Link
            to="/projects/$projectSlug/objects/$objectSlug"
            params={records}
            className={buttonVariants({ variant: "ghost", touch: true })}
          >
            Cancel
          </Link>
        </div>
        {mine && (
          <ApplyAction
            label={applyLabel(job.counts, names)}
            enabled={!replan.planning && writes > 0 && !tooLarge}
            run={run}
          />
        )}
      </section>
    </div>
  );
}

/** One request for a plan: the columns' keys, and a choice for rows matched by name. */
interface Ask {
  mapping: readonly string[];
  onMatch?: ImportJob["on_match"] | undefined;
}

/**
 * Asks for the plan again: `soon` after a run of changes settles, `send` at once. Asks are
 * serialized: while one is out, the newest waits and goes when it settles, so a person remapping
 * quickly asks the server for two plans, not one per change (review S4), and the last asked is the
 * one stored (B2). `planning` holds from the change until its plan arrives. A choice of `on_match`
 * shows at once as `choosing`, and a refused one goes back and says why (`choiceError`, S2).
 */
function useReplan(importId: string, map: ReturnType<typeof useWrite<"map-import">>) {
  const queryClient = useQueryClient();
  const timer = useRef<ReturnType<typeof setTimeout> | undefined>(undefined);
  const out = useRef(false);
  const next = useRef<Ask | null>(null);
  const [waiting, setWaiting] = useState(false);
  const [choosing, setChoosing] = useState<ImportJob["on_match"] | null>(null);
  const [choiceError, setChoiceError] = useState<unknown>(null);
  useEffect(() => () => clearTimeout(timer.current), []);
  const go = (ask: Ask) => {
    out.current = true;
    map.mutate(
      {
        import_id: importId,
        mapping: ask.mapping.map((key) => key || null),
        ...(ask.onMatch ? { on_match: ask.onMatch } : {}),
      },
      {
        onSuccess: (planned) => {
          if (!next.current) queryClient.setQueryData(importOptions(importId).queryKey, planned);
        },
        onError: (error) => {
          if (ask.onMatch) setChoiceError(error);
        },
        onSettled: () => {
          out.current = false;
          if (ask.onMatch) setChoosing(null);
          const waitingAsk = next.current;
          next.current = null;
          if (waitingAsk) go(waitingAsk);
          // A change still waiting out its pause keeps the plan pending, so Import waits for it.
          else if (timer.current === undefined) setWaiting(false);
        },
      },
    );
  };
  const send = (mapping: readonly string[], onMatch?: ImportJob["on_match"]) => {
    clearTimeout(timer.current);
    timer.current = undefined;
    setWaiting(true);
    if (onMatch) {
      setChoosing(onMatch);
      setChoiceError(null);
    }
    const ask = { mapping, onMatch: onMatch ?? next.current?.onMatch };
    if (out.current) next.current = ask;
    else go(ask);
  };
  const soon = (mapping: readonly string[]) => {
    clearTimeout(timer.current);
    setWaiting(true);
    timer.current = setTimeout(() => send(mapping), REPLAN_MS);
  };
  return { send, soon, planning: waiting || map.isPending, choosing, choiceError };
}

/** One column: its header and first values, and the attribute or part of an address it fills. */
function ColumnRow({
  id,
  job,
  column,
  value,
  problem,
  onChange,
}: {
  id: string;
  job: ImportJob;
  column: ImportJob["columns"][number];
  value: string;
  problem: string | undefined;
  onChange: (key: string) => void;
}) {
  return (
    <li className="flex flex-col gap-x-4 gap-y-1 py-2 md:flex-row md:items-center">
      <div className="min-w-0 md:flex-1">
        <p className="truncate font-medium">{column.name}</p>
        <p className="truncate text-sm text-muted-foreground">
          {column.samples.join(", ") || "No values"}
        </p>
        {column.currency_of && value === "" && (
          <p className="text-sm">
            Gives {job.attributes.find((a) => a.slug === column.currency_of)?.name ?? "its amount"}{" "}
            its currency
          </p>
        )}
      </div>
      <ArrowRightIcon aria-hidden className="size-4 text-muted-foreground max-md:hidden" />
      <div className="md:w-64 md:shrink-0">
        <Select
          id={id}
          label={`Attribute for ${column.name}`}
          hideLabel
          value={value}
          problem={problem}
          onChange={onChange}
        >
          <NativeSelectOption value="">Don't import</NativeSelectOption>
          <NativeSelectOption value={RECORD_ID}>Record ID (match only)</NativeSelectOption>
          {job.attributes.flatMap((a) =>
            a.parts.length
              ? a.parts.map((part) => (
                  <NativeSelectOption key={part.key} value={part.key}>
                    {`${a.name} › ${part.name}`}
                  </NativeSelectOption>
                ))
              : [
                  <NativeSelectOption key={a.slug} value={a.slug} disabled={!!a.not_importable}>
                    {a.not_importable ? `${a.name}, cannot be imported` : a.name}
                  </NativeSelectOption>,
                ],
          )}
        </Select>
      </div>
    </li>
  );
}

/**
 * The rows whose name a record already holds (records-lists RL-5c), said in one sentence with one
 * choice for all of them, as Airtable's "Merge with existing records" and HubSpot's create or
 * update: Skip it (the default), Update the record, or Create anyway, said for several when there
 * are several (S9). A choice shows at once while its plan is asked for; refused, it goes back to
 * what the import holds and says why (S2).
 */
function Duplicates({
  job,
  names,
  choosing,
  error,
  onChoose,
}: {
  job: ImportJob;
  names: Names;
  choosing: ImportJob["on_match"] | null;
  error: unknown;
  onChoose: (onMatch: ImportJob["on_match"]) => void;
}) {
  const id = useId();
  const found = job.possible_duplicates;
  if (!found) return null;
  const one = names.one.toLowerCase();
  const listed = new Intl.ListFormat("en", { type: "conjunction" }).format(found.names);
  const more = found.count > found.names.length ? ", and others" : "";
  const shown = choosing ?? job.on_match;
  return (
    <fieldset className="flex flex-col gap-2">
      <legend className="mb-2 text-pretty">
        {found.count === 1
          ? `1 row matches a ${one} already here by name: ${listed}.`
          : `${found.count} rows match ${names.many.toLowerCase()} already here by name: ${listed}${more}.`}
      </legend>
      <div className="flex flex-wrap gap-x-6 gap-y-1">
        {matchChoices(found.count, names).map(([value, label]) => (
          <RadioChoice
            key={value}
            id={`${id}-${value}`}
            name={`${id}-on-match`}
            label={label}
            checked={shown === value}
            onChange={() => onChoose(value)}
          />
        ))}
      </div>
      {error ? (
        <div className="text-sm">
          <p className="text-destructive">That choice was not saved, so the plan is as it was.</p>
          <ErrorMessage error={error} />
        </div>
      ) : null}
    </fieldset>
  );
}

/** The palette offers the import's one act, as the button does. */
function ApplyAction({
  label,
  enabled,
  run,
}: {
  label: string;
  enabled: boolean;
  run: () => void;
}) {
  // useActions keeps whatever it is given each render, so the list needs no memo (web.md).
  useActions(
    inGroup("Import", [
      {
        id: APPLY,
        label,
        kind: "soft",
        enabled,
        run,
        element: () => document.getElementById(APPLY),
      },
    ]),
  );
  return null;
}

/** Sends the Undo of an applied import from its toast; says the server's sentence when it cannot. */
async function undoImport(queryClient: ReturnType<typeof useQueryClient>, id: string) {
  try {
    const undone = await sendWrite(queryClient, "undo-import", { import_id: id }, reads);
    queryClient.setQueryData(importOptions(id).queryKey, undone);
    return true;
  } catch (error) {
    say(error instanceof Error ? error.message : "The import could not be undone.");
    return false;
  }
}

/** The plan in words, how rows find their records, then the first rows and every skipped one. */
function Plan({ job, names }: { job: ImportJob; names: Names }) {
  const missing = missingRequired(job, names);
  return (
    <>
      <p>{planSentence(job.counts, names)}</p>
      {/* Rows matched by name say so above, with their choice, so this does not say "every row". */}
      {!job.possible_duplicates && (
        <p className="text-sm text-muted-foreground">{matchSentence(job, names)}</p>
      )}
      {missing && <p className="text-sm text-destructive">{missing}</p>}
      <RowsTable job={job} />
      <Skipped job={job} />
      <LeftEmpty job={job} />
    </>
  );
}

const outcomeWords: Record<Row["outcome"], [planned: string, done: string]> = {
  create: ["New", "Created"],
  update: ["Updates", "Updated"],
  skip: ["Skipped", "Skipped"],
};

/** The rows as a table of the columns imported, each with what it does or did. */
function RowsTable({
  job,
  records,
}: {
  job: ImportJob;
  records?: { projectSlug: string; objectSlug: string };
}) {
  const shown = job.columns.flatMap((c, n) => (c.attribute ? [{ name: c.name, n }] : []));
  const done = job.status !== "draft";
  const rows = job.rows.filter((r) => r.row <= 21);
  return (
    // A table wider than the screen scrolls inside itself, by keyboard too, as Insights' table does.
    <section
      // biome-ignore lint/a11y/noNoninteractiveTabindex: a region that scrolls is reached by keyboard.
      tabIndex={0}
      aria-label="Rows"
      className="relative -mx-4 overflow-x-auto outline-none focus-visible:ring-2 focus-visible:ring-ring md:mx-0"
    >
      <table className="w-full text-sm">
        <caption className="sr-only">
          {done ? "The first rows and what each did" : "The first rows and what each will do"}
        </caption>
        <thead className="text-left text-muted-foreground">
          <tr className="border-b">
            <th scope="col" className="px-4 py-2 font-normal md:pl-0">
              Row
            </th>
            {/* What each row does, beside its number, so a wide file never scrolls it away. */}
            <th scope="col" className="px-2 py-2 font-normal">
              <span className="sr-only">Outcome</span>
            </th>
            {shown.map((c) => (
              <th key={c.n} scope="col" className="px-2 py-2 font-normal whitespace-nowrap">
                {c.name}
              </th>
            ))}
          </tr>
        </thead>
        <tbody>
          {rows.map((r) => (
            <tr key={r.row} className="border-b">
              <td className="px-4 py-2 text-muted-foreground tabular-nums md:pl-0">{r.row}</td>
              <td
                className={cn(
                  "px-2 py-2 whitespace-nowrap",
                  // A row skipped by a problem is an error; one the person chose to skip, or that
                  // merged into another, is neutral, as HubSpot says "won't be updated" (S9).
                  r.outcome === "skip" && r.skip_reason === "problem"
                    ? "text-destructive"
                    : "text-muted-foreground",
                )}
              >
                <OutcomeCell row={r} done={done} records={records} />
              </td>
              {shown.map((c) => (
                <td key={c.n} className="max-w-48 truncate px-2 py-2">
                  {r.cells[c.n]}
                </td>
              ))}
            </tr>
          ))}
        </tbody>
      </table>
    </section>
  );
}

function OutcomeCell({
  row,
  done,
  records,
}: {
  row: Row;
  done: boolean;
  records: { projectSlug: string; objectSlug: string } | undefined;
}) {
  const word = outcomeWords[row.outcome][done ? 1 : 0];
  if (!done || !records || !row.record_id) return word;
  return (
    <Link
      to="/projects/$projectSlug/objects/$objectSlug/records/$recordId"
      params={{ ...records, recordId: row.record_id }}
      className="underline-offset-4 hover:underline"
    >
      {word}
    </Link>
  );
}

/**
 * Rows with what is said of each, as one list under a heading: the skipped with every reason, or
 * those imported with a value left empty; its heading under the plan's, or of the page's own rank
 * once applied, where nothing else heads it.
 */
function RowNotes({
  title,
  rows,
  noteOf,
  level,
  children,
}: {
  title: string;
  rows: ImportJob["rows"];
  noteOf: (row: ImportJob["rows"][number]) => string;
  level: 2 | 3;
  children?: ReactNode;
}) {
  const id = useId();
  if (rows.length === 0) return null;
  const Heading = level === 2 ? "h2" : "h3";
  return (
    <section aria-labelledby={id} className="flex flex-col gap-2">
      <Heading id={id} className="text-sm font-medium">
        {title}
      </Heading>
      {children}
      <ul className="flex flex-col gap-1 text-sm">
        {rows.map((r) => (
          <li key={r.row} className="flex gap-3">
            <span className="w-14 shrink-0 text-muted-foreground tabular-nums">Row {r.row}</span>
            <span className="text-pretty">{noteOf(r)}</span>
          </li>
        ))}
      </ul>
    </section>
  );
}

/** Every skipped row with every reason. */
function Skipped({ job, level = 3 }: { job: ImportJob; level?: 2 | 3 }) {
  const rows = job.rows.filter((r) => r.outcome === "skip");
  const total = job.counts.skip;
  return (
    <RowNotes
      title={total === 1 ? "1 row is skipped" : `${total.toLocaleString("en-GB")} rows are skipped`}
      rows={rows}
      noteOf={(r) => r.problems.map((p) => p.message).join(" ")}
      level={level}
    >
      {/* Every skipped row is not drawn: the answer lists the first 200 (review N6). */}
      {rows.length < total && (
        <p className="text-sm text-muted-foreground">
          The first {rows.length.toLocaleString("en-GB")} are listed. Fix them, and the plan shows
          the next.
        </p>
      )}
    </RowNotes>
  );
}

/**
 * The rows imported with a value left empty, each with why: an option the optional attribute does
 * not have keeps its row, and says so here, never dropping the row unsaid (clarity critique, lists).
 */
function LeftEmpty({ job, level = 3 }: { job: ImportJob; level?: 2 | 3 }) {
  const rows = job.rows.filter((r) => r.outcome !== "skip" && r.left_empty.length > 0);
  // Counted over every row, not only those listed (clarity review, major 3).
  const total = job.counts.left_empty;
  return (
    <RowNotes
      title={
        total === 1
          ? "1 row has a value left empty"
          : `${total.toLocaleString("en-GB")} rows have a value left empty`
      }
      rows={rows}
      noteOf={(r) => r.left_empty.map((p) => p.message).join(" ")}
      level={level}
    >
      {rows.length < total && (
        <p className="text-sm text-muted-foreground">
          The first {rows.length.toLocaleString("en-GB")} are listed.
        </p>
      )}
    </RowNotes>
  );
}

/** An applied or undone import: what it did, who confirmed it and when, and Undo while it may. */
function DoneImport({
  job,
  names,
  records,
}: {
  job: ImportJob;
  names: Names;
  records: { projectSlug: string; objectSlug: string };
}) {
  const queryClient = useQueryClient();
  const open = useUndoOpen(job);
  // The palette's Undo presses the button, so a confirmation it asks for shows there too.
  useActions(
    open
      ? inGroup("Import", [
          {
            id: UNDO,
            label: "Undo import",
            kind: "soft",
            run: () => document.getElementById(UNDO)?.click(),
          },
        ])
      : [],
  );
  return (
    <div className="flex min-w-0 flex-col gap-6">
      <div className="flex flex-col gap-1">
        {/* Focus lands here once the Undo that was pressed is gone (review S5). */}
        <p id={STATUS} tabIndex={-1} className="font-medium outline-none">
          {job.status === "undone"
            ? "Undone"
            : `Imported ${countedNames(job.counts.create + job.counts.update, names)}`}
        </p>
        <p className="text-sm text-muted-foreground">
          <ActorName id={(job.undone_by_actor_id ?? job.applied_by_actor_id) as string} />{" "}
          {job.status === "undone" ? "undid it" : "confirmed it"}{" "}
          <RelativeTime at={(job.undone_at ?? job.applied_at) as string} />
          {job.status === "applied" && ` · ${doneSentence(job.counts)}`}
        </p>
        {/* A default the check refuses, left out of the new records, said once (R3-N5). */}
        {job.status === "applied" &&
          job.defaults_left_out.map((d) => (
            <p key={d.attribute} className="text-sm text-muted-foreground">
              {countedNames(d.records, names)} {d.records === 1 ? "was" : "were"} made without a
              default. {d.why}
            </p>
          ))}
      </div>
      {job.status === "undone" ? (
        <Undone job={job} names={names} />
      ) : open ? (
        <div className="flex flex-wrap items-start gap-3">
          <UndoImport
            id={UNDO}
            returnFocusTo={STATUS}
            importId={job.id}
            counts={job.counts}
            names={names}
            onUndone={(undone) => queryClient.setQueryData(importOptions(job.id).queryKey, undone)}
            open={() => document.getElementById(STATUS)?.focus()}
          />
          <p className="text-sm text-muted-foreground md:pt-1.5">{undoUntilSentence(job)}</p>
          {job.undo_error && (
            <p className="basis-full text-sm text-destructive">Not undone: {job.undo_error}</p>
          )}
        </div>
      ) : job.undoing_at ? (
        // Undone in the background (eow-c C10): said in its place, which turns undone in place.
        <p className="text-sm text-muted-foreground">
          Undoing it. Your Inbox says when it is done.
        </p>
      ) : (
        <p className="text-sm text-muted-foreground">
          The day to undo it has passed. Change or archive its {names.many.toLowerCase()} one by
          one.
        </p>
      )}
      {job.status === "applied" && (
        <>
          <RowsTable job={job} records={records} />
          <Skipped job={job} level={2} />
          <LeftEmpty job={job} level={2} />
        </>
      )}
      <Link
        to="/projects/$projectSlug/objects/$objectSlug/imports"
        params={records}
        className={cn(textLink, "self-start text-sm")}
      >
        All imports
      </Link>
    </div>
  );
}

/**
 * An import being applied in the background (records-lists R2-S4): it says so, and how its
 * importer will hear; the page reads it again until it is done, then shows what it did.
 */
function ApplyingImport({ job, names }: { job: ImportJob; names: Names }) {
  return (
    <div className="flex flex-col gap-1" aria-busy="true">
      <p className="font-medium">
        Importing {countedNames(job.counts.create + job.counts.update, names)}
      </p>
      <p className="text-sm text-muted-foreground">
        It is applied in the background, all at once or not at all. Your Inbox says when it is done,
        and this page shows what it did.
      </p>
    </div>
  );
}

/**
 * A draft its importer discarded (owner, 28 October): it says so, and Restore brings it back to the
 * list as it was. The worker deletes it a day after.
 */
function DiscardedImport({
  job,
  records,
}: {
  job: ImportJob;
  records: { projectSlug: string; objectSlug: string };
}) {
  const queryClient = useQueryClient();
  const restore = useWrite("restore-import", reads);
  return (
    <div className="flex flex-col items-start gap-3">
      <p className="font-medium">Discarded</p>
      <p className="text-sm text-muted-foreground">
        <ActorName id={job.discarded_by_actor_id as string} /> discarded it{" "}
        <RelativeTime at={job.discarded_at as string} />. It is deleted a day after.
      </p>
      <CommandButton
        variant="outline"
        touch
        pending={restore.isPending}
        onClick={() =>
          restore.mutate(
            { import_id: job.id },
            {
              onSuccess: (restored) =>
                queryClient.setQueryData(importOptions(job.id).queryKey, restored),
            },
          )
        }
      >
        Restore
      </CommandButton>
      {restore.error && <ErrorMessage error={restore.error} />}
      <Link
        to="/projects/$projectSlug/objects/$objectSlug/imports"
        params={records}
        className={cn(textLink, "text-sm")}
      >
        All imports
      </Link>
    </div>
  );
}

function Undone({ job, names }: { job: ImportJob; names: Names }) {
  const kept = job.kept ?? { records: 0, values: 0, problems: [] };
  const many = names.many.toLowerCase();
  return (
    <div className="flex flex-col gap-1 text-sm">
      <p>The {many} it created are archived, and the values it changed are back as they were.</p>
      {kept.records > 0 && (
        <p className="text-muted-foreground">
          {countedNames(kept.records, names)} {kept.records === 1 ? "was" : "were"} kept, since
          someone changed {kept.records === 1 ? "it" : "them"} or a case names{" "}
          {kept.records === 1 ? "it" : "them"}.
        </p>
      )}
      {kept.values > 0 && (
        <p className="text-muted-foreground">
          {kept.values === 1 ? "1 value was" : `${kept.values} values were`} kept, since someone
          changed {kept.values === 1 ? "it" : "them"} after the import, or{" "}
          {kept.values === 1 ? "it" : "they"} could not be put back.
        </p>
      )}
      {kept.problems.length > 0 && (
        <ul className="flex flex-col gap-1 text-muted-foreground">
          {kept.problems.map((p) => (
            <li key={`${p.record_id}-${p.attribute}`}>
              {p.attribute}: {p.message}
            </li>
          ))}
        </ul>
      )}
    </div>
  );
}
