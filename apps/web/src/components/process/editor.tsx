import type { Finding, ProcessDefinition } from "@ofrecord/schemas";
import { operations } from "@ofrecord/schemas/operations";
import { Field, FieldLabel } from "@ofrecord/ui/components/field";
import { NativeSelectOption } from "@ofrecord/ui/components/native-select";
import { Textarea } from "@ofrecord/ui/components/textarea";
import { useSuspenseQuery } from "@tanstack/react-query";
import { Link, useNavigate } from "@tanstack/react-router";
import { AddButton, useCardStack } from "@/components/card-stack";
import { ErrorMessage } from "@/components/error-message";
import { FieldProblem } from "@/components/field-problem";
import { Section } from "@/components/section";
import { Select } from "@/components/settings/fields";
import { useDefinitionCrumbs } from "@/components/shell/page-header";
import { useSaveRefusal, useVersionDraft, VersionEditor } from "@/components/version-editor";
import { ApiError } from "@/lib/api";
import { focusShown, useFocusOn } from "@/lib/focus";
import { keys } from "@/lib/keys";
import { useOnline } from "@/lib/online";
import { usePendingIndicator } from "@/lib/pending";
import { findingTarget, noProblems, useProcessCheck } from "@/lib/process-check";
import {
  addPart,
  addRequirement,
  mintId,
  type Part,
  type PartKind,
  setDescription,
  setIntake,
  stackOf,
} from "@/lib/process-draft";
import { formList, type Project } from "@/lib/tables";
import { useWrite } from "@/lib/writes";
import { DefinitionView } from "./definition-view";
import { type Editing, milestoneFields, PartCard, stageFields, unnamed } from "./part-card";
import { useProcess } from "./process-page";
import { Changes, Findings, ProcessReport } from "./report";
import { AddRequirement, RequirementCard } from "./requirement-card";

