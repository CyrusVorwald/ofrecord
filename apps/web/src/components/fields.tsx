import type { Issue } from "@ofrecord/schemas";
import { Alert } from "@ofrecord/ui/components/alert";
import { Checkbox } from "@ofrecord/ui/components/checkbox";
import { Field, FieldDescription, FieldLabel } from "@ofrecord/ui/components/field";
import { Input } from "@ofrecord/ui/components/input";
import { NativeSelect, NativeSelectOption } from "@ofrecord/ui/components/native-select";
import { Textarea } from "@ofrecord/ui/components/textarea";
import { cn } from "@ofrecord/ui/lib/utils";
import { type ComponentProps, type ReactNode, useEffect, useEffectEvent, useState } from "react";
import { ErrorLines } from "@/components/error-message";
import { FieldProblem } from "@/components/field-problem";
import { textLink } from "@/components/tab-link";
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

/**
 * An act's optional reason, kept in the audit log with it: Grant a role's and a delegation's.
 * `field` is the form's field of it.
 */
export function ReasonField({
  id,
  field,
  problem,
  placeholder,
  description,
}: {
  id: string;
  field: { state: { value: string }; handleChange: (value: string) => void };
  problem: string | undefined;
  placeholder?: string;
  description?: string;
}) {
  return (
    <TextField
      id={id}
      label="Reason (optional)"
      placeholder={placeholder}
      description={description}
      value={field.state.value}
      onChange={(event) => field.handleChange(event.target.value)}
      problem={problem}
    />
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
  pending,
  onChange,
  onKeyDown,
  className,
  ...select
}: {
  id: string;
  label: string;
  hideLabel?: boolean;
  problem?: string | undefined;
  /** What the choice means, or why it is fixed, under it (wave 7, SA-4). */
  description?: ReactNode;
  /**
   * Its choice is being saved (D-2): it shows the choice from the write's own input, greyed, takes
   * no other pick by a key, a tap or a click, and keeps focus, where a select natively disabled
   * under focus would drop it to the page's body (KB-4).
   */
  pending?: boolean | undefined;
  onChange?: (value: string) => void;
} & Omit<ComponentProps<typeof NativeSelect>, "onChange">) {
  return (
    <Field
      data-invalid={problem ? true : undefined}
      className={className}
      // A press beside the select while it is saved leaves focus on it.
      onMouseDown={pending ? (event) => event.preventDefault() : undefined}
    >
      {/* Its id names a group the select stands for, such as the process editor's Reminders. */}
      <FieldLabel id={`${id}-label`} htmlFor={id} className={hideLabel ? "sr-only" : undefined}>
        {label}
      </FieldLabel>
      <NativeSelect
        {...select}
        id={id}
        aria-disabled={pending || select["aria-disabled"]}
        aria-busy={pending || undefined}
        onKeyDown={
          pending
            ? (event) => {
                // Tab moves on, and Escape stays a dialog's to close it.
                if (event.key !== "Tab" && event.key !== "Escape") event.preventDefault();
                onKeyDown?.(event);
              }
            : onKeyDown
        }
        onChange={
          onChange &&
          ((event) => {
            if (!pending) onChange(event.target.value);
          })
        }
        aria-invalid={problem ? true : undefined}
        aria-describedby={describedBy(id, description, problem)}
        data-touch
        // No press reaches it while saved: iOS Safari opens the picker on the tap, after mousedown,
        // so preventing mousedown alone would not keep its list shut.
        className={cn("w-full text-foreground", pending && "opacity-50 *:pointer-events-none")}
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

/** A problem a field shows, by the id of its control: an error summary's link to it. */
export interface Listed {
  id: string;
  message: string;
}

/** What a press or a key on a control can focus: a field's own control, or a group's first. */
const FOCUSABLE =
  "input:not([type=hidden]):not([disabled]), select:not([disabled]), textarea:not([disabled]), button:not([disabled]), [tabindex]:not([tabindex='-1'])";

/**
 * The control with the field's `id` when it can take focus, else its first that can: a radio
 * group's or a checkbox group's first, whose fieldset has the field's id.
 */
const fieldControl = (id: string) => {
  const field = document.getElementById(id);
  if (!field || field.matches(FOCUSABLE)) return field;
  return field.querySelector<HTMLElement>(FOCUSABLE) ?? field;
};

/**
 * The problems named at `fields`, by path, each shown by the control with its id: the browser's
 * own at once, and those the server's dry run adds as they arrive (`useAnswer`; owner, 24
 * October). Once per answer, focus goes to the first; a field's problem clears as its control, or
 * any other control of it, changes, until the next answer, and is never checked before a submit
 * (interaction standard IN-5). `unshown` is what no field shows: the whole error when no field
 * shows a problem, else the refusal the server added beside the fields, a missing permission or an
 * archived Project. `listed` is each problem shown, in the order of `fields`. Given `summary`, the
 * id of a long form's `ErrorSummary`, focus goes to it instead, once per answer, when it is drawn.
 */
export function useProblems(
  error: Error | null,
  fields: [path: string, id: string][],
  { summary }: { summary?: string } = {},
) {
  const answer = useAnswer(error);
  const changed = useChangedSince(error, fields);
  const problems: Record<string, string | undefined> = Object.fromEntries(
    fields.map(([path, id]) => [path, changed.has(id) ? undefined : problemAt(answer, path)]),
  );
  const listed: Listed[] = [];
  for (const [path, id] of fields) {
    const message = problems[path];
    if (message && !listed.some((item) => item.id === id)) listed.push({ id, message });
  }
  // Once per answer: the fields and their problems as they stand when it arrives.
  const focusFirst = useEffectEvent((arrived: Error | null) => {
    if (!arrived) return;
    const box = summary && document.getElementById(summary);
    if (box) return focusShown(box);
    const first = fields.find(([path]) => problems[path]);
    if (first) focusShown(fieldControl(first[1]));
  });
  useEffect(() => {
    focusFirst(error);
  }, [error]);
  const shown = fields.some(([path]) => problemAt(answer, path));
  const also = answer instanceof ApiError ? (answer.also ?? null) : null;
  return { problems, listed, unshown: shown ? also : (also ?? answer) };
}

/** A radio's or a checkbox's: what its group's legend names, rather than its own label. */
const IN_GROUP = "[type=radio],[type=checkbox],[role=radio],[role=checkbox]";

/**
 * Focuses the field with `id` from its summary's link, as GOV.UK's error summary does: its label,
 * or a group's legend, scrolled into view first, so a sticky header never hides what names it.
 */
function focusField(id: string) {
  const control = fieldControl(id);
  if (!control) return;
  const legend = control.matches(IN_GROUP) && control.closest("fieldset")?.querySelector("legend");
  const label =
    legend ||
    (control.id && document.querySelector(`label[for="${CSS.escape(control.id)}"]`)) ||
    control;
  label.scrollIntoView({ block: "start" });
  control.focus({ preventScroll: true });
}

/**
 * A long form's error summary (interaction standard IN-5, FM-1), as the emailed pages draw theirs
 * and GOV.UK's current pattern: a box that takes focus with no role of its own, holding the one
 * alert, "There is a problem", each problem a field shows a link to that field (`listed`), then
 * each problem no field shows (`others`) and the refusal no field shows (`unshown`), unlinked.
 * Nothing when there is none. `id` is the one given `useProblems` as its `summary`. A link focuses
 * its field and leaves the address alone.
 */
export function ErrorSummary({
  id,
  listed,
  others = [],
  unshown,
}: {
  id: string;
  listed: Listed[];
  others?: readonly Issue[];
  unshown: unknown;
}) {
  if (!listed.length && !others.length && !unshown) return null;
  return (
    <div
      id={id}
      tabIndex={-1}
      className="rounded-lg outline-none focus-visible:ring-2 focus-visible:ring-ring"
    >
      {/* Lines join it after it shows, the server's dry run's: only those are read, not the whole. */}
      <Alert variant="destructive" className="gap-1" aria-atomic="false">
        <h2 className="font-medium">There is a problem</h2>
        <ul className="flex flex-col">
          {listed.map((item) => (
            <li key={item.id}>
              <a
                href={`#${item.id}`}
                className={textLink}
                onClick={(event) => {
                  // The router owns the address: the link moves focus, not the page.
                  event.preventDefault();
                  focusField(item.id);
                }}
              >
                {item.message}
              </a>
            </li>
          ))}
          {others.map((issue) => (
            <li key={`${issue.path.join(".")} ${issue.message}`}>{issue.message}</li>
          ))}
          {!!unshown && (
            <li className="flex flex-col gap-0.5">
              <ErrorLines error={unshown} />
            </li>
          )}
        </ul>
      </Alert>
    </div>
  );
}

/**
 * The watched id a change on `target` is for: the target's own id, an ancestor's (a fieldset that
 * has the field's id), or one the target's id extends by `-` and more (a multi-select's other
 * choices and an address's other parts, `${id}-<option>` and `${id}-<part>`, ValueControl's ids).
 * Where several match, the longest wins, so a field never clears its neighbour's problem.
 */
function watchedOf(target: Element | null, watched: ReadonlySet<string>) {
  if (!target) return undefined;
  let found: string | undefined;
  const take = (id: string) => {
    if (watched.has(id) && id.length > (found?.length ?? 0)) found = id;
  };
  for (let at: Element | null = target; at; at = at.parentElement) if (at.id) take(at.id);
  const own = target.id;
  if (own)
    for (let cut = own.lastIndexOf("-"); cut > 0; cut = own.lastIndexOf("-", cut - 1))
      take(own.slice(0, cut));
  return found;
}

/**
 * The ids of `fields` whose control changed since `error` arrived: a press or a key in it, or in
 * any other control of the field (`watchedOf`), heard on the document, so every form's fields
 * clear their problem as they are edited. Heard as the event bubbles, after React's own `onChange`
 * has taken the value, and set a moment later: set in the capture phase, its render ran first and
 * put a controlled field's old value back, so the first key after a refusal was lost. So a field
 * whose own `onChange` stops the event's propagation, as Record choice's search does (typing there
 * fills nothing until a record is chosen), keeps its problem while typed into, and clears it on the
 * change it does let through.
 */
function useChangedSince(error: Error | null, fields: [path: string, id: string][]) {
  const [changed, setChanged] = useState({ error, ids: new Set<string>() });
  const ids = fields.map(([, id]) => id).join(" ");
  useEffect(() => {
    if (!error) return;
    const watched = new Set(ids.split(" "));
    const hear = (event: Event) => {
      const id = watchedOf(event.target as Element | null, watched);
      if (!id) return;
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
