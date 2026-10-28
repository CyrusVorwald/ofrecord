import { buttonVariants } from "@ofrecord/ui/components/button";
import { NativeSelectOption } from "@ofrecord/ui/components/native-select";
import { cn } from "@ofrecord/ui/lib/utils";
import { useForm } from "@tanstack/react-form";
import { useQueryClient, useSuspenseQuery } from "@tanstack/react-query";
import { Link } from "@tanstack/react-router";
import { ArrowRightIcon } from "lucide-react";
import { useEffect, useId, useState } from "react";
import { ActorName } from "@/components/actor-name";
import { CommandButton } from "@/components/command-button";
import { ErrorMessage } from "@/components/error-message";
import { problemAt, Select } from "@/components/fields";
import { ValueReview } from "@/components/imports/value-review";
import { RelativeTime } from "@/components/list-rows";
import { useNow } from "@/hooks/use-now";
import { inGroup, useActions } from "@/lib/actions";
import { ApiError } from "@/lib/api";
import {
  applyLabel,
  countOf,
  doneSentence,
  type ImportJob,
  importOptions,
  matchSentence,
  mayUndo,
  missingRequired,
  planSentence,
  undoUntilSentence,
} from "@/lib/imports";
import { keys } from "@/lib/keys";
import { mayRun, useSession } from "@/lib/session";
import type { DataObject, Project } from "@/lib/tables";
import { say } from "@/lib/toasts";
import { sendWrite, useWrite } from "@/lib/writes";

type Names = { one: string; many: string };
type Row = ImportJob["rows"][number];

const APPLY = "import-apply";
const UNDO = "import-undo";

/** What a write to an import reads again: the import, and the records it may have changed. */
const reads = (id: string) => ({
  invalidates: [importOptions(id).queryKey, keys.lists("records")],
});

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
  const job = useSuspenseQuery(importOptions(importId)).data;
  const names = { one: object.name, many: object.plural_name };
  const records = { projectSlug: project.slug, objectSlug: object.slug };
  return job.status === "draft" ? (
    <DraftImport job={job} names={names} records={records} />
  ) : (
    <DoneImport job={job} names={names} records={records} />
  );
}

