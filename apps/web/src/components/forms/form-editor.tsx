import type { FormSchema } from "@ofrecord/schemas";
import { operations } from "@ofrecord/schemas/operations";
import { useQuery } from "@tanstack/react-query";
import { Link, useNavigate } from "@tanstack/react-router";
import { useEffect, useState } from "react";
import { cardFocus, useCardStack } from "@/components/card-stack";
import { Changes } from "@/components/process/report";
import { Section } from "@/components/section";
import { useDefinitionCrumbs } from "@/components/shell/page-header";
import {
  useAskedRestore,
  useSaveRefusal,
  useVersionDraft,
  VersionEditor,
  VersionNote,
} from "@/components/version-editor";
import { apiFetch } from "@/lib/api";
import { focusShown, useFocusOn } from "@/lib/focus";
import {
  addField,
  type FieldKind,
  fieldKinds,
  problemsOfForm,
  savedSchema,
  standIn,
} from "@/lib/form-draft";
import { startingCurrency } from "@/lib/format";
import { keys } from "@/lib/keys";
import { useSession } from "@/lib/session";
import type { Project } from "@/lib/tables";
import { useWrite } from "@/lib/writes";
import { AddFieldMenu, FieldCard, type FormEditing } from "./field-card";
import { useForm } from "./form-page";
import { FormPreview, UNNAMED } from "./form-preview";

const starter: FormSchema = { schemaVersion: 1, fields: [] };

/**
 * What publishing the draft changes from its base (AU-10), as `check-form` says it a moment after
 * the last edit, the process editor's "What changes"; the last answer stays while the next is out,
 * and a draft the server cannot read yet (a field half made) answers nothing new.
 */
function useFormChanges(formId: string, schema: FormSchema, base: string | null, on: boolean) {
  const [debounced, setDebounced] = useState(schema);
  useEffect(() => {
    const timer = setTimeout(() => setDebounced(schema), 400);
    return () => clearTimeout(timer);
  }, [schema]);
  return useQuery({
    queryKey: keys.lists("form-versions", { form_id: formId, check: debounced, base }),
    queryFn: ({ signal }) =>
      apiFetch(
        "check-form",
        { form_id: formId, schema: debounced, base_version_id: base },
        { signal },
      ),
    enabled: on && debounced.fields.length > 0,
    placeholderData: (previous) => previous,
    retry: false,
  }).data?.changes;
}

/** The editor, once a restore the address names has been asked about where a draft is kept. */
export function EditForm({
  project,
  slug,
  restore,
  replace,
}: {
  project: Project;
  slug: string;
  restore?: number | undefined;
  /** The version page already asked before replacing a kept draft. */
  replace?: boolean | undefined;
}) {
  const { restore: asked, question } = useAskedRestore(
    "form",
    useForm(project, slug).form.id,
    restore,
    replace === true,
  );
  return question || <FormEditor project={project} slug={slug} restore={asked} />;
}

/**
 * The draft of a form's next version as field cards beside its preview (docs/client-architecture.md,
 * Forms), kept and based as the process editor's draft is; a 400 opens the first card it marks.
 */
