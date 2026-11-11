import type { Finding, ProcessDefinition } from "@ofrecord/schemas";
import { useSuspenseQuery } from "@tanstack/react-query";
import { Link, useNavigate } from "@tanstack/react-router";
import { useEffect, useMemo, useState } from "react";
import { AddButton } from "@/components/add-button";
import {
  CardPanelSlot,
  cardFocus,
  cardId,
  nameFieldId,
  type OpenState,
  useCardStack,
} from "@/components/card-stack";
import { ErrorMessage } from "@/components/error-message";
import { Section } from "@/components/section";
import { useDefinitionCrumbs } from "@/components/shell/page-header";
import {
  useAskedRestore,
  useSaveRefusal,
  useVersionDraft,
  VersionEditor,
  VersionNote,
} from "@/components/version-editor";
import { useWide } from "@/hooks/use-wide";
import { ApiError } from "@/lib/api";
import { checksAt } from "@/lib/check-draft";
import { focusShown, useFocusOn } from "@/lib/focus";
import { counted, noun } from "@/lib/format";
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
  setDescription,
  setIntake,
  stackOf,
} from "@/lib/process-draft";
import { sameValue } from "@/lib/same-value";
import { formList, type Project } from "@/lib/tables";
import { useWrite } from "@/lib/writes";
import { INTAKE_CARD, SETTINGS_CARD } from "./card-ids";
import { CardPanel } from "./card-panel";
import { checkCardId } from "./check-card";
import { DocumentChecks, problemAction, reachTarget } from "./check-stack";
import { DefinitionView } from "./definition-view";
import {
  DescriptionLine,
  IntakeCard,
  ProcessSettingsCard,
  publishLine,
  useScratchStart,
} from "./editor-cards";
import { type Editing, milestoneFields, PartCard, stageFields, unnamed } from "./part-card";
import { useProcess } from "./process-page";
import { Changes, Findings, FindingsByLevel, ProcessReport } from "./report";
import { AddRequirementButton, RequirementCard } from "./requirement-card";
import { TryIt } from "./try-it";

/**
 * What the report's polite status says as it changes (AUT-X4): the first blocking finding with
 * how many block, else how many warnings and that publishing may go ahead; nothing while stale.
 */
const statusOf = (report: { findings: Finding[] } | undefined, held: boolean): string => {
  if (!report) return "";
  const of = (level: Finding["level"]) => report.findings.filter((f) => f.level === level);
  const [blocking, warnings] = [of("blocking"), of("warning")];
  if (blocking[0])
    return `${counted(blocking.length, "finding")} ${noun(blocking.length, "blocks", "block")} publishing. ${blocking[0].message}`;
  const warned = warnings.length ? `${counted(warnings.length, "warning")}. ` : "";
  return held ? warned.trim() : `${warned}You can publish now.`;
};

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

/**
 * What the palette adds: a step with no stage and one to each stage by name (N5), a stage once a
 * milestone exists, a milestone, and the way to the report.
 */
