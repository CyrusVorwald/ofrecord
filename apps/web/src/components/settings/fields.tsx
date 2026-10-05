import { Checkbox } from "@ofrecord/ui/components/checkbox";
import { Field, FieldDescription, FieldLabel } from "@ofrecord/ui/components/field";
import { Input } from "@ofrecord/ui/components/input";
import { NativeSelect, NativeSelectOption } from "@ofrecord/ui/components/native-select";
import { type ComponentProps, type ReactNode, useEffect } from "react";
import { FieldProblem } from "@/components/field-problem";
import { ApiError, type Output } from "@/lib/api";
import { focusShown } from "@/lib/focus";
import type { Project } from "@/lib/tables";

export type Role = Output<"list-roles">["items"][number];

/** A labelled input whose `description` and problem, as the server named it, show under it and describe it. */
export function TextField({
  id,
  label,
  hideLabel,
  problem,
  description,
  ...input
}: {
  id: string;
  label: string;
  hideLabel?: boolean;
  problem: string | undefined;
  /** Muted under the input. */
  description?: ReactNode;
} & ComponentProps<typeof Input>) {
  return (
    <Field data-invalid={problem ? true : undefined} className="md:flex-1">
      <FieldLabel htmlFor={id} className={hideLabel ? "sr-only" : undefined}>
        {label}
      </FieldLabel>
      <Input
        id={id}
        autoComplete="off"
        className="text-foreground"
        {...input}
        aria-invalid={problem ? true : undefined}
        aria-describedby={
          [description && `${id}-description`, problem && `${id}-error`]
            .filter(Boolean)
            .join(" ") || undefined
        }
        data-touch
      />
      {description && <FieldDescription id={`${id}-description`}>{description}</FieldDescription>}
      <FieldProblem id={id} problem={problem} />
    </Field>
  );
}

/** A labelled native select whose problem, as the server named it, shows under it and describes it. */
export function Select({
  id,
  label,
  hideLabel,
  problem,
  value,
  onChange,
  children,
  className,
}: {
  id: string;
  label: string;
  hideLabel?: boolean;
  problem?: string | undefined;
  value: string;
  onChange: (value: string) => void;
  children: ReactNode;
  className?: string;
}) {
  return (
    <Field data-invalid={problem ? true : undefined} className={className}>
      <FieldLabel htmlFor={id} className={hideLabel ? "sr-only" : undefined}>
        {label}
      </FieldLabel>
      <NativeSelect
        id={id}
        value={value}
        onChange={(event) => onChange(event.target.value)}
        aria-invalid={problem ? true : undefined}
        aria-describedby={problem ? `${id}-error` : undefined}
        data-touch
        className="w-full text-foreground"
      >
        {children}
      </NativeSelect>
      <FieldProblem id={id} problem={problem} />
    </Field>
  );
}

/** A labelled checkbox, its label the touch size on a phone. */
export function Check({
  id,
  label,
  checked,
  onChange,
}: {
  id: string;
  label: string;
  checked: boolean;
  onChange: (checked: boolean) => void;
}) {
  return (
    <Field orientation="horizontal" className="md:w-auto">
      <Checkbox id={id} checked={checked} onCheckedChange={onChange} />
      <FieldLabel htmlFor={id} className="items-center font-normal max-md:min-h-11">
        {label}
      </FieldLabel>
    </Field>
  );
}

/** The problem the server named at a field's path, joined by dots. */
export const problemAt = (error: unknown, path: string) =>
  error instanceof ApiError
    ? error.issues?.find((issue) => issue.path.join(".") === path)?.message
    : undefined;

/**
 * The problems the server named at `fields`, by path, each shown by the control with its id: once
 * per answer, focus goes to the first; `unshown` is the error when no field shows it.
 */
export function useProblems(error: Error | null, fields: [path: string, id: string][]) {
  const problems: Record<string, string | undefined> = Object.fromEntries(
    fields.map(([path]) => [path, problemAt(error, path)]),
  );
  useEffect(() => {
    const first = fields.find(([path]) => problems[path]);
    if (first) focusShown(document.getElementById(first[1]));
  }, [error]);
  return { problems, unshown: Object.values(problems).some(Boolean) ? null : error };
}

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
    "data-touch": true,
  });
  return (
    <>
      <Field data-invalid={role ? true : undefined} className="md:w-auto">
        <FieldLabel htmlFor={`${id}-role`}>Role</FieldLabel>
        <NativeSelect
          name="role_id"
          defaultValue=""
          aria-required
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
