import { Field, FieldLabel } from "@ofrecord/ui/components/field";
import { Input } from "@ofrecord/ui/components/input";
import { NativeSelect, NativeSelectOption } from "@ofrecord/ui/components/native-select";
import type { ComponentProps } from "react";
import { FieldProblem } from "@/components/field-problem";
import { ApiError, type Output } from "@/lib/api";
import type { Project } from "@/lib/tables";

export type Role = Output<"list-roles">["items"][number];

/** A labelled input whose problem, as the server named it, shows under it and describes it. */
export function TextField({
  id,
  label,
  problem,
  ...input
}: { id: string; label: string; problem: string | undefined } & ComponentProps<typeof Input>) {
  return (
    <Field data-invalid={problem ? true : undefined} className="md:flex-1">
      <FieldLabel htmlFor={id}>{label}</FieldLabel>
      <Input
        id={id}
        autoComplete="off"
        {...input}
        aria-invalid={problem ? true : undefined}
        aria-describedby={problem ? `${id}-error` : undefined}
        className="max-md:h-11"
      />
      <FieldProblem id={id} problem={problem} />
    </Field>
  );
}

/** The problem the server named at a field's path, joined by dots. */
export const problemAt = (error: unknown, path: string) =>
  error instanceof ApiError
    ? error.issues?.find((issue) => issue.path.join(".") === path)?.message
    : undefined;

/** The role, from every role of the organization, and where: an open project or the organization. */
export function GrantFields({
  id,
  roles,
  projects,
  role,
  where,
  autoFocus,
}: {
  id: string;
  roles: Role[];
  projects: Project[];
  role: string | undefined;
  where: string | undefined;
  autoFocus?: boolean;
}) {
  const open = projects.filter((p) => !p.archived_at);
  const select = (problem: string | undefined, field: string) => ({
    id: `${id}-${field}`,
    "aria-invalid": problem ? true : undefined,
    "aria-describedby": problem ? `${id}-${field}-error` : undefined,
    className: "max-md:w-full max-md:*:data-[slot=native-select]:h-11",
  });
  return (
    <>
      <Field data-invalid={role ? true : undefined} className="md:w-auto">
        <FieldLabel htmlFor={`${id}-role`}>Role</FieldLabel>
        <NativeSelect
          name="role_id"
          defaultValue=""
          autoFocus={autoFocus}
          {...select(role, "role")}
        >
          <NativeSelectOption value="">Choose a role</NativeSelectOption>
          {roles.map((r) => (
            <NativeSelectOption key={r.id} value={r.id}>
              {r.name}
            </NativeSelectOption>
          ))}
        </NativeSelect>
        <FieldProblem id={`${id}-role`} problem={role} />
      </Field>
      <Field data-invalid={where ? true : undefined} className="md:w-auto">
        <FieldLabel htmlFor={`${id}-where`}>Where</FieldLabel>
        <NativeSelect
          name="project_id"
          defaultValue={open[0]?.id ?? ""}
          {...select(where, "where")}
        >
          {open.map((p) => (
            <NativeSelectOption key={p.id} value={p.id}>
              {p.name}
            </NativeSelectOption>
          ))}
          <NativeSelectOption value="">Across the organization</NativeSelectOption>
        </NativeSelect>
        <FieldProblem id={`${id}-where`} problem={where} />
      </Field>
    </>
  );
}
