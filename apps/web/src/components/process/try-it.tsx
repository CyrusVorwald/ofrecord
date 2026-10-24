import type { Finding, ProcessDefinition } from "@ofrecord/schemas";
import { useForm } from "@tanstack/react-form";
import { useMutation, useQuery, useSuspenseQuery } from "@tanstack/react-query";
import { Link } from "@tanstack/react-router";
import { type FormEvent, Fragment, type ReactNode, useRef, useState } from "react";
import { ActorName } from "@/components/actor-name";
import { CommandButton } from "@/components/command-button";
import { ErrorMessage } from "@/components/error-message";
import { problemAt, Select, selectOptions } from "@/components/fields";
import { RadioChoice } from "@/components/radio-choice";
import { textLink } from "@/components/tab-link";
import { ValueControl } from "@/components/value-control";
import { apiFetch, type Output } from "@/lib/api";
import { fieldOfAttribute, formValues } from "@/lib/intake";
import { keys } from "@/lib/keys";
import { attributeList, bySlugProjectFirst, formList, useFormFields } from "@/lib/tables";
import { factsRead, noneAtStart, startsWith } from "@/lib/try-out";

type Tried = Output<"try-process">;
type Replayed = Output<"replay-process">;
type Source = "facts" | "case" | "past";

interface TryProps {
  projectId: string;
  projectSlug: string;
  objectId: string;
  processId: string;
  definition: ProcessDefinition;
  /** Why the reader may not save the process, which hides Try it; null for one who may. */
  refusal: string | null;
  /** The draft's blocking findings, which a try runs as they stand. */
  blocking: number;
  /** The draft's findings of a step every case skips (`never-applies`), said under that step. */
  skipped: Finding[];
}

/**
 * "Try it" in the process editor's rail (wave 7, AU-1), as Airtable's Test automation runs a rule on
 * a real record and GitHub's Evaluate mode reports without enforcing: the draft run on sample facts,
 * a field for each attribute its rules read, on one of the process's cases, by `try-process`, or
 * over its last 50 closed cases, by `replay-process`; none saves anything, runs a check, or tells
 * anyone. The answer is the engine's sentences. Once the draft changes, it says it was for the draft
 * before. Shown to a reader who may save the process.
 */
export function TryIt({ refusal, ...props }: TryProps) {
  if (refusal) return null;
  return <TrySection {...props} />;
}

const sources: readonly (readonly [Source, string])[] = [
  ["facts", "Sample facts"],
  ["case", "A case"],
  ["past", "Past cases"],
];

function TrySection({
  projectId,
  projectSlug,
  objectId,
  processId,
  definition,
  blocking,
  skipped,
}: Omit<TryProps, "refusal">) {
  const [source, setSource] = useState<Source>("facts");
  const tried = useMutation({
    mutationFn: (input: { values: Record<string, unknown> } | { case_id: string }) =>
      apiFetch("try-process", {
        project_id: projectId,
        object_id: objectId,
        process_id: processId,
        definition,
        ...input,
      }),
  });
  const replayed = useMutation({
    mutationFn: () =>
      apiFetch("replay-process", { project_id: projectId, process_id: processId, definition }),
  });
  // The draft the answer is about, to say when the draft has changed since.
  const triedOn = useRef<ProcessDefinition | null>(null);
  const run = (input: { values: Record<string, unknown> } | { case_id: string }) => {
    triedOn.current = definition;
    tried.mutate(input);
  };
  const stale = triedOn.current !== null && triedOn.current !== definition;
  const shown = source === "past" ? replayed : tried;
  return (
    <section aria-labelledby="try-heading" className="flex flex-col gap-3 border-t pt-4">
      <div className="flex flex-col gap-1">
        <h2 id="try-heading" className="font-medium">
          Try it
        </h2>
        <p className="text-xs text-muted-foreground">
          Runs this draft on sample facts, a case, or the last 50 closed cases. Nothing is saved or
          sent, and no check runs.
        </p>
      </div>
      <fieldset className="flex flex-wrap gap-x-4">
        <legend className="sr-only">Try with</legend>
        {sources.map(([value, label]) => (
          <RadioChoice
            key={value}
            id={`try-source-${value}`}
            name="try-source"
            label={label}
            checked={source === value}
            onChange={() => setSource(value)}
          />
        ))}
      </fieldset>
      {source === "facts" && (
        <SampleFacts
          projectId={projectId}
          objectId={objectId}
          processId={processId}
          definition={definition}
          pending={tried.isPending}
          error={tried.error}
          onTry={(values) => run({ values })}
        />
      )}
      {source === "case" && (
        <CaseChoice
          projectId={projectId}
          processId={processId}
          pending={tried.isPending}
          onTry={(caseId) => run({ case_id: caseId })}
        />
      )}
      {source === "past" && (
        <CommandButton
          variant="outline"
          touch
          pending={replayed.isPending}
          className="self-start"
          onClick={() => {
            triedOn.current = definition;
            replayed.mutate();
          }}
        >
          Replay
        </CommandButton>
      )}
      {shown.error && !problemAt(shown.error, "values") && <ErrorMessage error={shown.error} />}
      {(tried.data || replayed.data) && blocking > 0 && (
        <p className="text-xs text-muted-foreground">
          {`This draft has ${blocking === 1 ? "1 blocking finding" : `${blocking} blocking findings`}; the try runs it as it stands.`}
        </p>
      )}
      {stale && shown.data && (
        <p className="text-xs text-muted-foreground">
          The draft changed since this try. Try again to see it.
        </p>
      )}
      {source !== "past" && tried.data && <Answer tried={tried.data} skipped={skipped} />}
      {source === "past" && replayed.data && (
        <PastAnswer replayed={replayed.data} projectSlug={projectSlug} />
      )}
    </section>
  );
}

