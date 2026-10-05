import { operations } from "@ofrecord/schemas/operations";
import { Field, FieldLabel } from "@ofrecord/ui/components/field";
import { Textarea } from "@ofrecord/ui/components/textarea";
import { Link, useNavigate } from "@tanstack/react-router";
import { type FormEvent, useState } from "react";
import { ErrorMessage } from "@/components/error-message";
import { FieldProblem } from "@/components/field-problem";
import { TextField, useProblems } from "@/components/settings/fields";
import { ProjectPage, useDefinitionCrumbs } from "@/components/shell/page-header";
import {
  EditRefusal,
  SaveButton,
  SaveNotes,
  useSaveReason,
  useSaveRefusal,
} from "@/components/version-editor";
import { focusShown } from "@/lib/focus";
import { formatDate, utcDay } from "@/lib/format";
import { keys } from "@/lib/keys";
import type { Project } from "@/lib/tables";
import { useWrite } from "@/lib/writes";
import { usePolicy } from "./policy-page";

const FORM = "policy-version";
const fieldId = (path: string) => `policy-${path}`;
const paths = ["text", "effective_from", "effective_until", "source_url"];

/**
 * A policy's next version (docs/client-architecture.md, Policies): its text, prefilled with the
 * version in force today, else the latest to start; the day it is in force from, today unless
 * changed; the first day it no longer is, if any; and its source. A reader who may not save is
 * told why.
 */
export function EditPolicy({ project, slug }: { project: Project; slug: string }) {
  const { policy, version, versions, params, crumb } = usePolicy(project, slug);
  const refusal = useSaveRefusal(project, policy, "policy");
  const crumbs = useDefinitionCrumbs(project, crumb, "New version");
  const base = version ?? versions[0];
  const navigate = useNavigate();
  const [from, setFrom] = useState(utcDay);
  // The policy's own read sits under the policies, so this reaches the page and the settings' list.
  const save = useWrite("save-policy-version", { invalidates: [keys.lists("policies")] });
  const { problems, unshown } = useProblems(
    save.error,
    paths.map((path) => [path, fieldId(path)]),
  );
  const why = useSaveReason(null);
  const submit = (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    if (why || save.isPending) return;
    const data = new FormData(event.currentTarget);
    const until = String(data.get("effective_until") ?? "");
    const source = String(data.get("source_url") ?? "").trim();
    save.mutate(
      {
        policy_id: policy.id,
        text: String(data.get("text") ?? ""),
        effective_from: from,
        ...(until ? { effective_until: until } : {}),
        ...(source ? { source_url: source } : {}),
      },
      {
        onSuccess: async () => {
          await navigate({ to: "/projects/$projectSlug/policies/$policySlug", params });
          focusShown(document.getElementById("policy-heading"));
        },
      },
    );
  };
  if (refusal)
    return (
      <EditRefusal
        crumbs={crumbs}
        name={policy.name}
        refusal={refusal}
        back={<Link to="/projects/$projectSlug/policies/$policySlug" params={params} />}
      />
    );
  return (
    <ProjectPage
      crumbs={crumbs}
      heading={policy.name}
      headingId="editor-heading"
      subtitle={
        <SaveNotes
          // An emptied date names no day; the server's problem at the field says what to do.
          confirmation={
            from &&
            operations["save-policy-version"].confirmation.replace(
              "{effective_from}",
              formatDate(from),
            )
          }
          why={why}
        />
      }
      actions={
        <SaveButton
          form={FORM}
          type="submit"
          next={versions.length + 1}
          why={why}
          pending={save.isPending}
        />
      }
    >
      {unshown && <ErrorMessage error={unshown} />}
      <form
        id={FORM}
        noValidate
        onSubmit={submit}
        aria-labelledby="editor-heading"
        className="flex flex-col gap-6"
      >
        <Field data-invalid={problems.text ? true : undefined}>
          <FieldLabel htmlFor={fieldId("text")}>Text</FieldLabel>
          <Textarea
            id={fieldId("text")}
            name="text"
            rows={12}
            defaultValue={base?.text ?? ""}
            aria-required
            aria-invalid={problems.text ? true : undefined}
            aria-describedby={problems.text ? `${fieldId("text")}-error` : undefined}
            className="text-foreground"
          />
          <FieldProblem id={fieldId("text")} problem={problems.text} />
        </Field>
        <div className="flex flex-col gap-3 md:flex-row md:items-start">
          <TextField
            id={fieldId("effective_from")}
            name="effective_from"
            type="date"
            label="In force from"
            value={from}
            onChange={(event) => setFrom(event.target.value)}
            problem={problems.effective_from}
            aria-required
          />
          <TextField
            id={fieldId("effective_until")}
            name="effective_until"
            type="date"
            label="In force until"
            problem={problems.effective_until}
            description="Optional. The first day it is no longer in force."
          />
        </div>
        <TextField
          id={fieldId("source_url")}
          name="source_url"
          type="url"
          label="Source"
          defaultValue={base?.source_url ?? ""}
          placeholder="https://"
          spellCheck={false}
          problem={problems.source_url}
          description="Optional. Where the text is published."
        />
      </form>
    </ProjectPage>
  );
}
