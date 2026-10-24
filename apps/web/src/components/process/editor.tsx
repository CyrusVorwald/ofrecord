import type { Finding, ProcessDefinition } from "@ofrecord/schemas";
import { operations } from "@ofrecord/schemas/operations";
import { NativeSelectOption } from "@ofrecord/ui/components/native-select";
import { useSuspenseQuery } from "@tanstack/react-query";
import { Link, useNavigate } from "@tanstack/react-router";
import { useState } from "react";
import { AddButton, cardFocus, nameFieldId, useCardStack } from "@/components/card-stack";
import { ErrorMessage } from "@/components/error-message";
import { Select, TextareaField } from "@/components/fields";
import { Section } from "@/components/section";
import { useDefinitionCrumbs } from "@/components/shell/page-header";
import {
  useAskedRestore,
  useSaveRefusal,
  useVersionDraft,
  VersionEditor,
} from "@/components/version-editor";
import { ApiError } from "@/lib/api";
import { focusShown, useFocusOn } from "@/lib/focus";
import { keys } from "@/lib/keys";
import { useOnline } from "@/lib/online";
import { usePendingIndicator } from "@/lib/pending";
import { findingTarget, marked, useProcessCheck } from "@/lib/process-check";
import {
  addPart,
  addRequirement,
  kindOf,
  mintId,
  type Part,
  type PartKind,
  renewId,
  retiredHere,
  sameDefinition,
  setDescription,
  setImpact,
  setIntake,
  stackOf,
} from "@/lib/process-draft";
import { formList, type Project } from "@/lib/tables";
import { useWrite } from "@/lib/writes";
import { DocumentChecks, FormChecks, problemAction, reachTarget } from "./check-stack";
import { DefinitionView } from "./definition-view";
import { type Editing, milestoneFields, PartCard, stageFields, unnamed } from "./part-card";
import { useProcess } from "./process-page";
import { RemindersField } from "./reminders-field";
import { Changes, Findings, FindingsByLevel, ProcessReport } from "./report";
import { AddRequirementButton, RequirementCard } from "./requirement-card";
import { ProcessImpact } from "./requirement-settings";
import { TryIt } from "./try-it";

/** The editor, once a restore the address names has been asked about where a draft is kept. */
export function EditProcess({ project, slug, restore, replace }: EditProcessProps) {
  const { restore: asked, question } = useAskedRestore(
    "process",
    useProcess(project, slug).process.id,
    restore,
    replace === true,
  );
  return question || <ProcessEditor project={project} slug={slug} restore={asked} />;
}

/** The editor's page: the process by its slug, and an earlier version's number to restore (AU-3). */
interface EditProcessProps {
  project: Project;
  slug: string;
  restore?: number | undefined;
  /** The version page already asked before replacing a kept draft. */
  replace?: boolean | undefined;
}

