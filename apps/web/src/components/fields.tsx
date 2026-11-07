import { Checkbox } from "@ofrecord/ui/components/checkbox";
import { Field, FieldDescription, FieldLabel } from "@ofrecord/ui/components/field";
import { Input } from "@ofrecord/ui/components/input";
import { NativeSelect, NativeSelectOption } from "@ofrecord/ui/components/native-select";
import { Textarea } from "@ofrecord/ui/components/textarea";
import { cn } from "@ofrecord/ui/lib/utils";
import { type ComponentProps, type ReactNode, useEffect, useEffectEvent, useState } from "react";
import { FieldProblem } from "@/components/field-problem";
import { ApiError } from "@/lib/api";
import { focusShown } from "@/lib/focus";
import { useAnswer } from "@/lib/form-answer";

// The form kit every page's fields are drawn with, each problem as the server named it.

/** What describes a field with its id: its `description` and its problem, when it has them. */
const describedBy = (id: string, description: ReactNode, problem: string | undefined) =>
  [description && `${id}-description`, problem && `${id}-error`].filter(Boolean).join(" ") ||
  undefined;

/** What a text field takes besides its control's own props. */
interface FieldProps {
  id: string;
  label: string;
  problem?: string | undefined;
  /** Muted under the control. */
  description?: ReactNode;
  /** Announce the problem at once, where focus does not move to the field. */
  alert?: boolean;
}

/** A field's description and problem, under its control, which they describe. */
const Under = ({ id, description, problem, alert = false }: Omit<FieldProps, "label">) => (
  <>
    {description && <FieldDescription id={`${id}-description`}>{description}</FieldDescription>}
    <FieldProblem id={id} problem={problem} alert={alert} />
  </>
);

/** A labelled input whose `description` and problem, as the server named it, show under it and describe it. */
export function TextField({
  id,
  label,
  hideLabel,
  problem,
  description,
  alert = false,
  ...input
}: FieldProps & { hideLabel?: boolean } & ComponentProps<typeof Input>) {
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
        aria-describedby={describedBy(id, description, problem)}
        data-touch
      />
      <Under id={id} description={description} problem={problem} alert={alert} />
    </Field>
  );
}

/** A labelled textarea, as `TextField` is an input. */
export function TextareaField({
  id,
  label,
  problem,
  description,
  alert = false,
  className,
  inputClassName,
  ...textarea
}: FieldProps & ComponentProps<typeof Textarea> & { inputClassName?: string }) {
  return (
    <Field data-invalid={problem ? true : undefined} className={className}>
      <FieldLabel htmlFor={id}>{label}</FieldLabel>
      <Textarea
        id={id}
        className={cn("text-foreground", inputClassName)}
        {...textarea}
        aria-invalid={problem ? true : undefined}
        aria-describedby={describedBy(id, description, problem)}
      />
      <Under id={id} description={description} problem={problem} alert={alert} />
    </Field>
  );
}

/** A labelled native select whose problem, as the server named it, shows under it and describes it. */
export function Select({
  id,
  label,
  hideLabel,
  problem,
  description,
  onChange,
  className,
  ...select
}: {
  id: string;
  label: string;
  hideLabel?: boolean;
  problem?: string | undefined;
  /** What the choice means, or why it is fixed, under it (wave 7, SA-4). */
  description?: ReactNode;
  onChange?: (value: string) => void;
} & Omit<ComponentProps<typeof NativeSelect>, "onChange">) {
  return (
    <Field data-invalid={problem ? true : undefined} className={className}>
      <FieldLabel htmlFor={id} className={hideLabel ? "sr-only" : undefined}>
        {label}
      </FieldLabel>
      <NativeSelect
        {...select}
        id={id}
        onChange={onChange && ((event) => onChange(event.target.value))}
        aria-invalid={problem ? true : undefined}
        aria-describedby={describedBy(id, description, problem)}
        data-touch
        className="w-full text-foreground"
      />
      {description && <FieldDescription id={`${id}-description`}>{description}</FieldDescription>}
      <FieldProblem id={id} problem={problem} />
    </Field>
  );
}

