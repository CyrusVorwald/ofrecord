import { operations } from "@ofrecord/schemas/operations";
import { slugOf } from "@ofrecord/schemas/slug";
import { Collapsible, CollapsibleContent } from "@ofrecord/ui/components/collapsible";
import { NativeSelectOption } from "@ofrecord/ui/components/native-select";
import { Tabs, TabsContent, TabsList, TabsTrigger } from "@ofrecord/ui/components/tabs";
import { useForm } from "@tanstack/react-form";
import { useQuery, useSuspenseQuery } from "@tanstack/react-query";
import { Link, useNavigate } from "@tanstack/react-router";
import { useId, useState } from "react";
import { CommandButton } from "@/components/command-button";
import { DisclosureTrigger } from "@/components/disclosure-trigger";
import { ErrorMessage } from "@/components/error-message";
import { Select, selectOptions, TextField, useProblems } from "@/components/fields";
import { DialogForm } from "@/components/form-dialog";
import { textLink } from "@/components/tab-link";
import type { Output } from "@/lib/api";
import { focusShown } from "@/lib/focus";
import { noun } from "@/lib/format";
import { keys } from "@/lib/keys";
import { mayRun, useSession } from "@/lib/session";
import {
  type ProcessListItem,
  type Project,
  processList,
  roleList,
  templateList,
} from "@/lib/tables";
import { useWrite } from "@/lib/writes";
import { NewDefinition } from "./definition-section";
import { useOfflineReason } from "./settings-layout";

type Template = Output<"list-templates">["items"][number];

/** The scratch form's id, whose Name the dialog focuses as it opens. */
const NEW_PROCESS = "new-process";
export const NEW_PROCESS_NAME = `${NEW_PROCESS}-name`;

/** The process page's heading, focused as it opens. */
const openProcess = async (
  navigate: ReturnType<typeof useNavigate>,
  project: Project,
  processSlug: string,
) => {
  await navigate({
    to: "/projects/$projectSlug/processes/$processSlug",
    params: { projectSlug: project.slug, processSlug },
  });
  focusShown(document.getElementById("process-heading"));
};

/**
 * New process (AU-12, authoring A1, A5, A6): one dialog, never a wizard (principle 11), as Zapier
 * offers Start from scratch beside its templates and Tally's empty form is its chooser. Start from
 * scratch first, its name focused; a template, read before it is enabled; or a copy of a process.
 */
export function NewProcess({
  project,
  objects,
  processes,
}: {
  project: Project;
  objects: { id: string; name: string }[];
  processes: ProcessListItem[];
}) {
  const session = useSession();
  const templates = mayRun(session, "enable-template", project.id);
  const copies = processes.filter((p) => !p.archived_at && p.current_version_id);
  return (
    // One height for every tab, so the dialog does not jump as one is chosen (review N9).
    <Tabs defaultValue="scratch" className="gap-4 md:min-h-96">
      <TabsList variant="line" className="-ml-1.5">
        <TabsTrigger value="scratch" className="pointer-coarse:h-11">
          Start from scratch
        </TabsTrigger>
        {templates && (
          <TabsTrigger value="template" className="pointer-coarse:h-11">
            From a template
          </TabsTrigger>
        )}
        {copies.length > 0 && (
          <TabsTrigger value="copy" className="pointer-coarse:h-11">
            Copy a process
          </TabsTrigger>
        )}
      </TabsList>
      <TabsContent value="scratch">
        <FromScratch project={project} objects={objects} />
      </TabsContent>
      {templates && (
        <TabsContent value="template">
          <FromTemplate project={project} />
        </TabsContent>
      )}
      {copies.length > 0 && (
        <TabsContent value="copy">
          <CopyProcess project={project} processes={copies} />
        </TabsContent>
      )}
    </Tabs>
  );
}

/**
 * Start from scratch (authoring A6): a name, and nothing else. The process makes its own object
 * and an intake form asking for its Name, and its editor opens with that form taken in and one
 * step to name. Under More, a process about records that already exist chooses their object.
 */
