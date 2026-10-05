import { slugOf } from "@ofrecord/schemas/slug";
import { Field, FieldLabel } from "@ofrecord/ui/components/field";
import { Input } from "@ofrecord/ui/components/input";
import { NativeSelect, NativeSelectOption } from "@ofrecord/ui/components/native-select";
import { type ComponentProps, type ReactNode, useEffect, useState } from "react";
import { FieldProblem } from "@/components/field-problem";
import { ApiError, type Output } from "@/lib/api";
import { focusShown } from "@/lib/focus";
import type { Project } from "@/lib/tables";

export type Role = Output<"list-roles">["items"][number];

/** A labelled input whose problem, as the server named it, shows under it and describes it. */
export function TextField({
  id,
  label,
  hideLabel,
  problem,
  ...input
}: {
  id: string;
  label: string;
  hideLabel?: boolean;
  problem: string | undefined;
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
        aria-describedby={problem ? `${id}-error` : undefined}
        data-touch
      />
      <FieldProblem id={id} problem={problem} />
    </Field>
  );
}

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

/** The problem the server named at a field's path, joined by dots. */
export const problemAt = (error: unknown, path: string) =>
  error instanceof ApiError
    ? error.issues?.find((issue) => issue.path.join(".") === path)?.message
    : undefined;

/**
 * A name, and the slug the server would derive from it, filled as the name is typed until the
 * reader changes it. The server alone checks them; focus goes to the first it found a problem with.
 */
export function NameAndSlug({
  id,
  error,
  prefix,
}: {
  id: string;
  error: unknown;
  /** What opens a slug whose name does not start with a letter: `project` or `process`. */
  prefix: string;
}) {
  const [name, setName] = useState("");
  // Null while the slug follows the name.
  const [slug, setSlug] = useState<string | null>(null);
  const problems = { name: problemAt(error, "name"), slug: problemAt(error, "slug") };
  useEffect(() => {
    const field = problems.name ? "name" : problems.slug ? "slug" : undefined;
    if (field) focusShown(document.getElementById(`${id}-${field}`));
  }, [error]);
  return (
    <>
      <TextField
        id={`${id}-name`}
        name="name"
        label="Name"
        value={name}
        onChange={(event) => setName(event.target.value)}
        problem={problems.name}
        aria-required
        autoFocus
      />
      <TextField
        id={`${id}-slug`}
        name="slug"
        label="Slug"
        value={slug ?? (name.trim() ? slugOf(name, prefix) : "")}
        onChange={(event) => setSlug(event.target.value || null)}
        problem={problems.slug}
        spellCheck={false}
      />
    </>
  );
}

/** Whether the server named a problem at the name or the slug, which `NameAndSlug` shows. */
export const atNameOrSlug = (error: unknown) =>
  problemAt(error, "name") !== undefined || problemAt(error, "slug") !== undefined;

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