// biome-ignore lint/complexity/noExcessiveCognitiveComplexity: baseline 2026-10-05 (tools/quality-baseline.json)
function ProcessEditor({ project, slug, restore }: EditProcessProps) {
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
    // And what uses each attribute, which a version's parts change (review N6).
    invalidates: [
      keys.lists("processes", { project_id: project.id }),
      keys.lists("attribute-uses"),
    ],
  });
  const draft = useVersionDraft(
    "process",
    process.id,
    process.current_version_id,
    versions,
    definitionOf,
    save,
    restore,
  );
  const { value: definition, base, changed } = draft;
  // An edit answers a refused save, which the check judges again as the draft stands.
  const change: typeof draft.change = (edit, act) => {
    draft.change(edit, act);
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
      (sameDefinition(part, saved) ? baseVersion?.sentences[section][id] : undefined) ??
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
  const checkOpen = useState<string | null>(null);
  // A new part takes an id no version of the process held, so no case carries a decision onto it.
  const saved = versions.map((v) => v.definition);
  const add = (stageId: string | null) => {
    const id = mintId(definition, "requirement", saved);
    change((def) => addRequirement(def, id, stageId), {
      said: "Added a requirement",
      redoFocus: cardFocus(id),
    });
    open(id);
  };
  const addOne = (section: Part) => {
    const id = mintId(definition, section === "stages" ? "stage" : "milestone", saved);
    change((def) => addPart(def, section, id), {
      said: section === "stages" ? "Added a stage" : "Added a milestone",
      redoFocus: cardFocus(id),
    });
    open(id);
  };
  const renew = (section: PartKind, id: string) => {
    const to = mintId(definition, kindOf[section], saved);
    change((def) => renewId(def, section, id, to));
    open(to);
    focusOn(nameFieldId(to));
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
    problems: problems ?? [],
    findings: report?.findings ?? [],
    checkOpen,
    saved: baseVersion?.definition,
    retired: (section, id) => retiredHere(definition, section, id, saved, baseVersion?.definition),
    renew,
    offered: (id) => check.answer?.outcomes[id],
    holders: check.answer?.role_holders,
  };
  const own = marked(editing.problems);
  const actionOf = (finding: Finding) => {
    const target = findingTarget(finding, definition);
    return target ? () => reachTarget(target, editing) : undefined;
  };
  const late = usePendingIndicator(check.checking && online);
  const blocking = report?.findings.filter((f) => f.level === "blocking") ?? [];
  return (
    <VersionEditor
      crumbs={useDefinitionCrumbs(project, crumb, "Edit")}
      name={process.name}
      refusal={refusal}
      back={(p) => (
        <Link to="/projects/$projectSlug/processes/$processSlug" params={params} {...p} />
      )}
      confirmation={operations["save-process-version"].confirmation}
      draft={draft}
      save={save}
      reason={reason}
      disabled={!check.current}
      onSave={() =>
        save.mutate(
          {
            project_id: project.id,
            process_id: process.id,
            definition,
            base_version_id: base,
            ...draft.restoring,
          },
          { onSuccess: leave },
        )
      }
      onLeave={() => void leave()}
      see={(number, p) => (
        <Link
          to="/projects/$projectSlug/processes/$processSlug/versions/$number"
          params={{ ...params, number: String(number) }}
          {...p}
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
        { id: "add-requirement", label: "Add requirement", run: () => add(null) },
        ...(definition.milestones.length > 0
          ? [{ id: "add-stage", label: "Add stage", run: () => addOne("stages") }]
          : []),
        { id: "add-milestone", label: "Add milestone", run: () => addOne("milestones") },
        {
          id: "report",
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
            problem={own.intake}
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
          <FormChecks editing={editing} forms={forms} unavailable={report?.checks_unavailable} />
          <TextareaField
            id="process-description"
            label="Description"
            problem={own.description}
            value={definition.description ?? ""}
            onChange={(event) => change((def) => setDescription(def, event.target.value))}
          />
          <RemindersField definition={definition} change={change} problems={own} />
          <ProcessImpact
            impact={definition.impact}
            onChange={(triggers) => change((def) => setImpact(def, triggers))}
          />
        </>
      }
      stack={
        <div className="flex flex-col gap-2">
          <DefinitionView
            definition={definition}
            sentences={report?.sentences ?? baseVersion?.sentences}
            level={2}
            card={(id) => <RequirementCard key={id} id={id} editing={editing} />}
            before={<DocumentChecks editing={editing} />}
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
                <AddRequirementButton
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
        <div className="flex flex-col gap-4 xl:sticky xl:top-6 xl:w-80 xl:shrink-0">
          <section aria-labelledby="report-heading" className="flex flex-col gap-1">
            <div className="flex items-baseline gap-2">
              <h2 id="report-heading" tabIndex={-1} className="font-medium outline-none">
                Verification report
              </h2>
              {late && <span className="text-xs text-muted-foreground">Checking</span>}
            </div>
            {problems ? (
              <>
                <p>Fix the marked fields to see the report.</p>
                <div className="text-destructive">
                  <Findings findings={problems} actionOf={(p) => problemAction(p, editing)} />
                </div>
              </>
            ) : (
              report && (
                <FindingsByLevel
                  findings={report.findings.filter((f) => f.level !== "ok")}
                  actionOf={actionOf}
                />
              )
            )}
            {!online && (
              <p className="text-muted-foreground">
                You are offline. The report needs a connection.
              </p>
            )}
            <p role="status" className="sr-only">
              {!check.current || !report
                ? ""
                : (blocking[0]?.message ??
                  (reason || draft.newer !== undefined ? "" : "You can save now."))}
            </p>
          </section>
          <TryIt
            projectId={project.id}
            projectSlug={project.slug}
            objectId={process.object_id}
            processId={process.id}
            definition={definition}
            refusal={refusal}
            blocking={blocking.length}
            skipped={editing.findings.filter((f) => f.code === "never-applies")}
            checked={report}
          />
        </div>
      }
    />
  );
}