/** A native select's options, each a value and its label, in the order given. */
export const selectOptions = (entries: Iterable<readonly [string, ReactNode]>) =>
  [...entries].map(([value, label]) => (
    <NativeSelectOption key={value} value={value}>
      {label}
    </NativeSelectOption>
  ));

/** A labelled checkbox, its label the touch size under a coarse pointer. */
export function Check({
  id,
  label,
  checked,
  onChange,
  disabled,
  description,
}: {
  id: string;
  label: ReactNode;
  checked: boolean;
  onChange: (checked: boolean) => void;
  disabled?: boolean | undefined;
  /** Why it is as it is, muted after its label: a choice it cannot take says why here. */
  description?: string | undefined;
}) {
  return (
    <Field orientation="horizontal" className="md:w-auto" data-disabled={disabled || undefined}>
      <Checkbox
        id={id}
        checked={checked}
        disabled={disabled}
        onCheckedChange={onChange}
        aria-describedby={description ? `${id}-description` : undefined}
      />
      <FieldLabel htmlFor={id} className="items-center font-normal pointer-coarse:min-h-11">
        {label}
        {description && (
          <span id={`${id}-description`} className="text-muted-foreground">
            {description}
          </span>
        )}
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
 * The problems named at `fields`, by path, each shown by the control with its id: the browser's
 * own at once, and those the server's dry run adds as they arrive (`useAnswer`; owner, 24
 * October). Once per answer, focus goes to the first; a field's problem clears as its control
 * changes, until the next answer, and is never checked before a submit (interaction standard
 * IN-5). `unshown` is what no field shows: the whole error when no field shows a problem, else the
 * refusal the server added beside the fields, a missing permission or an archived Project.
 */
export function useProblems(error: Error | null, fields: [path: string, id: string][]) {
  const answer = useAnswer(error);
  const changed = useChangedSince(error, fields);
  const problems: Record<string, string | undefined> = Object.fromEntries(
    fields.map(([path, id]) => [path, changed.has(id) ? undefined : problemAt(answer, path)]),
  );
  // Once per answer: the fields and their problems as they stand when it arrives.
  const focusFirst = useEffectEvent((arrived: Error | null) => {
    if (!arrived) return;
    const first = fields.find(([path]) => problems[path]);
    if (first) focusShown(document.getElementById(first[1]));
  });
  useEffect(() => {
    focusFirst(error);
  }, [error]);
  const shown = fields.some(([path]) => problemAt(answer, path));
  const also = answer instanceof ApiError ? (answer.also ?? null) : null;
  return { problems, unshown: shown ? also : (also ?? answer) };
}

/**
 * The ids of `fields` whose control changed since `error` arrived: a press or a key in it, heard
 * on the document, so every form's fields clear their problem as they are edited. Heard as the
 * event bubbles, after React's own `onChange` has taken the value, and set a moment later: set in
 * the capture phase, its render ran first and put a controlled field's old value back, so the
 * first key after a refusal was lost. So a field whose own `onChange` stops the event's
 * propagation, as Record choice's search does (typing there fills nothing until a record is
 * chosen), keeps its problem while typed into, and clears it on the change it does let through.
 */
function useChangedSince(error: Error | null, fields: [path: string, id: string][]) {
  const [changed, setChanged] = useState({ error, ids: new Set<string>() });
  const ids = fields.map(([, id]) => id).join(" ");
  useEffect(() => {
    if (!error) return;
    const watched = new Set(ids.split(" "));
    const hear = (event: Event) => {
      const id = (event.target as HTMLElement | null)?.id;
      if (!id || !watched.has(id)) return;
      queueMicrotask(() =>
        setChanged((was) =>
          was.error === error && was.ids.has(id)
            ? was
            : { error, ids: new Set([...(was.error === error ? was.ids : []), id]) },
        ),
      );
    };
    document.addEventListener("input", hear);
    document.addEventListener("change", hear);
    return () => {
      document.removeEventListener("input", hear);
      document.removeEventListener("change", hear);
    };
  }, [error, ids]);
  return changed.error === error ? changed.ids : new Set<string>();
}