function FromScratch({
  project,
  objects,
}: {
  project: Project;
  objects: { id: string; name: string }[];
}) {
  const navigate = useNavigate();
  const create = useWrite("create-process", {
    invalidates: [
      keys.lists("processes", { project_id: project.id }),
      keys.lists("objects"),
      keys.lists("forms"),
    ],
  });
  return (
    <NewDefinition
      id={NEW_PROCESS}
      label="New process"
      prefix="process"
      act="Create process"
      write={create}
      extra={[
        {
          path: "object_id",
          at: "more",
          initial: "",
          field: ({ id: fieldId, value, onChange, problem }) => (
            <Select
              id={fieldId}
              label="Its cases are about"
              value={value}
              onChange={onChange}
              problem={problem}
              className="md:w-auto"
            >
              <NativeSelectOption value="">A new object named after it</NativeSelectOption>
              {selectOptions(objects.map((o) => [o.id, o.name]))}
            </Select>
          ),
        },
      ]}
      onSubmit={({ name, slug, extra }) =>
        create.mutate(
          {
            project_id: project.id,
            name,
            slug,
            ...(extra.object_id ? { object_id: extra.object_id } : {}),
          },
          {
            onSuccess: async (process) => {
              await navigate({
                to: "/projects/$projectSlug/processes/$processSlug/edit",
                params: { projectSlug: project.slug, processSlug: process.slug },
                state: process.intake_form_slug ? { startIntake: process.intake_form_slug } : {},
              });
            },
          },
        )
      }
    />
  );
}

/** The templates the project may enable, each read before it is enabled (AU-12). */
function FromTemplate({ project }: { project: Project }) {
  const templates = useSuspenseQuery(templateList(project.id)).data.items;
  return (
    <ul aria-label="Templates" className="flex flex-col divide-y">
      {templates.map((t) => (
        <TemplateRow key={t.slug} template={t} project={project} />
      ))}
    </ul>
  );
}

/**
 * A template: its name and description, who reviews, and its steps in the engine's sentences under
 * "What it does" (AU-12), read before it is enabled; where its reviews or approvals are kept from
 * their submitter, whom to ask if that leaves no one, saying where the role chosen already decides
 * one (authoring A2); then Enable, described by the registry's confirmation, which opens the new
 * process's page, whose report says what it found (A3). An enabled one says so, with its page.
 */
