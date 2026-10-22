import type { ProcessDefinition } from "@ofrecord/schemas";
import { useForm } from "@tanstack/react-form";
import { useMutation, useQuery } from "@tanstack/react-query";
import { type FormEvent, Fragment, type ReactNode, useRef, useState } from "react";
import { ActorName } from "@/components/actor-name";
import { CommandButton } from "@/components/command-button";
import { ErrorMessage } from "@/components/error-message";
import { problemAt, Select, selectOptions } from "@/components/fields";
import { RadioChoice } from "@/components/radio-choice";
import { ValueControl } from "@/components/value-control";
import { apiFetch, type Output } from "@/lib/api";
import { fieldOfAttribute, formValues } from "@/lib/intake";
import { keys } from "@/lib/keys";
import { attributeList } from "@/lib/tables";
import { factsRead } from "@/lib/try-out";

type Tried = Output<"try-process">;
type Source = "facts" | "case";

/**
 * "Try it" in the process editor's rail (wave 7, AU-1), as Airtable's Test automation runs a rule on
 * a real record and GitHub's Evaluate mode reports without enforcing: the draft run on sample facts,
 * a field for each attribute its rules read, or on one of the process's cases, by `try-process`,
 * which saves nothing, runs no check, and tells no one. The answer is the engine's sentences: which
 * requirements apply and why, whom each asks now and when it is due, each milestone, and the checks
 * that would run. Once the draft changes, the answer says it was for the draft before.
 */
export function TryIt({
  projectId,
  objectId,
  processId,
  definition,
}: {
  projectId: string;
  objectId: string;
  processId: string;
  definition: ProcessDefinition;
}) {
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
  // The draft the answer is about, to say when the draft has changed since.
  const triedOn = useRef<ProcessDefinition | null>(null);
  const run = (input: { values: Record<string, unknown> } | { case_id: string }) => {
    triedOn.current = definition;
    tried.mutate(input);
  };
  const stale = tried.data && triedOn.current !== definition;
  return (
    <section aria-labelledby="try-heading" className="flex flex-col gap-3 border-t pt-4">
      <div className="flex flex-col gap-1">
        <h2 id="try-heading" className="font-medium">
          Try it
        </h2>
        <p className="text-xs text-muted-foreground">
          Runs this draft on sample facts or a case. Nothing is saved or sent, and no check runs.
        </p>
      </div>
      <fieldset className="flex flex-wrap gap-x-4">
        <legend className="sr-only">Try with</legend>
        {(
          [
            ["facts", "Sample facts"],
            ["case", "A case"],
          ] as const
        ).map(([value, label]) => (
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
      {source === "facts" ? (
        <SampleFacts
          objectId={objectId}
          processId={processId}
          definition={definition}
          pending={tried.isPending}
          error={tried.error}
          onTry={(values) => run({ values })}
        />
      ) : (
        <CaseChoice
          projectId={projectId}
          processId={processId}
          pending={tried.isPending}
          onTry={(caseId) => run({ case_id: caseId })}
        />
      )}
      {tried.error && !problemAt(tried.error, "values") && source === "case" && (
        <ErrorMessage error={tried.error} />
      )}
      {tried.data && <Answer tried={tried.data} stale={!!stale} />}
    </section>
  );
}

/**
 * A field for each attribute the draft's rules read, held in TanStack Form; the server checks every
 * value and answers each problem at its field, re-checked only on the next Try.
 */
function SampleFacts({
  objectId,
  processId,
  definition,
  pending,
  error,
  onTry,
}: {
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
  const read = factsRead(definition);
  const fields = read.flatMap((slug) => {
    const a = attributes.find((x) => x.slug === slug && !x.archived_at);
    // Sample facts are optional: a fact left empty is one the case does not have.
    return a ? [{ ...fieldOfAttribute(a), required: false }] : [];
  });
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
      {fields.length ? (
        fields.map((f) => (
          <ValueControl
            key={f.slug}
            field={f}
            id={`try-${f.slug}`}
            problem={edited.has(f.slug) ? undefined : problemAt(error, `values.${f.slug}`)}
          />
        ))
      ) : (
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

/** The try-out's sentences: what applies, what does not, the milestones, and the checks. */
function Answer({ tried, stale }: { tried: Tried; stale: boolean }) {
  const applying = tried.requirements.filter((r) => r.applies);
  const not = tried.requirements.filter((r) => !r.applies);
  return (
    <div aria-live="polite" className="flex flex-col gap-3">
      <p className="font-medium">{tried.summary}</p>
      {stale && (
        <p className="text-xs text-muted-foreground">
          The draft changed since this try. Try again to see it.
        </p>
      )}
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
          {not.map((r) => (
            <li key={r.id}>{r.why}</li>
          ))}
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