function FormEditor({
  project,
  slug,
  restore,
}: {
  project: Project;
  slug: string;
  /** An earlier version's number the draft opens as (AU-3). */
  restore?: number | undefined;
}) {
  const navigate = useNavigate();
  const focusOn = useFocusOn();
  const { form, versions, takers, targets, params, crumb } = useForm(project, slug);
  const save = useWrite("save-form-version", {
    // The forms and their versions, and the processes, whose intake the new case page reads; and
    // what uses each attribute, which a form's fields change (review N6).
    invalidates: [keys.lists("forms"), keys.lists("processes"), keys.lists("attribute-uses")],
  });
  const draft = useVersionDraft(
    "form",
    form.id,
    form.current_version_id,
    versions,
    (id) => versions.find((v) => v.id === id)?.schema ?? starter,
    save,
    restore,
  );
  const { value: schema, change } = draft;
  const changes = useFormChanges(form.id, schema, draft.base, draft.changed);
  // Every slug a version has held: a saved field keeps its own, and a new one takes none of them.
  const saved = new Set(versions.flatMap((v) => v.schema.fields.map((f) => f.slug)));
  const problems = problemsOfForm(save.error);
  // The draft the last save sent, whose 400 stands until it is edited.
  const [sent, setSent] = useState<FormSchema>();
  const stack = useCardStack(
    schema.fields.map((f) => f.slug),
    focusOn,
  );
  const { open } = stack;
  const leave = async () => {
    draft.clear();
    await navigate({ to: "/projects/$projectSlug/forms/$formSlug", params });
    focusShown(document.getElementById("form-heading"));
  };
  const zone = useSession().organization.time_zone;
  const add = (kind?: FieldKind) => {
    const id = standIn(schema, saved);
    change((s) => addField(s, id, kind, startingCurrency(zone)), {
      said: "Added a field",
      redoFocus: cardFocus(id),
    });
    open(id);
  };
  const send = () => {
    setSent(schema);
    save.mutate(
      {
        form_id: form.id,
        schema: savedSchema(schema, saved),
        base_version_id: draft.base,
        ...draft.restoring,
      },
      {
        onSuccess: leave,
        onError: (error) => {
          const marked = Object.keys(problemsOfForm(error)?.fields ?? {}).map(Number);
          const first = schema.fields[Math.min(...marked)];
          if (first) open(first.slug);
        },
      },
    );
  };
  const editing: FormEditing = {
    ...stack,
    definition: schema,
    change,
    saved,
    targets,
    problems: problems ?? { fields: {}, options: {}, other: [] },
  };
  return (
    <VersionEditor
      crumbs={useDefinitionCrumbs(project, crumb, "Edit")}
      name={form.name}
      refusal={useSaveRefusal(project, form, "form")}
      back={(p) => <Link to="/projects/$projectSlug/forms/$formSlug" params={params} {...p} />}
      confirmation={operations["save-form-version"].confirmation}
      draft={draft}
      save={save}
      reason={
        !draft.changed
          ? "No changes to publish."
          : problems && sent === schema
            ? "Fix the marked fields to publish."
            : null
      }
      onSave={send}
      onLeave={() => void leave()}
      see={(number, p) => (
        <Link
          to="/projects/$projectSlug/forms/$formSlug/versions/$number"
          params={{ ...params, number: String(number) }}
          {...p}
        />
      )}
      // What no card shows, one alert however many (IN-5); a refusal of no field, said whole.
      failure={
        problems &&
        problems.other.length > 0 && (
          <div role="alert" className="flex flex-col gap-0.5 text-destructive">
            {problems.other.map((message) => (
              <p key={message}>{message}</p>
            ))}
          </div>
        )
      }
      // A field of each kind from the palette, its kind first as Add field's menu asks (N5).
      adds={fieldKinds.map((kind) => ({
        id: `add-field-${kind.key}`,
        label: `Add ${kind.label.toLowerCase()} field`,
        run: () => add(kind),
      }))}
      cards={schema.fields.map((f) => ({
        id: f.slug,
        label: f.label || UNNAMED,
        open: () => open(f.slug),
      }))}
      stack={
        <div className="flex flex-col gap-2">
          {schema.fields.length > 0 && (
            <ul aria-label="Fields" className="flex flex-col gap-2">
              {schema.fields.map((f) => (
                <li key={f.slug} className="flex flex-col">
                  <FieldCard slug={f.slug} editing={editing} />
                </li>
              ))}
            </ul>
          )}
          <div className="flex flex-wrap items-center gap-3">
            <AddFieldMenu onAdd={add} />
            {schema.fields.length === 0 && <p className="text-muted-foreground">No fields yet.</p>}
          </div>
          {takers.length > 0 && (
            // A form's Checks are in the definition of each process that takes it in, edited there.
            <div className="flex flex-wrap items-center gap-x-3 text-muted-foreground">
              <p>Checks on this form are set in each process that takes it in.</p>
              {takers.map((p) => (
                <Link
                  key={p.id}
                  to="/projects/$projectSlug/processes/$processSlug/edit"
                  params={{ projectSlug: project.slug, processSlug: p.slug }}
                  className="inline-flex items-center text-foreground underline underline-offset-4 pointer-coarse:min-h-11"
                >
                  {p.name}
                </Link>
              ))}
            </div>
          )}
        </div>
      }
      rail={
        <div className="flex flex-col gap-4 xl:sticky xl:top-6 xl:w-96 xl:shrink-0">
          {draft.changed && changes && changes.length > 0 && (
            <Section title="What changes">
              <Changes changes={changes} />
            </Section>
          )}
          <VersionNote draft={draft} />
          {schema.fields.length > 0 && (
            <FormPreview schema={schema} attributes={targets} level={2} />
          )}
        </div>
      }
    />
  );
}
