import type { Finding, ProcessDefinition } from "@ofrecord/schemas";
import { operations } from "@ofrecord/schemas/operations";
import { Button, buttonVariants } from "@ofrecord/ui/components/button";
import { Field, FieldLabel } from "@ofrecord/ui/components/field";
import { NativeSelectOption } from "@ofrecord/ui/components/native-select";
import { Textarea } from "@ofrecord/ui/components/textarea";
import { useSuspenseQuery } from "@tanstack/react-query";
import { Link, useNavigate } from "@tanstack/react-router";
import { type ReactElement, useCallback, useMemo, useRef, useState } from "react";
import { CommandButton } from "@/components/command-button";
import { NotHere } from "@/components/empty-states";
import { ErrorMessage } from "@/components/error-message";
import { FieldProblem } from "@/components/field-problem";
import { InlineConfirm } from "@/components/inline-confirm";
import { usePaletteGroups } from "@/components/shell/command-palette";
import { PageHeader } from "@/components/shell/page-header";
import { useListNavigation } from "@/hooks/use-list-navigation";
import { ApiError } from "@/lib/api";
import { focusShown, useFocusOn } from "@/lib/focus";
import { keys } from "@/lib/keys";
import { useOnline } from "@/lib/online";
import { usePendingIndicator } from "@/lib/pending";
import { findingTarget, useProcessCheck } from "@/lib/process-check";
import {
  addRequirement,
  mintId,
  sameDefinition,
  setDescription,
  setIntake,
  stackOf,
} from "@/lib/process-draft";
import { clearDraft, loadDraft, storeDraft } from "@/lib/process-drafts";
import { mayRun, useSession } from "@/lib/session";
import { formList, type ProcessListItem, type ProcessVersion, type Project } from "@/lib/tables";
import { useWrite } from "@/lib/writes";
import { DefinitionView, milestoneCardId } from "./definition-view";
import { useProcess, useProcessCrumbs } from "./process-page";
import { Findings, ProcessReport } from "./report";
import {
  AddRequirement,
  cardId,
  type Editing,
  nameFieldId,
  RequirementCard,
  Select,
} from "./requirement-card";

type Crumbs = { label: string; link?: ReactElement }[];

export function EditProcess({ project, slug }: { project: Project; slug: string }) {
  const session = useSession();
  const { process, versions, params } = useProcess(project, slug);
  const crumbs = useProcessCrumbs(project, process, "Edit");
  const refusal = project.archived_at
    ? "This project is archived"
    : !mayRun(session, "save-process-version", project.id)
      ? "You cannot edit this process"
      : null;
  if (!refusal)
    return (
      <ProcessEditor project={project} process={process} versions={versions} crumbs={crumbs} />
    );
  return (
    <>
      <PageHeader crumbs={crumbs} />
      <NotHere
        title={refusal}
        back={
          <Link
            to="/projects/$projectSlug/processes/$processSlug"
            params={params}
            className={buttonVariants({ variant: "outline", touch: true })}
          >
            Back to {process.name}
          </Link>
        }
      />
    </>
  );
}

type Definition = ProcessDefinition;

