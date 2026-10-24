import { operations } from "@ofrecord/schemas/operations";
import { useForm } from "@tanstack/react-form";
import { useQuery } from "@tanstack/react-query";
import { Link, useNavigate } from "@tanstack/react-router";
import { useEffect, useRef, useState } from "react";
import { ErrorMessage } from "@/components/error-message";
import { problemAt, TextareaField, TextField } from "@/components/fields";
import { useDefinitionCrumbs } from "@/components/shell/page-header";
import { TextDiff } from "@/components/text-diff";
import {
  useAskedRestore,
  useSaveRefusal,
  useVersionDraft,
  VersionEditor,
  VersionNote,
} from "@/components/version-editor";
import { focusShown } from "@/lib/focus";
import { formatDate, utcDay } from "@/lib/format";
import { keys } from "@/lib/keys";
import { sameDefinition } from "@/lib/process-draft";
import type { PolicyVersion, Project } from "@/lib/tables";
import { keptDraftList, type PolicyDraft, VERSION_PLACE } from "@/lib/version-drafts";
import { useWrite } from "@/lib/writes";
import { useCitingRequirements, usePolicy } from "./policy-page";

const fieldId = (path: keyof PolicyDraft) => `policy-${path}`;
const paths: (keyof PolicyDraft)[] = ["text", "effective_from", "effective_until", "source_url"];
const and = new Intl.ListFormat("en", { type: "conjunction" });

/**
 * A draft kept from an earlier day whose In force from is still the day it was last changed, the
 * day the editor filled in, moves to today, said with Undo, so a draft picked up later never backs
 * a version onto days already decided under the version before it (S2).
 */
function useTodayForAKeptDay(draft: ReturnType<typeof useVersionDraft<"policy">>) {
  const kept = useQuery(keptDraftList("policy", draft.id)).data?.items.find(
    (u) => u.place === VERSION_PLACE,
  );
  const checked = useRef(false);
  useEffect(() => {
    if (checked.current || !kept?.updated_at) return;
    checked.current = true;
    const from = draft.value.effective_from;
    if (from && from < utcDay() && from === kept.updated_at.slice(0, 10))
      draft.change((v) => ({ ...v, effective_from: utcDay() }), {
        said: `Moved In force from to today, from ${formatDate(from)}`,
      });
  }, [kept, draft]);
}

/** A version as the editor starts from it: its text and source, in force from today, with no end. */
const draftOf = (version: PolicyVersion | undefined): PolicyDraft => ({
  text: version?.text ?? "",
  effective_from: utcDay(),
  effective_until: "",
  source_url: version?.source_url ?? "",
});

/** The editor, once a restore the address names has been asked about where a draft is kept. */
export function EditPolicy({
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
    "policy",
    usePolicy(project, slug).policy.id,
    restore,
    replace === true,
  );
  return question || <PolicyEditor project={project} slug={slug} restore={asked} />;
}

/**
 * A policy's next version (docs/client-architecture.md, Policies; wave 7, AUT-X3) in the shared
 * version editor, as a process's and a form's are: its text, prefilled with the version in force
 * today, else the latest to start; the day it is in force from, today unless changed; the first day
 * it no longer is, if any; and its source. The draft is kept on the server for its writer (AU-11);
 * Save is disabled while nothing changed; "What changes" shows the text's lines against the version
 * it started from and the decisions it will apply to; a save names the latest version as its base,
 * so one saved since is refused with the newer version's notice. A reader who may not save is told
 * why.
 */