/** The columns' attributes as a form, then the plan for the columns as last previewed. */
function DraftImport({
  job,
  names,
  records,
}: {
  job: ImportJob;
  names: Names;
  records: { projectSlug: string; objectSlug: string };
}) {
  const mayAddOption = mayRun(useSession(), "update-attribute", job.project_id ?? undefined);
  const id = useId();
  const queryClient = useQueryClient();
  const previewed = job.columns.map((c) => c.attribute ?? "");
  const map = useWrite("map-import", { invalidates: [] });
  const apply = useWrite("apply-import", reads(job.id));
  const form = useForm({
    defaultValues: { mapping: previewed },
    // A refused mapping shows at its columns from `map.error`; nothing else waits on the answer.
    onSubmit: ({ value }) =>
      map.mutate(
        { import_id: job.id, mapping: value.mapping.map((slug) => slug || null) },
        {
          onSuccess: (planned) => queryClient.setQueryData(importOptions(job.id).queryKey, planned),
        },
      ),
  });
  const run = () =>
    apply.mutate(
      { import_id: job.id, expected: job.counts },
      {
        // A plan that moved since the preview answers 409 with the plan as it is now (review S2).
        onError: (error) => {
          const current = error instanceof ApiError && (error.current as unknown as ImportJob);
          if (current && "counts" in current)
            queryClient.setQueryData(importOptions(job.id).queryKey, current);
        },
        onSuccess: (applied) => {
          queryClient.setQueryData(importOptions(job.id).queryKey, applied);
          say(`Imported ${countOf(applied.counts.create + applied.counts.update, names)}`, {
            undo: () => undoImport(queryClient, applied.id),
          });
        },
      },
    );
  const writes = job.counts.create + job.counts.update;
  return (
    <div className="flex min-w-0 flex-col gap-8">
      {/* The columns are the form; the review's own forms sit beside it, never inside. */}
      <form
        noValidate
        aria-labelledby={`${id}-columns`}
        className="flex flex-col gap-3"
        onSubmit={(event) => {
          event.preventDefault();
          void form.handleSubmit();
        }}
      >
        <h2 id={`${id}-columns`} className="font-medium">
          Columns
        </h2>
        <ol className="flex flex-col divide-y border-y">
          {job.columns.map((column, n) => (
            <form.Field key={column.name + String(n)} name={`mapping[${n}]`}>
              {(field) => (
                <li className="flex flex-col gap-x-4 gap-y-1 py-2 md:flex-row md:items-center">
                  <div className="min-w-0 md:flex-1">
                    <p className="truncate font-medium">{column.name}</p>
                    <p className="truncate text-sm text-muted-foreground">
                      {column.samples.join(", ") || "No values"}
                    </p>
                    {column.currency_of && field.state.value === "" && (
                      <p className="text-sm">
                        Gives{" "}
                        {job.attributes.find((a) => a.slug === column.currency_of)?.name ??
                          "its amount"}{" "}
                        its currency
                      </p>
                    )}
                  </div>
                  <ArrowRightIcon
                    aria-hidden
                    className="size-4 text-muted-foreground max-md:hidden"
                  />
                  <Select
                    id={`${id}-column-${n}`}
                    label={`Attribute for ${column.name}`}
                    hideLabel
                    className="md:w-64 md:shrink-0"
                    value={field.state.value}
                    problem={problemAt(map.error, `mapping.${n}`)}
                    onChange={(slug) => {
                      field.handleChange(slug);
                      // After a refused preview, each change is checked again as it is made.
                      if (map.error) void form.handleSubmit();
                    }}
                  >
                    <NativeSelectOption value="">Don't import</NativeSelectOption>
                    {job.attributes.map((a) => (
                      <NativeSelectOption key={a.slug} value={a.slug} disabled={!!a.not_importable}>
                        {a.not_importable ? `${a.name}, cannot be imported` : a.name}
                      </NativeSelectOption>
                    ))}
                  </Select>
                </li>
              )}
            </form.Field>
          ))}
        </ol>
        {problemAt(map.error, "mapping") && (
          <p className="text-sm text-destructive">{problemAt(map.error, "mapping")}</p>
        )}
      </form>
      <ValueReview job={job} objectId={job.object_id} mayAddOption={mayAddOption} />
      {/* A string, so a change to any one column reaches it whatever the array's identity. */}
      <form.Subscribe selector={(state) => state.values.mapping.join("\n")}>
        {(mapping) => {
          const stale = mapping !== previewed.join("\n");
          return (
            <section aria-labelledby={`${id}-preview`} className="flex min-w-0 flex-col gap-3">
              <h2 id={`${id}-preview`} className="font-medium">
                Preview
              </h2>
              {stale ? (
                <div className="flex flex-wrap items-center gap-3">
                  <p className="text-muted-foreground">
                    The preview is for the columns as they were.
                  </p>
                  <CommandButton
                    size="sm"
                    variant="outline"
                    touch
                    pending={map.isPending}
                    onClick={() => void form.handleSubmit()}
                  >
                    Update preview
                  </CommandButton>
                </div>
              ) : (
                <Plan job={job} names={names} />
              )}
              {apply.error && <ErrorMessage error={apply.error} />}
              <div className="flex flex-wrap gap-2">
                <CommandButton
                  id={APPLY}
                  touch
                  pending={apply.isPending}
                  disabled={stale || writes === 0}
                  onClick={run}
                >
                  {applyLabel(job.counts, names)}
                </CommandButton>
                <Link
                  to="/projects/$projectSlug/objects/$objectSlug"
                  params={records}
                  className={buttonVariants({ variant: "ghost", touch: true })}
                >
                  Cancel
                </Link>
              </div>
              <ApplyAction
                label={applyLabel(job.counts, names)}
                enabled={!stale && writes > 0}
                run={run}
              />
            </section>
          );
        }}
      </form.Subscribe>
    </div>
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
    const undone = await sendWrite(queryClient, "undo-import", { import_id: id }, reads(id));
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
      <p className="text-sm text-muted-foreground">{matchSentence(job, names)}</p>
      {missing && <p className="text-sm text-destructive">{missing}</p>}
      <RowsTable job={job} />
      <Skipped job={job} />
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
    <div className="-mx-4 overflow-x-auto md:mx-0">
      <table className="w-full text-sm">
        <caption className="sr-only">
          {done ? "The first rows and what each did" : "The first rows and what each will do"}
        </caption>
        <thead className="text-left text-muted-foreground">
          <tr className="border-b">
            <th scope="col" className="px-4 py-2 font-normal md:pl-0">
              Row
            </th>
            {shown.map((c) => (
              <th key={c.n} scope="col" className="px-2 py-2 font-normal whitespace-nowrap">
                {c.name}
              </th>
            ))}
            <th scope="col" className="px-4 py-2 font-normal md:pr-0">
              <span className="sr-only">Outcome</span>
            </th>
          </tr>
        </thead>
        <tbody>
          {rows.map((r) => (
            <tr key={r.row} className="border-b">
              <td className="px-4 py-2 text-muted-foreground tabular-nums md:pl-0">{r.row}</td>
              {shown.map((c) => (
                <td key={c.n} className="max-w-48 truncate px-2 py-2">
                  {r.cells[c.n]}
                </td>
              ))}
              <td
                className={cn(
                  "px-4 py-2 whitespace-nowrap md:pr-0",
                  r.outcome === "skip" ? "text-destructive" : "text-muted-foreground",
                )}
              >
                <OutcomeCell row={r} done={done} records={records} />
              </td>
            </tr>
          ))}
        </tbody>
      </table>
    </div>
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
 * Every skipped row with every reason, as one list; its heading under the plan's, or of the page's
 * own rank once applied, where nothing else heads it.
 */
function Skipped({ job, level = 3 }: { job: ImportJob; level?: 2 | 3 }) {
  const id = useId();
  const rows = job.rows.filter((r) => r.outcome === "skip");
  const total = job.counts.skip;
  if (rows.length === 0) return null;
  const Heading = level === 2 ? "h2" : "h3";
  return (
    <section aria-labelledby={id} className="flex flex-col gap-2">
      <Heading id={id} className="text-sm font-medium">
        {total === 1 ? "1 row is skipped" : `${total.toLocaleString("en-GB")} rows are skipped`}
      </Heading>
      {/* Every skipped row is not drawn: the answer lists the first 200 (review N6). */}
      {rows.length < total && (
        <p className="text-sm text-muted-foreground">
          The first {rows.length.toLocaleString("en-GB")} are listed. Fix them, and the plan shows
          the next.
        </p>
      )}
      <ul className="flex flex-col gap-1 text-sm">
        {rows.map((r) => (
          <li key={r.row} className="flex gap-3">
            <span className="w-14 shrink-0 text-muted-foreground tabular-nums">Row {r.row}</span>
            <span className="text-pretty">{r.problems.map((p) => p.message).join(" ")}</span>
          </li>
        ))}
      </ul>
    </section>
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
  const undo = useWrite("undo-import", reads(job.id));
  const open = useUndoOpen(job);
  const send = () =>
    undo.mutate(
      { import_id: job.id },
      { onSuccess: (undone) => queryClient.setQueryData(importOptions(job.id).queryKey, undone) },
    );
  useActions(
    open ? inGroup("Import", [{ id: UNDO, label: "Undo import", kind: "soft", run: send }]) : [],
  );
  return (
    <div className="flex min-w-0 flex-col gap-6">
      <div className="flex flex-col gap-1">
        <p className="font-medium">
          {job.status === "undone"
            ? "Undone"
            : `Imported ${countOf(job.counts.create + job.counts.update, names)}`}
        </p>
        <p className="text-sm text-muted-foreground">
          <ActorName id={(job.undone_by_actor_id ?? job.applied_by_actor_id) as string} />{" "}
          {job.status === "undone" ? "undid it" : "confirmed it"}{" "}
          <RelativeTime at={(job.undone_at ?? job.applied_at) as string} />
          {job.status === "applied" && ` · ${doneSentence(job.counts)}`}
        </p>
      </div>
      {job.status === "undone" ? (
        <Undone job={job} names={names} />
      ) : open ? (
        <div className="flex flex-wrap items-center gap-3">
          <CommandButton id={UNDO} variant="outline" touch pending={undo.isPending} onClick={send}>
            Undo import
          </CommandButton>
          <p className="text-sm text-muted-foreground">{undoUntilSentence(job)}</p>
        </div>
      ) : (
        <p className="text-sm text-muted-foreground">
          The day to undo it has passed. Change or archive its {names.many.toLowerCase()} one by
          one.
        </p>
      )}
      {undo.error && <ErrorMessage error={undo.error} />}
      {job.status === "applied" && (
        <>
          <RowsTable job={job} records={records} />
          <Skipped job={job} level={2} />
        </>
      )}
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
          {countOf(kept.records, names)} {kept.records === 1 ? "was" : "were"} kept, since someone
          changed {kept.records === 1 ? "it" : "them"} or a case names{" "}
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

/**
 * Whether the import may still be undone, drawn again the moment its day ends rather than at the
 * next minute's tick (review N8).
 */
function useUndoOpen(job: ImportJob): boolean {
  const now = useNow();
  const [, ended] = useState(0);
  const until = job.undo_until ? new Date(job.undo_until).getTime() : 0;
  useEffect(() => {
    const left = until - Date.now();
    if (job.status !== "applied" || left <= 0 || left > 2 ** 31 - 1) return;
    const timer = setTimeout(() => ended((n) => n + 1), left);
    return () => clearTimeout(timer);
  }, [until, job.status]);
  return mayUndo(job, new Date(Math.max(now.getTime(), Date.now())));
}
