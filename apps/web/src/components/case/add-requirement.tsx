import type { CaseDetail, Requirement } from "@ofrecord/schemas";
import { slugOf } from "@ofrecord/schemas/slug";
import { FieldLegend, FieldSet } from "@ofrecord/ui/components/field";
import { NativeSelectOption } from "@ofrecord/ui/components/native-select";
import { useForm, useStore } from "@tanstack/react-form";
import { useQuery } from "@tanstack/react-query";
import { useNavigate } from "@tanstack/react-router";
import { useId, useState } from "react";
import { problemAt, Select, selectOptions, TextField } from "@/components/fields";
import { RadioChoice } from "@/components/radio-choice";
import { ApiError } from "@/lib/api";
import { useAnswer } from "@/lib/form-answer";
import { kindLabels, kinds } from "@/lib/format";
import { uniqueId } from "@/lib/process-draft";
import { roleList } from "@/lib/tables";
import { offeredCaseActs } from "./case-actions";
import { openRequirement } from "./requirement-detail";
import { type LayerState, RouteCommandLayer, useRouteCommand } from "./route-command";

/**
 * Adding a requirement to the case, in a dialog over the page, when the engine offers it as the
 * form opens; it stays while open, so a refusal that ends the offer keeps its message.
 */
export function AddRequirement(props: {
  detail: CaseDetail;
  layer: LayerState;
  onDone: (lines: string[]) => void;
}) {
  const [offered] = useState(() =>
    offeredCaseActs(props.detail).some((item) => item.act === "add"),
  );
  return offered ? <AddRequirementForm {...props} /> : null;
}

/**
 * One the process adds when needed, by name, or a new one with a name, a kind, and a role that
 * may complete it, held in TanStack Form. A new one's id comes from its name, unique among the
 * case's parts. Once added, it opens and `onDone` is given its explanation to announce.
 */
function AddRequirementForm({
  detail,
  layer,
  onDone,
}: {
  detail: CaseDetail;
  layer: LayerState;
  onDone: (lines: string[]) => void;
}) {
  const id = useId();
  const navigate = useNavigate();
  const roles =
    useQuery(roleList)
      .data?.items.filter((r) => r.permissions.includes("project.assignments.complete"))
      .map((r) => r.name) ?? [];
  const { requirements, stages, milestones, actions } = detail.evaluation;
  const offered = actions.flatMap((a) =>
    a.command === "add-requirement" && a.requirementId
      ? [{ id: a.requirementId, name: a.name }]
      : [],
  );
  const form = useForm({
    defaultValues: {
      chosen: offered[0]?.id ?? "",
      name: "",
      kind: "review" as Requirement["kind"],
      role: "",
      reason: "",
    },
  });
  const values = useStore(form.store, (s) => s.values);
  const taken = [...requirements, ...stages, ...milestones, ...offered].map((p) => p.id);
  const requirement: Requirement = {
    id: uniqueId(slugOf(values.name, "requirement"), taken),
    name: values.name.trim(),
    kind: values.kind,
    satisfiedBy: { any: true },
    assignment: { role: values.role },
  };
  const command = useRouteCommand(
    "add-requirement",
    detail.case,
    values.chosen
      ? { requirement_id: values.chosen, reason: values.reason }
      : { requirement, reason: values.reason },
    (result) => {
      const added = values.chosen || requirement.id;
      onDone([result.evaluation.requirements.find((r) => r.id === added)?.explanation ?? ""]);
      void openRequirement(navigate, added, { replace: true });
    },
  );
  // The browser's problems at once, and what the server's dry run adds as it arrives (owner, 24 October).
  const answer = useAnswer(command.error);
  const problems = {
    name: problemAt(answer, "requirement.name"),
    kind: problemAt(answer, "requirement.kind"),
    role: problemAt(answer, "requirement.assignment.role"),
  };
  const atField = Object.values(problems).some(Boolean);
  return (
    <RouteCommandLayer
      label="Add step"
      {...layer}
      onReset={() => {
        form.reset();
        layer.onReset();
      }}
      fields={
        <>
          {offered.length > 0 && (
            <form.Field name="chosen">
              {(field) => (
                <Select
                  id={`${id}-which`}
                  label="Step"
                  value={field.state.value}
                  onChange={field.handleChange}
                >
                  {selectOptions(offered.map((o) => [o.id, o.name]))}
                  <NativeSelectOption value="">A new step</NativeSelectOption>
                </Select>
              )}
            </form.Field>
          )}
          {!values.chosen && (
            <>
              <form.Field name="name">
                {(field) => (
                  <TextField
                    id={`${id}-name`}
                    label="Name"
                    problem={problems.name}
                    value={field.state.value}
                    onChange={(event) => field.handleChange(event.target.value)}
                  />
                )}
              </form.Field>
              <form.Field name="kind">
                {(field) => (
                  // Four kinds, each one press, where a list of them took two (final review S13).
                  <FieldSet
                    aria-describedby={problems.kind ? `${id}-kind-problem` : undefined}
                    data-invalid={problems.kind ? true : undefined}
                    className="gap-1"
                  >
                    <FieldLegend variant="label">Kind</FieldLegend>
                    <div className="flex flex-wrap gap-x-4">
                      {kinds.map((k) => (
                        <RadioChoice
                          key={k}
                          id={`${id}-kind-${k}`}
                          name={`${id}-kind`}
                          label={kindLabels[k]}
                          checked={field.state.value === k}
                          onChange={() => field.handleChange(k)}
                        />
                      ))}
                    </div>
                    {problems.kind && (
                      <p id={`${id}-kind-problem`} className="text-sm text-destructive">
                        {problems.kind}
                      </p>
                    )}
                  </FieldSet>
                )}
              </form.Field>
              <form.Field name="role">
                {(field) => (
                  <Select
                    id={`${id}-role`}
                    label="Who is asked"
                    problem={problems.role}
                    value={field.state.value}
                    onChange={field.handleChange}
                  >
                    <NativeSelectOption value="">Choose a role</NativeSelectOption>
                    {selectOptions(roles.map((r) => [r, r]))}
                  </Select>
                )}
              </form.Field>
            </>
          )}
        </>
      }
      reason={{
        value: values.reason,
        onChange: (reason) => form.setFieldValue("reason", reason),
        problem: command.missingReason,
      }}
      command={
        atField
          ? { ...command, error: answer instanceof ApiError ? (answer.also ?? null) : null }
          : command
      }
    />
  );
}