function paletteAdds(
  definition: ProcessDefinition,
  add: (stageId: string | null) => void,
  addOne: (section: Part) => void,
) {
  return [
    { id: "add-requirement", label: "Add step", run: () => add(null) },
    // A step to each stage from the palette, as its button there adds one (N5).
    ...(definition.stages ?? []).map((st) => ({
      id: `add-requirement-${st.id}`,
      label: `Add step to ${st.name || unnamed.stages}`,
      run: () => add(st.id),
    })),
    ...(definition.milestones.length > 0
      ? [{ id: "add-stage", label: "Add stage", run: () => addOne("stages") }]
      : []),
    { id: "add-milestone", label: "Add milestone", run: () => addOne("milestones") },
    {
      id: "report",
      label: "Verification report",
      run: () => focusShown(document.getElementById("report-heading")),
    },
  ];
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
    const answered = (check.answered?.[section] ?? []).find((p) => p.id === id);
    return (
      report?.sentences[section][id] ??
      // While a 400 stands, a part unchanged since the last answer keeps that answer's sentence
      // rather than losing it and getting it back, which would move every card under it (ST-1);
      // a stage's never names its steps, so a step joining it changes nothing it says.
      (sameValue(wordsOf(section, part), wordsOf(section, answered))
        ? check.answer?.sentences[section][id]
        : undefined) ??
      (sameValue(wordsOf(section, part), wordsOf(section, saved))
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
    ? "No changes to publish."
    : problems
      ? "Fix the marked fields to publish."
      : check.current && report?.blocking
        ? "Fix the blocking findings to publish."
        : null;
  const { stack, checkOpen, panelSlot, panel, over } = useEditorPanel(
    definition,
    rovingOrder(definition),
    focusOn,
    check.answer,
  );
  const { open } = stack;
  // A new part takes an id no version of the process held, so no case carries a decision onto it.
  const saved = versions.map((v) => v.definition);
  const add = (stageId: string | null) => {
    const id = mintId(definition, "requirement", saved);
    change((def) => addRequirement(def, id, stageId), {
      said: "Added a step",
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
  useScratchStart(process.current_version_id, changed, (intake) => {
    const id = mintId(definition, "requirement", saved);
    change((def) => addRequirement(setIntake(def, intake), id, null));
    open(id);
  });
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
    base,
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
      confirmation={publishLine(process.current_version_id, draft.baseNumber)}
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
      adds={paletteAdds(definition, add, addOne)}
      cards={[
        { id: INTAKE_CARD, label: "Intake", open: () => open(INTAKE_CARD) },
        ...(["requirements", "stages", "milestones"] as const).flatMap((section) =>
          (definition[section] ?? []).map((p) => ({
            id: p.id,
            label: p.name || unnamed[section],
            open: () => open(p.id),
          })),
        ),
        { id: SETTINGS_CARD, label: "Process settings", open: () => open(SETTINGS_CARD) },
      ]}
      // From the latest answer, kept while the next is read, so the count never leaves and returns
      // with each check (review S3).
      findings={
        report
          ? {
              blocking: blocking.length,
              warnings: report.findings.filter((f) => f.level === "warning").length,
            }
          : undefined
      }
      head={
        <DescriptionLine
          value={definition.description ?? ""}
          problem={own.description}
          onChange={(text) => change((def) => setDescription(def, text))}
        />
      }
      stack={
        <CardPanelSlot.Provider value={panelSlot}>
          <div className="flex flex-col gap-2">
            <IntakeCard
              editing={editing}
              forms={forms}
              problem={own.intake}
              unavailable={report?.checks_unavailable}
            />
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
            <ProcessSettingsCard editing={editing} problems={own} />
          </div>
        </CardPanelSlot.Provider>
      }
      panel={over}
      overlay={<CardPanel {...panel} />}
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
              {statusOf(check.current ? report : undefined, !!reason || draft.newer !== undefined)}
            </p>
          </section>
          {/* Beside the stack, never above the card being edited (authoring A20), and under the report, so
              what it adds as the draft changes moves neither the report nor the card (review S3). */}
          {/* From the latest answer, muted while the next is read, never taken away meanwhile (review S3). */}
          {changed && report && report.changes.length > 0 && (
            <Section title="What changes">
              <div
                aria-busy={!check.current}
                className={check.current ? undefined : "text-muted-foreground"}
              >
                <Changes changes={report.changes} />
              </div>
            </Section>
          )}
          <VersionNote draft={draft} />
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

/** One roving order over the stack: each stage's heading, then its requirements; then the milestones. */
const rovingOrder = (definition: ProcessDefinition) =>
  [INTAKE_CARD]
    .concat(
      stackOf(definition).flatMap((g) => [...(g.stage ? [g.stage.id] : []), ...g.tiers.flat()]),
    )
    .concat(
      definition.milestones.map((m) => m.id),
      SETTINGS_CARD,
    );

/**
 * The editor's side panel (docs/client/process-editor.md, The process editor): one card open at a
 * time, a part's or a document's check's, which opening either closes; a part removed while open
 * closes it, so its Undo brings back its row, focused, and a phone's sheet never comes back over
 * the page on its own. Answers the stack, the checks' open state, the panel's element for the
 * cards, and what `CardPanel` takes.
 */
function useEditorPanel(
  definition: ProcessDefinition,
  order: string[],
  focusOn: (id: string) => void,
  answer: { changes: string[]; change_parts: (string | null)[] } | undefined,
) {
  const [openId, setOpenId] = useState<string | null>(null);
  const [checkId, setCheckId] = useState<string | null>(null);
  const docCheck = documentCheckShown(definition, checkId);
  const stack = useCardStack(order, focusOn, [
    openId,
    (id) => {
      setOpenId(id);
      if (id && checkId?.startsWith(DOCUMENT_CHECK)) setCheckId(null);
    },
  ]);
  const checkOpen: OpenState = [
    checkId,
    (id) => {
      setCheckId(id);
      if (id?.startsWith(DOCUMENT_CHECK)) setOpenId(null);
    },
  ];
  const [slot, setSlot] = useState<HTMLElement | null>(null);
  const [top, setTop] = useState<HTMLElement | null>(null);
  const panelSlot = useMemo(() => ({ slot, top }), [slot, top]);
  const wide = useWide("lg");
  const shownId = openId !== null && order.includes(openId) ? openId : null;
  useEffect(() => {
    if (openId !== null && shownId === null) setOpenId(null);
  }, [openId, shownId]);
  const onClose = () => {
    if (shownId) stack.close(shownId);
    else if (docCheck) {
      setCheckId(null);
      focusOn(cardId(docCheck));
    }
  };
  // The part before and after the open one, in the stack's order (K and J).
  const at = shownId ? order.indexOf(shownId) : -1;
  // A step opens the part without moving focus into its fields (`CardPanel` keeps it, R2-S2).
  const stepTo = (id: string | undefined) => (id ? () => setOpenId(id) : undefined);
  return {
    stack,
    checkOpen,
    // The overlay over the rail, which the header's count closes to reach the report.
    over: { open: (shownId !== null || docCheck !== null) && wide, close: onClose },
    panelSlot,
    panel: {
      open: shownId !== null || docCheck !== null,
      title: shownId ? panelTitleOf(definition, shownId) : "Check",
      wide,
      onClose,
      setSlot,
      setTop,
      changes: (answer?.changes ?? []).filter(
        (_, i) => shownId && answer?.change_parts[i] === shownId,
      ),
      steps: {
        previous: at > 0 ? stepTo(order[at - 1]) : undefined,
        next: at >= 0 ? stepTo(order[at + 1]) : undefined,
        at: at + 1,
        of: order.length,
      },
      initialFocus: () => document.getElementById(nameFieldId(shownId ?? docCheck ?? "")),
    },
  };
}

/** A document's check open (its card id), while the draft still holds it; else null. */
function documentCheckShown(definition: ProcessDefinition, checkId: string | null) {
  if (!checkId?.startsWith(DOCUMENT_CHECK)) return null;
  const held = (definition.documentTypes ?? []).some((t) =>
    checksAt(definition, { section: "documentTypes", id: t.type }).some(
      (c) => checkCardId({ section: "documentTypes", id: t.type }, c.id) === checkId,
    ),
  );
  return held ? checkId : null;
}

/** The first part of a document check's card id (`checkCardId`), which opens apart from any part. */
const DOCUMENT_CHECK = "check-documentTypes-";

/** The side panel's title: the open part's name, as Linear's peek and Attio's overlay title the item. */
function panelTitleOf(definition: ProcessDefinition, id: string): string {
  if (id === INTAKE_CARD) return "Intake";
  if (id === SETTINGS_CARD) return "Process settings";
  for (const section of ["requirements", "stages", "milestones"] as const) {
    const part = (definition[section] ?? []).find((p) => p.id === id);
    if (part) return part.name || unnamed[section];
  }
  return unnamed.requirements;
}

/** What a part's sentence is made of: a stage's all but the steps it holds. */
const wordsOf = (section: PartKind, part: object | undefined) => {
  if (section !== "stages" || !part) return part;
  const { requirements: _, ...words } = part as { requirements?: unknown };
  return words;
};
