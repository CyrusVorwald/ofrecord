import type { CaseDetail, FormField, FormSchema, Issue } from "@ofrecord/schemas";
import { Checkbox } from "@ofrecord/ui/components/checkbox";
import {
  Field,
  FieldDescription,
  FieldError,
  FieldGroup,
  FieldLabel,
  FieldLegend,
  FieldSet,
} from "@ofrecord/ui/components/field";
import { Input } from "@ofrecord/ui/components/input";
import {
  InputGroup,
  InputGroupAddon,
  InputGroupInput,
  InputGroupText,
} from "@ofrecord/ui/components/input-group";
import { Kbd } from "@ofrecord/ui/components/kbd";
import { NativeSelect, NativeSelectOption } from "@ofrecord/ui/components/native-select";
import { Textarea } from "@ofrecord/ui/components/textarea";
import {
  type FormEvent,
  type KeyboardEvent,
  type ReactNode,
  useEffect,
  useId,
  useState,
} from "react";
import { CommandButton } from "@/components/command-button";
import { ErrorMessage } from "@/components/error-message";
import { apple } from "@/components/shell/command-palette";
import { ApiError } from "@/lib/api";
import { useCommand } from "@/lib/command";
import { focusShown } from "@/lib/focus";
import { intakeValues } from "@/lib/intake";
import { useOnline } from "@/lib/online";

const OFFLINE = "You are offline. Starting a case needs a connection.";

/**
 * A process's intake form, read on submit and sent as `start-case`. The server alone checks the
 * values: each problem it names shows at its field until the field is edited, focus goes to the
 * first in the form's order, and the summary by the button says only what no field shows. Cmd or
 * Ctrl with Enter presses the button.
 */
export function IntakeForm({
  project,
  processId,
  schema,
  onStarted,
}: {
  project: { id: string };
  processId: string;
  schema: FormSchema;
  onStarted: (detail: CaseDetail) => Promise<unknown>;
}) {
  const id = useId();
  const online = useOnline();
  const command = useCommand("start-case", { projectId: project.id });
  const { error } = command;
  const issues = error instanceof ApiError ? (error.issues ?? []) : [];
  // The fields edited since this answer, whose problems no longer show.
  const [edited, setEdited] = useState({ answer: error, slugs: new Set<string>() });
  const cleared = edited.answer === error ? edited.slugs : new Set<string>();
  const problems = new Map(
    issues.filter((i) => i.path[0] === "intake_values").map((i) => [String(i.path[1]), i.message]),
  );
  const unshown = issues.filter((i) => !schema.fields.some((f) => at(i, f.slug)));
  const [started, setStarted] = useState(false);

  // Once, on arrival: a schema read again is a new object, and not an arrival.
  useEffect(() => focusShown(document.getElementById(`${id}-${schema.fields[0]?.slug}`)), []);
  // Once per answer, which is a new error each time the server refuses.
  useEffect(() => {
    const first = schema.fields.find((f) => issues.some((i) => at(i, f.slug)));
    if (first) focusShown(document.getElementById(`${id}-${first.slug}`));
  }, [error]);

  const submit = async (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    if (command.isPending || started) return;
    const values = intakeValues(schema, new FormData(event.currentTarget));
    const detail = await command.send({ process_id: processId, intake_values: values });
    if (!detail) return;
    // Pending until the case's page has opened, so the form never shows ready to send again.
    setStarted(true);
    await onStarted(detail);
  };
  const sendByKeys = (event: KeyboardEvent<HTMLFormElement>) => {
    if (event.key !== "Enter" || !(event.metaKey || event.ctrlKey)) return;
    event.preventDefault();
    // A press, so a disabled button sends nothing.
    document.getElementById(`${id}-send`)?.click();
  };
  const clear = (event: FormEvent<HTMLFormElement>) => {
    const { name } = event.target as HTMLInputElement;
    if (problems.has(name) && !cleared.has(name))
      setEdited({ answer: error, slugs: new Set([...cleared, name]) });
  };

  return (
    // The browser's own checks would be a second copy of the server's rules.
    <form
      noValidate
      onSubmit={submit}
      onKeyDown={sendByKeys}
      onChange={clear}
      className="flex max-w-2xl flex-col gap-6"
    >
      <FieldGroup>
        {schema.fields.map((field) => (
          <IntakeField
            key={field.slug}
            field={field}
            id={`${id}-${field.slug}`}
            problem={cleared.has(field.slug) ? undefined : problems.get(field.slug)}
          />
        ))}
      </FieldGroup>
      <div className="flex flex-col gap-2">
        {error && issues.length === 0 && <ErrorMessage error={error} />}
        {unshown.length > 0 && (
          <div role="alert">
            <ul className="ml-4 list-disc text-sm text-destructive">
              {unshown.map((i) => (
                <li key={i.path.join(".")}>{i.message}</li>
              ))}
            </ul>
          </div>
        )}
        {!online && (
          <p id={`${id}-offline`} className="text-sm text-muted-foreground">
            {OFFLINE}
          </p>
        )}
        <div className="flex items-center gap-3">
          <CommandButton
            id={`${id}-send`}
            type="submit"
            pending={command.isPending || started}
            disabled={started}
            aria-describedby={online ? undefined : `${id}-offline`}
            aria-keyshortcuts={apple ? "Meta+Enter" : "Control+Enter"}
            className="max-md:h-11 max-md:w-full max-md:text-base"
          >
            Start case
          </CommandButton>
          <Kbd aria-hidden className="max-md:hidden">
            {apple ? "⌘ Enter" : "Ctrl Enter"}
          </Kbd>
        </div>
      </div>
    </form>
  );
}