// biome-ignore lint/complexity/noExcessiveCognitiveComplexity: baseline 2026-10-05 (tools/quality-baseline.json)
export function EditProcess({ project, slug }: { project: Project; slug: string }) {
  const navigate = useNavigate();
  const online = useOnline();
  const focusOn = useFocusOn();
  const { process, versions, params, crumb } = useProcess(project, slug);
  const refusal = useSaveRefusal(project, process, "process");
  const forms = useSuspenseQuery(formList(project.id)).data.items.filter((f) => !f.archived_at);
  const starter: ProcessDefinition = {
    schemaVersion: 2,
    name: process.name,
    intake: "",
    requirements: [],
    milestones: [],
  };
  const definitionOf = (versionId: string | null) =>
    versions.find((v) => v.id === versionId)?.definition ?? starter;
  const save = useWrite("save-process-version", {
    invalidates: [keys.lists("processes", { project_id: project.id })],
  });
  const draft = useVersionDraft(
    "process",
    process.id,
    process.current_version_id,
    versions,
    definitionOf,
    save,
  );
  const { value: definition, base, changed } = draft;
  // An edit answers a refused save, which the check judges again as the draft stands.
  const change: typeof draft.change = (edit) => {
    draft.change(edit);
    if (save.isError) save.reset();
  };
  const baseVersion = versions.find((v) => v.id === base);

  const check = useProcessCheck(process, definition, base, !refusal);
  const problems = check.problems;
  // An answer from before a 400 is about a draft that no longer stands.
  const report = problems ? undefined : check.answer;
  // A card reads the check's sentence, else its version's while the part is as saved, else its name.
  const sentenceOf = (section: PartKind, id: string) => {
    const part = (definition[section] ?? []).find((p) => p.id === id);
    const saved = (baseVersion?.definition[section] ?? []).find((p) => p.id === id);
    return (
      report?.sentences[section][id] ??
      (JSON.stringify(part) === JSON.stringify(saved)
        ? baseVersion?.sentences[section][id]
        : undefined) ??
      (part?.name || unnamed[section])
    );
  };
  const leave = async () => {
    draft.clear();
    await navigate({ to: "/projects/$projectSlug/processes/$processSlug", params });
    const heading = document.getElementById("process-heading");
    heading?.closest("main")?.scrollTo?.({ top: 0 });
    focusShown(heading);
  };
  const reason = !changed
    ? "No changes to save."
    : problems
      ? "Fix the marked fields to save."
      : check.current && report?.blocking
        ? "Fix the blocking findings to save."
        : null;
  // One roving order over the stack: each stage's heading, then its requirements; then the milestones.
  const order = stackOf(definition)
    .flatMap((g) => [...(g.stage ? [g.stage.id] : []), ...g.tiers.flat()])
    .concat(definition.milestones.map((m) => m.id));
  const stack = useCardStack(order, focusOn);
  const { open } = stack;
  const add = (stageId: string | null) => {
    const id = mintId(definition, "requirement");
    change((def) => addRequirement(def, id, stageId));
    open(id);
  };
  const addOne = (section: Part) => {
    const id = mintId(definition, section === "stages" ? "stage" : "milestone");
    change((def) => addPart(def, section, id));
    open(id);
  };
  const editing: Editing = {
    ...stack,
    projectId: project.id,
    objectId: process.object_id,
    processId: process.id,
    definition,
    change,
    add,
    sentenceOf,
    problems: problems ?? noProblems(),
    findings: report?.findings ?? [],
  };
  const actionOf = (finding: Finding) => {
    const target = findingTarget(finding, definition);
    return target ? () => open(target.id) : undefined;
  };
  const late = usePendingIndicator(check.checking && online);
  const blocking = report?.findings.filter((f) => f.level === "blocking") ?? [];
  const warnings = report?.findings.filter((f) => f.level === "warning") ?? [];
  return (
    <VersionEditor
      crumbs={useDefinitionCrumbs(project, crumb, "Edit")}
      name={process.name}
      refusal={refusal}
      back={<Link to="/projects/$projectSlug/processes/$processSlug" params={params} />}
      confirmation={operations["save-process-version"].confirmation}
      draft={draft}
      save={save}
      reason={reason}
      disabled={!check.current}
      onSave={() =>
        save.mutate(
          { project_id: project.id, process_id: process.id, definition, base_version_id: base },
          { onSuccess: leave },
        )
      }
      onLeave={() => void leave()}
      see={(number) => (
        <Link
          to="/projects/$projectSlug/processes/$processSlug/versions/$number"
          params={{ ...params, number: String(number) }}
        />
      )}
      failure={
        <div className="flex flex-col gap-2">
          <ErrorMessage error={save.error} />
          {save.error instanceof ApiError && save.error.report && (
            <ProcessReport report={save.error.report} headingLevel={2} />
          )}
        </div>
      }
      adds={[
        { value: "add-requirement", label: "Add requirement", run: () => add(null) },
        ...(definition.milestones.length > 0
          ? [{ value: "add-stage", label: "Add stage", run: () => addOne("stages") }]
          : []),
        { value: "add-milestone", label: "Add milestone", run: () => addOne("milestones") },
        {
          value: "report",
          label: "Verification report",
          run: () => focusShown(document.getElementById("report-heading")),
        },
      ]}
      cards={(["requirements", "stages", "milestones"] as const).flatMap((section) =>
        (definition[section] ?? []).map((p) => ({
          id: p.id,
          label: p.name || unnamed[section],
          open: () => open(p.id),
        })),
      )}
      head={
        <>
          {changed && check.current && report && report.changes.length > 0 && (
            <Section title="What changes">
              <Changes changes={report.changes} />
            </Section>
          )}
          <Select
            id="process-intake"
            label="Intake form"
            problem={problems?.process.intake}
            value={definition.intake}
            onChange={(intake) => change((def) => setIntake(def, intake))}
          >
            <NativeSelectOption value="">Choose a form</NativeSelectOption>
            {forms.map((f) => (
              <NativeSelectOption key={f.id} value={f.slug}>
                {f.name}
              </NativeSelectOption>
            ))}
            {definition.intake && !forms.some((f) => f.slug === definition.intake) && (
              <NativeSelectOption value={definition.intake}>{definition.intake}</NativeSelectOption>
            )}
          </Select>
          <Field data-invalid={problems?.process.description ? true : undefined}>
            <FieldLabel htmlFor="process-description">Description</FieldLabel>
            <Textarea
              id="process-description"
              value={definition.description ?? ""}
              onChange={(event) => change((def) => setDescription(def, event.target.value))}
              className="text-foreground"
            />
            <FieldProblem id="process-description" problem={problems?.process.description} />
          </Field>
        </>
      }
      stack={
        <div className="flex flex-col gap-2">
          <DefinitionView
            definition={definition}
            sentences={report?.sentences ?? baseVersion?.sentences}
            level={2}
            card={(id) => <RequirementCard key={id} id={id} editing={editing} />}
            header={(stage, headingId) => (
              <PartCard
                section="stages"
                id={stage.id}
                editing={editing}
                fields={stageFields(editing)}
                heading={headingId}
              />
            )}
            milestone={(id) => (
              <PartCard
                section="milestones"
                id={id}
                editing={editing}
                fields={milestoneFields(editing)}
              />
            )}
            after={(stageId) => (
              <>
                <AddRequirement
                  stage={definition.stages?.find((s) => s.id === stageId) ?? null}
                  editing={editing}
                />
                {/* After the last stage, or among the requirements while there is none. */}
                {stageId === (definition.stages?.at(-1)?.id ?? null) &&
                  (definition.milestones.length ? (
                    <AddButton id="add-stage" onClick={() => addOne("stages")}>
                      Add stage
                    </AddButton>
                  ) : (
                    <p className="text-muted-foreground">
                      Stages complete at a milestone. Add a milestone first.
                    </p>
                  ))}
              </>
            )}
          />
          <AddButton id="add-milestone" onClick={() => addOne("milestones")}>
            Add milestone
          </AddButton>
        </div>
      }
      rail={
        <section
          aria-labelledby="report-heading"
          className="flex flex-col gap-1 xl:sticky xl:top-6 xl:w-80 xl:shrink-0"
        >
          <div className="flex items-baseline gap-2">
            <h2 id="report-heading" tabIndex={-1} className="font-medium outline-none">
              Verification report
            </h2>
            {late && <span className="text-xs text-muted-foreground">Checking</span>}
          </div>
          {problems ? (
            <>
              <p>Fix the fields marked to see the report.</p>
              {problems.other.map((message) => (
                <p key={message} className="text-destructive">
                  {message}
                </p>
              ))}
            </>
          ) : (
            report && (
              <>
                {blocking.length > 0 && (
                  <>
                    <h3 className="mt-2 font-medium">Blocks saving</h3>
                    <Findings findings={blocking} actionOf={actionOf} />
                  </>
                )}
                {(warnings.length > 0 || !blocking.length) && (
                  <Findings findings={warnings} actionOf={actionOf} />
                )}
              </>
            )
          )}
          {!online && (
            <p className="text-muted-foreground">You are offline. The report needs a connection.</p>
          )}
          <p role="status" className="sr-only">
            {!check.current || !report
              ? ""
              : (blocking[0]?.message ??
                (reason || draft.newer !== undefined ? "" : "You can save now."))}
          </p>
        </section>
      }
    />
  );
}