/** A replay's sentences, each with the cases it differs on as links. */
function PastAnswer({ replayed, projectSlug }: { replayed: Replayed; projectSlug: string }) {
  return (
    <div aria-live="polite" className="flex flex-col gap-3">
      <p className="font-medium">{replayed.summary}</p>
      {replayed.changes.length > 0 && (
        <TriedGroup title="Would differ">
          {replayed.changes.map((c) => (
            <li key={`${c.requirement_id}:${c.kind}`} className="flex flex-col gap-0.5">
              <span>{c.sentence}</span>
              <span className="flex flex-wrap gap-x-2 text-muted-foreground">
                {c.cases.map((k) => (
                  <Link
                    key={k.id}
                    to="/projects/$projectSlug/cases/$caseId"
                    params={{ projectSlug, caseId: k.id }}
                    className={textLink}
                  >
                    Case {k.number}
                  </Link>
                ))}
              </span>
            </li>
          ))}
        </TriedGroup>
      )}
    </div>
  );
}

/**
 * A field for each attribute the draft's rules read that a case you start can hold, held in
 * TanStack Form; the server checks every value and answers each problem at its field, re-checked
 * only on the next Try. A fact the intake form does not fill and no default gives is said once in
 * place of its field, since a case you start never has it (authoring B2).
 */
function SampleFacts({
  projectId,
  objectId,
  processId,
  definition,
  pending,
  error,
  onTry,
}: {
  projectId: string;
  objectId: string;
  processId: string;
  definition: ProcessDefinition;
  pending: boolean;
  error: Error | null;
  onTry: (values: Record<string, unknown>) => void;
}) {
  // Read by the editor's route; elsewhere the fields show once the read is in.
  const attributes =
    useQuery(attributeList({ object_id: objectId, process_id: processId })).data?.items ?? [];
  const intake = bySlugProjectFirst(
    useSuspenseQuery(formList(projectId)).data.items,
    definition.intake,
  );
  const intakeFields = useFormFields(projectId, definition.intake);
  // Unknown until the intake form and its current version are found; then every fact read is offered.
  const holds = intake?.current_version_id ? startsWith(intakeFields, attributes) : undefined;
  const read = factsRead(definition).flatMap((slug) => {
    const a = attributes.find((x) => x.slug === slug && !x.archived_at);
    return a ? [a] : [];
  });
  // Sample facts are optional: a fact left empty is one the case does not have.
  const fields = read
    .filter((a) => !holds || holds.has(a.slug))
    .map((a) => ({ ...fieldOfAttribute(a), required: false }));
  const none = holds ? read.filter((a) => !holds.has(a.slug)).map((a) => a.name) : [];
  const [edited, setEdited] = useState<ReadonlySet<string>>(new Set());
  const form = useForm({
    defaultValues: {} as Record<string, unknown>,
    onSubmit: ({ value }) => {
      setEdited(new Set());
      onTry(value);
    },
  });
  // The controls keep their own text; each change is read into the form's values.
  const changed = (event: FormEvent<HTMLFormElement>) => {
    const values = formValues(fields, new FormData(event.currentTarget));
    const name = (event.target as { name?: string }).name;
    if (name) setEdited((was) => new Set(was).add(name.split(".")[0] ?? name));
    form.reset(values, { keepDefaultValues: true });
  };
  return (
    <form
      noValidate
      aria-label="Sample facts"
      className="flex flex-col gap-3"
      onChange={changed}
      onSubmit={(event) => {
        event.preventDefault();
        void form.handleSubmit();
      }}
    >
      <p className="text-xs text-muted-foreground">Tried as a case you start.</p>
      {intake && none.length > 0 && (
        <p className="text-muted-foreground">{noneAtStart(none, intake.name)}</p>
      )}
      {fields.length
        ? fields.map((f) => (
            <ValueControl
              key={f.slug}
              field={f}
              id={`try-${f.slug}`}
              problem={edited.has(f.slug) ? undefined : problemAt(error, `values.${f.slug}`)}
            />
          ))
        : none.length === 0 && (
            <p className="text-muted-foreground">No rule of this draft reads a fact.</p>
          )}
      <CommandButton type="submit" variant="outline" touch pending={pending} className="self-start">
        Try
      </CommandButton>
    </form>
  );
}