function PolicyEditor({
  project,
  slug,
  restore,
}: {
  project: Project;
  slug: string;
  /** An earlier version's number the draft opens as, its text and source in force from today (AU-3). */
  restore?: number | undefined;
}) {
  const { policy, version, versions, params, crumb } = usePolicy(project, slug);
  const refusal = useSaveRefusal(project, policy, "policy");
  const navigate = useNavigate();
  const save = useWrite("save-policy-version", { invalidates: [keys.lists("policies")] });
  // The text starts from the version in force, else the latest to start; a newer version saved
  // while editing starts it from that one.
  const starts = (id: string | null) =>
    draftOf(id === policy.current_version_id ? (version ?? versions[0]) : findVersion(id));
  const findVersion = (id: string | null) => versions.find((v) => v.id === id);
  const draft = useVersionDraft(
    "policy",
    policy.id,
    policy.current_version_id,
    versions,
    starts,
    save,
    restore,
  );
  const cited = useCitingRequirements(project, policy.slug);
  useTodayForAKeptDay(draft);
  // Each field's problem from the last refused save, until that field changes.
  const [edited, setEdited] = useState<Set<string>>(new Set());
  const form = useForm({
    defaultValues: draft.value,
    listeners: {
      onChange: ({ formApi, fieldApi }) => {
        setEdited((was) => new Set(was).add(fieldApi.name));
        draft.change(() => ({ ...formApi.state.values }));
      },
    },
    onSubmit: ({ value }) =>
      save.mutate(
        {
          policy_id: policy.id,
          text: value.text,
          effective_from: value.effective_from,
          ...(value.effective_until ? { effective_until: value.effective_until } : {}),
          ...(value.source_url.trim() ? { source_url: value.source_url.trim() } : {}),
          base_version_id: draft.base,
          ...draft.restoring,
        },
        {
          onSuccess: leave,
          onError: (error) => {
            setEdited(new Set());
            const first = paths.find((p) => problemAt(error, p));
            if (first) focusShown(document.getElementById(fieldId(first)));
          },
        },
      ),
  });
  // An undo, or a newer version the draft moved onto, changes the fields to match.
  useEffect(() => {
    if (!sameDefinition(form.state.values, draft.value)) form.reset(draft.value);
  }, [draft.value, form]);
  const problem = (path: keyof PolicyDraft) =>
    edited.has(path) ? undefined : problemAt(save.error, path);
  const unshown = save.error && !paths.some((p) => problemAt(save.error, p)) ? save.error : null;
  async function leave() {
    draft.clear();
    await navigate({ to: "/projects/$projectSlug/policies/$policySlug", params });
    focusShown(document.getElementById("policy-heading"));
  }
  const from = draft.value.effective_from;
  const base = starts(draft.base);
  return (
    <VersionEditor
      crumbs={useDefinitionCrumbs(project, crumb, "New version")}
      name={policy.name}
      refusal={refusal}
      back={(p) => <Link to="/projects/$projectSlug/policies/$policySlug" params={params} {...p} />}
      // An emptied date names no day; the server's problem at the field says what to do.
      confirmation={
        from
          ? operations["save-policy-version"].confirmation.replace(
              "{effective_from}",
              formatDate(from),
            )
          : ""
      }
      draft={draft}
      save={save}
      reason={draft.changed ? null : "No changes to publish."}
      onSave={() => void form.handleSubmit()}
      onLeave={() => void leave()}
      see={(number, p) => (
        <Link
          to="/projects/$projectSlug/policies/$policySlug/versions/$number"
          params={{ ...params, number: String(number) }}
          {...p}
        />
      )}
      failure={unshown ? <ErrorMessage error={unshown} /> : false}
      adds={[]}
      cards={[]}
      head={null}
      stack={
        <form
          noValidate
          onSubmit={(event) => {
            event.preventDefault();
            void form.handleSubmit();
          }}
          aria-labelledby="editor-heading"
          className="flex flex-col gap-6"
        >
          <form.Field name="text">
            {(field) => (
              <TextareaField
                id={fieldId("text")}
                label="Text"
                problem={problem("text")}
                rows={12}
                // A policy has clauses and headings: room to read it, then it grows with its text (A27).
                inputClassName="min-h-64"
                value={field.state.value}
                onChange={(event) => field.handleChange(event.target.value)}
                aria-required
              />
            )}
          </form.Field>
          <div className="flex flex-col gap-3 md:flex-row md:items-start">
            <form.Field name="effective_from">
              {(field) => (
                <TextField
                  id={fieldId("effective_from")}
                  type="date"
                  label="In force from"
                  value={field.state.value}
                  onChange={(event) => field.handleChange(event.target.value)}
                  problem={problem("effective_from")}
                  aria-required
                />
              )}
            </form.Field>
            <form.Field name="effective_until">
              {(field) => (
                <TextField
                  id={fieldId("effective_until")}
                  type="date"
                  label="In force until"
                  value={field.state.value}
                  onChange={(event) => field.handleChange(event.target.value)}
                  problem={problem("effective_until")}
                  description="Optional. The first day it is no longer in force."
                />
              )}
            </form.Field>
          </div>
          <form.Field name="source_url">
            {(field) => (
              <TextField
                id={fieldId("source_url")}
                type="url"
                label="Source"
                value={field.state.value}
                onChange={(event) => field.handleChange(event.target.value)}
                placeholder="https://"
                spellCheck={false}
                problem={problem("source_url")}
                description="Optional. Where the text is published."
              />
            )}
          </form.Field>
        </form>
      }
      // Beside the fields from 1280 px and after them narrower, so the field typed in never moves (S5).
      rail={
        <div className="flex flex-col gap-4 xl:sticky xl:top-6 xl:w-96 xl:shrink-0">
          {draft.changed && (
            <section aria-labelledby="policy-changes" className="flex flex-col gap-2">
              <h2 id="policy-changes" className="font-medium">
                What changes
              </h2>
              <TextDiff before={base.text} after={draft.value.text} />
              <p>
                {cited.length
                  ? `Applies to decisions from ${from ? formatDate(from) : "the day it is in force"} on ${and.format(cited.map((r) => r.name))}.`
                  : "No requirement in this project cites it yet."}
              </p>
            </section>
          )}
          <VersionNote draft={draft} />
        </div>
      }
    />
  );
}