const at = (issue: Issue, slug: string) =>
  issue.path[0] === "intake_values" && issue.path[1] === slug;

/**
 * One field: its label, saying when it is optional, its description, its control, and the
 * server's problem with it last, where a check's result would follow.
 */
function IntakeField({
  field,
  id,
  problem,
}: {
  field: FormField;
  id: string;
  problem: string | undefined;
}) {
  const described =
    [
      field.description && `${id}-description`,
      field.type === "currency" && `${id}-currency`,
      problem && `${id}-error`,
    ]
      .filter(Boolean)
      .join(" ") || undefined;
  const control = {
    id,
    name: field.slug,
    "aria-invalid": problem ? true : undefined,
    "aria-required": field.required || undefined,
    "aria-describedby": described,
  };
  const label = (
    <>
      {field.label}{" "}
      {!field.required && field.type !== "checkbox" && (
        <span className="font-normal text-muted-foreground">(optional)</span>
      )}
    </>
  );
  const description = field.description && (
    <FieldDescription id={`${id}-description`}>{field.description}</FieldDescription>
  );
  // A description tied to its control, not an alert: focus on the field reads it out.
  const error = problem && (
    <FieldError id={`${id}-error`} role="none">
      {problem}
    </FieldError>
  );

  if (field.type === "checkbox") {
    return (
      <Field orientation="horizontal" data-invalid={problem ? true : undefined}>
        <Checkbox {...control} value="true" uncheckedValue="false" />
        <div className="flex flex-col gap-1">
          <FieldLabel htmlFor={id} className="max-md:min-h-11 max-md:items-center">
            {label}
          </FieldLabel>
          {description}
          {error}
        </div>
      </Field>
    );
  }
  if (field.type === "multi_select") {
    return (
      <FieldSet aria-describedby={described} data-invalid={problem ? true : undefined}>
        <FieldLegend variant="label">{label}</FieldLegend>
        {description}
        {field.options?.map((option, index) => (
          <Field key={option.id} orientation="horizontal">
            <Checkbox
              id={index === 0 ? id : `${id}-${option.id}`}
              name={field.slug}
              value={option.id}
              aria-invalid={problem ? true : undefined}
            />
            <FieldLabel
              htmlFor={index === 0 ? id : `${id}-${option.id}`}
              className="font-normal max-md:min-h-11 max-md:items-center"
            >
              {option.label}
            </FieldLabel>
          </Field>
        ))}
        {error}
      </FieldSet>
    );
  }
  return (
    <Field data-invalid={problem ? true : undefined}>
      <FieldLabel htmlFor={id}>{label}</FieldLabel>
      {description}
      {controlFor(field, control)}
      {error}
    </Field>
  );
}

type ControlProps = {
  id: string;
  name: string;
  "aria-invalid": boolean | undefined;
  "aria-required": boolean | undefined;
  "aria-describedby": string | undefined;
};

/** A field's control by its type (docs/client-architecture.md, starting a case). */
function controlFor(field: FormField, control: ControlProps): ReactNode {
  const line = "max-md:h-11";
  switch (field.type) {
    case "text":
      return field.attribute ? (
        <Input {...control} className={line} />
      ) : (
        <Textarea {...control} rows={2} />
      );
    case "email":
      return <Input {...control} type="email" autoComplete="email" className={line} />;
    case "phone":
      return <Input {...control} type="tel" autoComplete="tel" className={line} />;
    case "number":
      return <Input {...control} inputMode="decimal" className={line} />;
    case "currency":
      return (
        <InputGroup className={`${line} md:max-w-64`}>
          <InputGroupInput {...control} inputMode="decimal" className={line} />
          <InputGroupAddon align="inline-end">
            <InputGroupText id={`${control.id}-currency`}>{field.currency}</InputGroupText>
          </InputGroupAddon>
        </InputGroup>
      );
    case "date":
      return <Input {...control} type="date" className={`${line} md:max-w-64`} />;
    case "timestamp":
      return <Input {...control} type="datetime-local" className={`${line} md:max-w-64`} />;
    case "select":
      return (
        <NativeSelect
          {...control}
          defaultValue=""
          className="max-md:w-full max-md:*:data-[slot=native-select]:h-11"
        >
          <NativeSelectOption value="">{field.required ? "Choose one" : "None"}</NativeSelectOption>
          {field.options?.map((option) => (
            <NativeSelectOption key={option.id} value={option.id}>
              {option.label}
            </NativeSelectOption>
          ))}
        </NativeSelect>
      );
    default:
      return null;
  }
}