function ProcessEditor({
  project,
  process,
  versions,
  crumbs,
}: {
  project: Project;
  process: ProcessListItem;
  versions: ProcessVersion[];
  crumbs: Crumbs;
}) {
  const session = useSession();
  const navigate = useNavigate();
  const online = useOnline();
  const focusOn = useFocusOn();
  const params = { projectSlug: project.slug, processSlug: process.slug };
  const forms = useSuspenseQuery(formList(project.id)).data.items.filter((f) => !f.archived_at);
  const starter: Definition = {
    schemaVersion: 2,
    name: process.name,
    intake: "",
    requirements: [],
    milestones: [],
  };
  const definitionOf = (versionId: string | null) =>
    versions.find((v) => v.id === versionId)?.definition ?? starter;
  const [stored] = useState(() => loadDraft(session, process.id));
  const [base, setBase] = useState(stored ? stored.base_version_id : process.current_version_id);
  const [definition, setDefinition] = useState(
    () => stored?.definition ?? structuredClone(definitionOf(process.current_version_id)),
  );
  const baseVersion = versions.find((v) => v.id === base);
  const changed = !sameDefinition(definition, definitionOf(base));
  const save = useWrite("save-process-version", {
    invalidates: [keys.lists("processes", { project_id: project.id })],
  });
  const keepOn = (next: Definition, on: string | null) =>
    storeDraft(session, process.id, { base_version_id: on, definition: next }, definitionOf(on));
  const change = (edit: (def: Definition) => Definition) => {
    const next = edit(definition);
    keepOn(next, base);
    if (save.isError) save.reset();
    setDefinition(next);
  };

  // A version saved since the draft began, by someone else; with nothing changed, the draft
  // simply moves onto it.
  const current = versions.find((v) => v.id === process.current_version_id);
  const newer =
    base !== process.current_version_id && !save.isPending && !save.isSuccess ? current : undefined;
  if (newer && !changed) {
    setBase(newer.id);
    setDefinition(structuredClone(newer.definition));
  }
  const keep = () => {
    if (!newer) return;
    setBase(newer.id);
    keepOn(definition, newer.id);
    save.reset();
    focusOn("editor-heading");
  };

  const check = useProcessCheck(process, definition);
  const refusal = save.error instanceof ApiError ? save.error.refusal?.code : undefined;
  const problems = check.problems;
  const report = check.answer;
  const sentenceOf = (id: string) =>
    report?.sentences.requirements[id] ??
    baseVersion?.sentences.requirements[id] ??
    (definition.requirements.find((r) => r.id === id)?.name || "Unnamed requirement");
  const leave = async () => {
    clearDraft(session, process.id);
    await navigate({ to: "/projects/$projectSlug/processes/$processSlug", params });
    const heading = document.getElementById("process-heading");
    heading?.closest("main")?.scrollTo?.({ top: 0 });
    focusShown(heading);
  };
  const send = () =>
    save.mutate(
      { project_id: project.id, process_id: process.id, definition, base_version_id: base },
      { onSuccess: leave },
    );
  const next = (baseVersion?.version_number ?? 0) + 1;
  const reason = !changed
    ? "No changes to save."
    : problems
      ? "Fix the fields marked to save."
      : check.current && report?.blocking
        ? "Fix the blocking findings to save."
        : null;
  const [discarding, setDiscarding] = useState(false);
  const [openId, setOpenId] = useState<string | null>(null);

  const order = stackOf(definition).flatMap((g) => g.tiers.flat());
  const open = useCallback(
    (id: string) => {
      setOpenId(id);
      focusOn(nameFieldId(id));
    },
    [focusOn],
  );
  const { itemProps } = useListNavigation(order, open);
  const add = (stageId: string | null) => {
    const id = mintId(definition, "");
    change((def) => addRequirement(def, id, stageId));
    open(id);
  };
  // The palette's groups outlive a render; its Add requirement adds to the draft as it stands.
  const adding = useRef(add);
  adding.current = add;
  const editing: Editing = {
    projectId: project.id,
    definition,
    change,
    add,
    sentenceOf,
    openId,
    open,
    close: (id) => {
      setOpenId(null);
      focusOn(cardId(id));
    },
    focusOn,
    problems: problems?.requirements ?? {},
    findings: report?.findings ?? [],
    itemProps,
  };
  const actionOf = (finding: Finding) => {
    const target = findingTarget(finding, definition);
    if (!target) return undefined;
    return target.section === "requirements"
      ? () => open(target.id)
      : () => focusShown(document.getElementById(milestoneCardId(target.id)));
  };
  usePaletteGroups(
    useMemo(
      () => [
        {
          value: "Edit",
          items: [
            { value: "add-requirement", label: "Add requirement", run: () => adding.current(null) },
            {
              value: "report",
              label: "Verification report",
              run: () => focusShown(document.getElementById("report-heading")),
            },
            ...(changed
              ? [{ value: "discard", label: "Discard changes", run: () => setDiscarding(true) }]
              : []),
          ],
        },
        {
          value: "Requirements",
          items: definition.requirements.map((r) => ({
            value: `requirement-${r.id}`,
            label: `Go to ${r.name}`,
            run: () => open(r.id),
          })),
        },
      ],
      [changed, definition.requirements, open],
    ),
  );

  const late = usePendingIndicator(check.checking && online);
  const blocking = report?.findings.filter((f) => f.level === "blocking") ?? [];
  const warnings = report?.findings.filter((f) => f.level === "warning") ?? [];
  return (
    <>
      <PageHeader
        crumbs={crumbs}
        actions={
          <>
            {changed && (
              <Button
                id="discard-changes"
                variant="ghost"
                touch
                aria-expanded={discarding}
                aria-label="Discard changes"
                onClick={() => setDiscarding(true)}
              >
                Discard<span className="max-md:hidden">changes</span>
              </Button>
            )}
            <CommandButton
              pending={save.isPending}
              disabled={reason !== null || !check.current || !!newer}
              aria-label={save.isPending ? undefined : `Save as version ${next}`}
              aria-describedby={reason ? "save-confirmation save-reason" : "save-confirmation"}
              onClick={send}
              touch
            >
              Save<span className="max-md:hidden">as version {next}</span>
            </CommandButton>
          </>
        }
      />
      <div className="flex flex-col gap-6 px-4 py-6 text-sm md:px-8 xl:flex-row xl:items-start">
        <div className="flex max-w-3xl min-w-0 flex-col gap-6 xl:flex-1">
          <div className="flex flex-col gap-4">
            <div className="flex flex-col gap-1">
              <h1
                id="editor-heading"
                tabIndex={-1}
                className="min-w-0 text-xl font-semibold tracking-tight break-words outline-none"
              >
                {process.name}
              </h1>
              <p id="save-confirmation" className="text-xs text-muted-foreground">
                {operations["save-process-version"].confirmation}
              </p>
              {reason && (
                <p id="save-reason" className="text-xs text-muted-foreground">
                  {reason}
                </p>
              )}
            </div>
            {discarding && (
              <InlineConfirm
                text={`Discard your changes to ${process.name}.`}
                action="Discard changes"
                onConfirm={() => void leave()}
                onCancel={() => {
                  setDiscarding(false);
                  focusOn("discard-changes");
                }}
              />
            )}
            {save.error && refusal !== "process-changed" && (
              <div className="flex flex-col gap-2">
                <ErrorMessage error={save.error} />
                {save.error instanceof ApiError && save.error.report && (
                  <ProcessReport report={save.error.report} headingLevel={2} />
                )}
              </div>
            )}
            {newer && (
              <div role="status" className="flex flex-col gap-2">
                <p>
                  Your changes are based on{" "}
                  {baseVersion ? `version ${baseVersion.version_number}` : "no version"}; version{" "}
                  {newer.version_number} is now current.
                </p>
                <div className="flex flex-wrap items-center gap-3">
                  <Button variant="outline" size="sm" touch onClick={keep}>
                    Keep my changes
                  </Button>
                  <Link
                    to="/projects/$projectSlug/processes/$processSlug/versions/$number"
                    params={{ ...params, number: String(newer.version_number) }}
                    className="text-foreground underline underline-offset-4 max-md:py-3"
                  >
                    See version {newer.version_number}
                  </Link>
                </div>
              </div>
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
                <NativeSelectOption value={definition.intake}>
                  {definition.intake}
                </NativeSelectOption>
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
          </div>
          <DefinitionView
            definition={definition}
            sentences={report?.sentences ?? baseVersion?.sentences}
            level={2}
            card={(id) => <RequirementCard key={id} id={id} editing={editing} />}
            after={(stageId) => (
              <AddRequirement
                stage={definition.stages?.find((s) => s.id === stageId) ?? null}
                editing={editing}
              />
            )}
          />
        </div>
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
              : (blocking[0]?.message ?? (reason || newer ? "" : "You can save now."))}
          </p>
        </section>
      </div>
    </>
  );
}