/** One of the process's latest cases, by number and title, to try the draft on. */
function CaseChoice({
  projectId,
  processId,
  pending,
  onTry,
}: {
  projectId: string;
  processId: string;
  pending: boolean;
  onTry: (caseId: string) => void;
}) {
  const latest = useQuery({
    queryKey: keys.lists("cases", { project_id: projectId, process_id: processId, try: true }),
    queryFn: ({ signal }) =>
      apiFetch(
        "list-cases",
        {
          project_id: projectId,
          process_id: processId,
          sort: "created",
          direction: "desc",
          limit: 25,
        },
        { signal },
      ),
  });
  const items = latest.data?.items ?? [];
  const [chosen, setChosen] = useState<string>();
  const caseId = chosen ?? items[0]?.id;
  if (latest.error) return <ErrorMessage error={latest.error} />;
  if (latest.data && !items.length)
    return <p className="text-muted-foreground">No case of this process yet.</p>;
  return (
    <div className="flex flex-col gap-3">
      <Select
        id="try-case"
        label="Case"
        value={caseId ?? ""}
        disabled={!items.length}
        onChange={setChosen}
      >
        {selectOptions(items.map((c): [string, string] => [c.id, `Case ${c.number}: ${c.title}`]))}
      </Select>
      <CommandButton
        variant="outline"
        touch
        pending={pending}
        disabled={!caseId}
        className="self-start"
        onClick={() => caseId && onTry(caseId)}
      >
        Try
      </CommandButton>
    </div>
  );
}

/**
 * The try-out's sentences: what applies, what does not, the milestones, and the checks; under a
 * step that does not apply, the finding that every case skips it, where the report has one.
 */
function Answer({ tried, skipped }: { tried: Tried; skipped: Finding[] }) {
  const applying = tried.requirements.filter((r) => r.applies);
  const not = tried.requirements.filter((r) => !r.applies);
  return (
    <div aria-live="polite" className="flex flex-col gap-3">
      <p className="font-medium">{tried.summary}</p>
      {applying.length > 0 && (
        <TriedGroup title="Applies">
          {applying.map((r) => (
            <li key={r.id} className="flex flex-col gap-0.5">
              <span>{r.why}</span>
              {r.asked.length > 0 && (
                <span className="text-muted-foreground">
                  Asked now:{" "}
                  {r.asked.map((id, i) => (
                    <Fragment key={id}>
                      {i > 0 && ", "}
                      <ActorName id={id} />
                    </Fragment>
                  ))}
                </span>
              )}
              {r.explanation && <span className="text-muted-foreground">{r.explanation}</span>}
              {r.due && <span className="text-muted-foreground">{r.due}</span>}
            </li>
          ))}
        </TriedGroup>
      )}
      {not.length > 0 && (
        <TriedGroup title="Does not apply">
          {not.map((r) => {
            const always = skipped.find((f) => f.requirementIds?.includes(r.id));
            return (
              <li key={r.id} className="flex flex-col gap-0.5">
                <span>{r.why}</span>
                {always && <span className="text-muted-foreground">{always.message}</span>}
              </li>
            );
          })}
        </TriedGroup>
      )}
      {tried.milestones.length > 0 && (
        <TriedGroup title="Milestones">
          {tried.milestones.map((m) => (
            <li key={m.id}>{m.explanation}</li>
          ))}
        </TriedGroup>
      )}
      {tried.checks.length > 0 && (
        <TriedGroup title="Checks">
          {tried.checks.map((c) => (
            <li key={c}>{c}</li>
          ))}
        </TriedGroup>
      )}
    </div>
  );
}

const TriedGroup = ({ title, children }: { title: string; children: ReactNode }) => (
  <div className="flex flex-col gap-1">
    <h3 className="text-xs font-medium text-muted-foreground">{title}</h3>
    <ul className="flex flex-col gap-2">{children}</ul>
  </div>
);
