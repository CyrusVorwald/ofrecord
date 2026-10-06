import type { CaseDetail, Requirement } from "@ofrecord/schemas";
import { slugOf } from "@ofrecord/schemas/slug";
import { Field, FieldLabel } from "@ofrecord/ui/components/field";
import { Input } from "@ofrecord/ui/components/input";
import { NativeSelectOption } from "@ofrecord/ui/components/native-select";
import { useQuery } from "@tanstack/react-query";
import { useNavigate } from "@tanstack/react-router";
import { useId, useState } from "react";
import { FieldProblem } from "@/components/field-problem";
import { problemAt, Select } from "@/components/settings/fields";
import { kindLabels } from "@/lib/format";
import { uniqueId } from "@/lib/process-draft";
import { roleList } from "@/lib/tables";
import { CASE_ACTIONS, offeredCaseActs } from "./case-actions";
import { openRequirement } from "./requirement-detail";
import { RouteCommandForm, useRouteCommand } from "./route-command";

const kinds = Object.keys(kindLabels) as Requirement["kind"][];

/**
 * Adding a requirement to the case, when the engine offers it as the form opens; it stays while
 * open, so a refusal that ends the offer keeps its message.
 */
export function AddRequirement(props: { detail: CaseDetail; onDone: (lines: string[]) => void }) {
  const [offered] = useState(() =>
    offeredCaseActs(props.detail).some((item) => item.act === "add"),
  );
  return offered ? <AddRequirementForm {...props} /> : null;
}

/**
 * One the process adds when needed, by name, or a new one with a name, a kind, and a role that
 * may complete it. A new one's id comes from its name, unique among the case's parts. Once added,
 * it opens and `onDone` is given its explanation to announce.
 */
function AddRequirementForm({
  detail,
  onDone,
}: {
  detail: CaseDetail;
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
  const [chosen, setChosen] = useState(offered[0]?.id ?? "");
  const [name, setName] = useState("");
  const [kind, setKind] = useState<Requirement["kind"]>("review");
  const [role, setRole] = useState("");
  const [reason, setReason] = useState("");
  const taken = [...requirements, ...stages, ...milestones, ...offered].map((p) => p.id);
  const requirement: Requirement = {
    id: uniqueId(slugOf(name, "requirement"), taken),
    name: name.trim(),
    kind,
    satisfiedBy: { any: true },
    assignment: { role },
  };
  const command = useRouteCommand(
    "add-requirement",
    detail.case,
    chosen ? { requirement_id: chosen, reason } : { requirement, reason },
    (result) => {
      const added = chosen || requirement.id;
      onDone([result.evaluation.requirements.find((r) => r.id === added)?.explanation ?? ""]);
      void openRequirement(navigate, added, { replace: true });
    },
  );
  const problems = {
    name: problemAt(command.error, "requirement.name"),
    kind: problemAt(command.error, "requirement.kind"),
    role: problemAt(command.error, "requirement.assignment.role"),
  };
  const atField = Object.values(problems).some(Boolean);
  return (
    <RouteCommandForm
      label="Add requirement"
      fields={
        <>
          {offered.length > 0 && (
            <Select id={`${id}-which`} label="Requirement" value={chosen} onChange={setChosen}>
              {offered.map((o) => (
                <NativeSelectOption key={o.id} value={o.id}>
                  {o.name}
                </NativeSelectOption>
              ))}
              <NativeSelectOption value="">A new requirement</NativeSelectOption>
            </Select>
          )}
          {!chosen && (
            <>
              <Field data-invalid={problems.name ? true : undefined}>
                <FieldLabel htmlFor={`${id}-name`}>Name</FieldLabel>
                <Input
                  id={`${id}-name`}
                  value={name}
                  onChange={(event) => setName(event.target.value)}
                  aria-invalid={problems.name ? true : undefined}
                  aria-describedby={problems.name ? `${id}-name-error` : undefined}
                  data-touch
                />
                <FieldProblem id={`${id}-name`} problem={problems.name} />
              </Field>
              <Select
                id={`${id}-kind`}
                label="Kind"
                problem={problems.kind}
                value={kind}
                onChange={(value) => setKind(value as Requirement["kind"])}
              >
                {kinds.map((k) => (
                  <NativeSelectOption key={k} value={k}>
                    {kindLabels[k]}
                  </NativeSelectOption>
                ))}
              </Select>
              <Select
                id={`${id}-role`}
                label="Who is asked"
                problem={problems.role}
                value={role}
                onChange={setRole}
              >
                <NativeSelectOption value="">Choose a role</NativeSelectOption>
                {roles.map((r) => (
                  <NativeSelectOption key={r} value={r}>
                    {r}
                  </NativeSelectOption>
                ))}
              </Select>
            </>
          )}
        </>
      }
      reason={{ value: reason, onChange: setReason, problem: command.missingReason }}
      command={atField ? { ...command, error: null } : command}
      returnTo={CASE_ACTIONS}
    />
  );
}