function TemplateRow({ template: t, project }: { template: Template; project: Project }) {
  const id = useId();
  const navigate = useNavigate();
  const [fallback, setFallback] = useState("");
  const known = useQuery(roleList).data?.items.map((r) => r.name) ?? [];
  const roles = [...new Set([...t.installs.roles, ...known])];
  const offline = useOfflineReason();
  const enable = useWrite("enable-template", {
    invalidates: [
      templateList(project.id).queryKey,
      keys.lists("processes", { project_id: project.id }),
      keys.lists("objects"),
      keys.lists("roles"),
      keys.lists("forms"),
      keys.lists("policies"),
    ],
  });
  const enabled = useQuery({
    ...processList(project.id),
    select: (page) => page.items.find((p) => p.id === t.enabled_process_id),
    enabled: t.enabled_process_id !== null,
  }).data;
  const decides = t.fallback_requirements.filter((r) => r.role === fallback).map((r) => r.name);
  return (
    <li className="flex flex-col gap-2 py-3 first:pt-0">
      <div className="flex items-start justify-between gap-3 max-md:flex-col">
        <div className="flex min-w-0 flex-col gap-1">
          <h3 className="font-medium">{t.name}</h3>
          <p className="text-muted-foreground">{t.description}</p>
          {t.who_reviews && !t.enabled_process_id && (
            <p>
              <span className="font-medium">Who reviews?</span> {t.who_reviews}
            </p>
          )}
        </div>
        {t.enabled_process_id ? (
          <span className="flex shrink-0 items-center gap-3">
            <span>Enabled</span>
            {enabled && (
              <Link
                to="/projects/$projectSlug/processes/$processSlug"
                params={{ projectSlug: project.slug, processSlug: enabled.slug }}
                className={textLink}
              >
                Open process
              </Link>
            )}
          </span>
        ) : (
          <CommandButton
            write={enable}
            showError={false}
            aria-describedby={offline ? `${id}-confirmation ${offline}` : `${id}-confirmation`}
            onClick={() =>
              enable.mutate(
                {
                  project_id: project.id,
                  template: t.slug,
                  ...(fallback ? { fallback_role: fallback } : {}),
                },
                { onSuccess: (done) => openProcess(navigate, project, done.process.slug) },
              )
            }
            touch
            className="shrink-0 max-md:w-full"
          >
            Enable
          </CommandButton>
        )}
      </div>
      <Collapsible className="flex flex-col gap-1">
        <DisclosureTrigger>What it does</DisclosureTrigger>
        <CollapsibleContent>
          <ol
            aria-label={`The steps of ${t.name}`}
            className="flex list-decimal flex-col gap-1 pl-5"
          >
            {t.requirement_sentences.map((sentence, i) => (
              <li
                // biome-ignore lint/suspicious/noArrayIndexKey: two steps may read alike, so each is its place in the order (review N4)
                key={i}
              >
                {sentence}
              </li>
            ))}
          </ol>
        </CollapsibleContent>
      </Collapsible>
      {t.asks_fallback && !t.enabled_process_id && (
        <div className="max-w-xs">
          <Select
            id={`${id}-fallback`}
            label="If no one else may decide"
            value={fallback}
            onChange={setFallback}
            description={
              decides.length
                ? `${fallback} already decides ${decides.join(" and ")}, so ${noun(decides.length, "its", "their")} warning stays.`
                : "Asked when separation of duties leaves no one else to review or approve, as when the person who started a case is its only reviewer."
            }
          >
            <NativeSelectOption value="">Wait for someone</NativeSelectOption>
            {selectOptions(roles.map((r) => [r, r]))}
          </Select>
        </div>
      )}
      {!t.enabled_process_id && (
        <p id={`${id}-confirmation`} className="text-muted-foreground">
          {operations["enable-template"].confirmation.replace("{template}", t.name)}
        </p>
      )}
      {enable.error && <ErrorMessage error={enable.error} />}
    </li>
  );
}

/**
 * Copy a process (AU-12, with AU-4's duplicate): which process, and the copy's name, whose
 * address follows it; the copy's page opens.
 */
function CopyProcess({ project, processes }: { project: Project; processes: ProcessListItem[] }) {
  const id = useId();
  const navigate = useNavigate();
  const duplicate = useWrite("duplicate-process", {
    invalidates: [keys.lists("processes", { project_id: project.id })],
  });
  const form = useForm({
    defaultValues: { process_id: processes[0]?.id ?? "", name: "" },
    onSubmit: ({ value }) =>
      duplicate.mutate(
        {
          project_id: project.id,
          process_id: value.process_id,
          name: value.name,
          slug: value.name.trim() ? slugOf(value.name, "process") : "",
        },
        { onSuccess: (copy) => openProcess(navigate, project, copy.slug) },
      ),
  });
  const { problems, unshown } = useProblems(duplicate.error, [
    ["process_id", `${id}-process`],
    ["name", `${id}-name`],
    ["slug", `${id}-name`],
  ]);
  return (
    <DialogForm
      form={form}
      label="Copy a process"
      act="Copy process"
      pending={duplicate.isPending}
      error={unshown}
    >
      <form.Field name="process_id">
        {(field) => (
          <Select
            id={`${id}-process`}
            label="Process"
            value={field.state.value}
            onChange={field.handleChange}
            problem={problems.process_id}
          >
            {selectOptions(processes.map((p) => [p.id, p.name]))}
          </Select>
        )}
      </form.Field>
      <form.Field name="name">
        {(field) => (
          <TextField
            id={`${id}-name`}
            label="Name of the copy"
            value={field.state.value}
            onChange={(event) => field.handleChange(event.target.value)}
            problem={problems.name ?? problems.slug}
            aria-required
          />
        )}
      </form.Field>
    </DialogForm>
  );
}
