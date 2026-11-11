import type { AppManifest } from "@ofrecord/schemas";
import { newestApiVersion } from "@ofrecord/schemas/api-versions";
import { operationTitle } from "@ofrecord/schemas/operation-text";
import { type OperationName, operations } from "@ofrecord/schemas/operations";
import { slugOf } from "@ofrecord/schemas/slug";
import { Button } from "@ofrecord/ui/components/button";
import { useForm, useStore } from "@tanstack/react-form";
import { PlusIcon, XIcon } from "lucide-react";
import { type FormEvent, type ReactNode, useId, useState } from "react";
import {
  ErrorSummary,
  Select,
  selectOptions,
  TextareaField,
  TextField,
  useProblems,
} from "@/components/fields";
import { ApiError } from "@/lib/api";
import { useAnswer } from "@/lib/form-answer";

/**
 * Every operation, for a Scope's choice, by its plain title with its name after it (SA-11); the
 * server refuses one no app may hold.
 */
const operationChoices = (Object.keys(operations) as OperationName[])
  .sort()
  .map((op) => [op, `${operationTitle(op)} (${op})`] as const);

/**
 * A name as an app's slug, by the shared rule: a letter first, accents dropped, at most 40, as the
 * manifest's slug takes it (`appSlug`); none for no name, so the form asks for the name instead.
 */
const appSlugOf = (name: string): string => (name.trim() ? slugOf(name, "app", 40) : "");

interface Row {
  key: number;
  first: string;
  purpose: string;
}

/**
 * Lines a manifest lists, each with its purpose: Scopes by operation, or hosts. Each row is a field
 * pair with a remove button, and Add adds another, as Linear's OAuth application form lists its
 * redirect addresses.
 */
function Rows({
  id,
  legend,
  rows,
  first,
  add,
  onChange,
  problemOf,
}: {
  id: string;
  legend: string;
  rows: Row[];
  first: (row: Row, change: (value: string) => void) => ReactNode;
  add: string;
  onChange: (rows: Row[]) => void;
  /** The problem a refused install named at a control, by its id. */
  problemOf: (id: string) => string | undefined;
}) {
  const set = (key: number, patch: Partial<Row>) =>
    onChange(rows.map((r) => (r.key === key ? { ...r, ...patch } : r)));
  return (
    <fieldset className="flex flex-col gap-2">
      <legend className="mb-1 text-sm font-medium">{legend}</legend>
      {rows.map((row, i) => (
        <div key={row.key} className="flex flex-col gap-2 md:flex-row md:items-end">
          {first(row, (value) => set(row.key, { first: value }))}
          <TextField
            id={`${id}-${row.key}-purpose`}
            label={`Purpose ${i + 1}`}
            problem={problemOf(`${id}-${row.key}-purpose`)}
            value={row.purpose}
            onChange={(event) => set(row.key, { purpose: event.target.value })}
          />
          <Button
            variant="ghost"
            size="icon"
            touch
            aria-label={`Remove line ${i + 1}`}
            onClick={() => onChange(rows.filter((r) => r.key !== row.key))}
          >
            <XIcon aria-hidden />
          </Button>
        </div>
      ))}
      <div>
        <Button
          variant="ghost"
          size="sm"
          touch
          onClick={() =>
            onChange([
              ...rows,
              { key: Math.max(0, ...rows.map((r) => r.key)) + 1, first: "", purpose: "" },
            ])
          }
        >
          <PlusIcon aria-hidden />
          {add}
        </Button>
      </div>
    </fieldset>
  );
}

/** The manifest the form describes, rows left blank dropped; the server checks the rest. */
export function manifestOf(fields: {
  name: string;
  slug: string;
  description: string;
  publisher: string;
  scopes: Row[];
  hosts: Row[];
  publicKey: string;
}): AppManifest | string {
  let publicKey: AppManifest["public_key"];
  if (fields.publicKey.trim()) {
    try {
      publicKey = JSON.parse(fields.publicKey) as AppManifest["public_key"];
    } catch {
      return "Give the public key as a JWK, in JSON.";
    }
  }
  const filled = (rows: Row[]) => rows.filter((r) => r.first.trim());
  return {
    slug: fields.slug.trim() || appSlugOf(fields.name),
    name: fields.name.trim(),
    ...(fields.description.trim() ? { description: fields.description.trim() } : {}),
    ...(fields.publisher.trim() ? { publisher: fields.publisher.trim() } : {}),
    api_version: newestApiVersion,
    scopes: filled(fields.scopes).map((r) => ({ operation: r.first, purpose: r.purpose.trim() })),
    ...(filled(fields.hosts).length
      ? {
          hosts: filled(fields.hosts).map((r) => ({
            host: r.first.trim().toLowerCase(),
            purpose: r.purpose.trim(),
          })),
        }
      : {}),
    ...(publicKey ? { public_key: publicKey } : {}),
  };
}

/** A manifest read, or the sentence that says why not, handed on. */
export function handOn(
  read: AppManifest | string,
  setProblem: (problem: string) => void,
  onRead: (manifest: AppManifest) => void,
): void {
  if (typeof read === "string") setProblem(read);
  else onRead(read);
}

/**
 * The install's first step as a form in its dialog, which Escape closes: its error summary, when
 * it has one, at the top, then its fields, which stack.
 */
export function ManifestForm({
  label,
  onSubmit,
  summary,
  children,
}: {
  label: string;
  onSubmit: (event: FormEvent<HTMLFormElement>) => void;
  summary?: ReactNode;
  children: ReactNode;
}) {
  return (
    <form noValidate onSubmit={onSubmit} aria-label={label} className="flex flex-col gap-4">
      {summary}
      {children}
    </form>
  );
}

/** The members of a public key, each a problem the key's field shows (`contracts/apps.ts`). */
const KEY_PARTS = ["kty", "crv", "x", "y", "n", "e", "kid", "alg", "use"];

/** The rows a manifest was made from, by their keys, blank ones dropped as `manifestOf` drops them. */
const keptKeys = (rows: Row[]) => rows.filter((r) => r.first.trim()).map((r) => r.key);

/** A key that is not JSON, refused at the key as the install's own check refuses a field. */
const notJson = (sentence: string) =>
  new ApiError(400, {
    error: { code: "invalid", message: sentence, request_id: null },
    issues: [{ path: ["manifest", "public_key"], message: sentence }],
  });

/**
 * Each path a refused install names in a described manifest, with the id of the control that shows
 * it: the scopes and hosts by their index among the rows sent, a manifest with no scope at the
 * first scope's operation, and the key and its members at the key.
 */
function manifestFields(id: string, sent: { scopes: number[]; hosts: number[] }) {
  const fields: [string, string][] = [
    ["manifest.name", `${id}-name`],
    ["manifest.slug", `${id}-slug`],
    ["manifest.publisher", `${id}-publisher`],
    ["manifest.description", `${id}-description`],
  ];
  sent.scopes.forEach((key, i) => {
    fields.push(
      [`manifest.scopes.${i}.operation`, `${id}-scope-${key}`],
      [`manifest.scopes.${i}.group`, `${id}-scope-${key}`],
      [`manifest.scopes.${i}`, `${id}-scope-${key}`],
      [`manifest.scopes.${i}.purpose`, `${id}-scopes-${key}-purpose`],
    );
  });
  if (sent.scopes[0] !== undefined)
    fields.push(["manifest.scopes", `${id}-scope-${sent.scopes[0]}`]);
  sent.hosts.forEach((key, i) => {
    fields.push(
      [`manifest.hosts.${i}.host`, `${id}-host-${key}`],
      [`manifest.hosts.${i}.purpose`, `${id}-hosts-${key}-purpose`],
    );
  });
  fields.push(["manifest.public_key", `${id}-key`]);
  for (const part of KEY_PARTS) fields.push([`manifest.public_key.${part}`, `${id}-key`]);
  return fields;
}

/**
 * Describing an app by a form (parity P-B2), as Linear creates an OAuth application: its name,
 * slug, publisher, what it asks for and why, where it sends, and its key; Review then shows the
 * same consent a pasted manifest does, and nothing is granted until Install, where it is checked.
 * Held by TanStack Form (SET-X5); the one thing checked here is that the key is JSON. A long form:
 * Install's refusal of what it describes (`refused`) comes back here, each problem at its field
 * and in the error summary, which takes focus (IN-5, FM-1).
 */
export function DescribeApp({
  refused,
  onRead,
  onPaste,
  onCancel,
}: {
  refused: Error | null;
  onRead: (manifest: AppManifest) => void;
  onPaste: () => void;
  onCancel: () => void;
}) {
  const id = useId();
  // The key's own problem, found on Review, in the same slot as Install's refusal.
  const [checked, setChecked] = useState<Error | null>(null);
  // The rows the last manifest was made from, by key, so a refusal's index finds its row.
  const [sent, setSent] = useState<{ scopes: number[]; hosts: number[] }>({
    scopes: [],
    hosts: [],
  });
  const fields = manifestFields(id, sent);
  const { problems, listed, unshown } = useProblems(checked ?? refused, fields, {
    summary: `${id}-problems`,
  });
  // A refused part of the manifest no field shows, its API version or a host when none is listed,
  // is said in the summary, unlinked, as New case says its own (D-7).
  const answer = useAnswer(checked ?? refused);
  const others = (answer instanceof ApiError ? (answer.issues ?? []) : [])
    .filter((issue) => issue.path[0] === "manifest")
    .filter((issue) => !fields.some(([path]) => path === issue.path.join(".")));
  const problemOf = (control: string) =>
    fields.map(([path, at]) => (at === control ? problems[path] : undefined)).find(Boolean);
  const form = useForm({
    defaultValues: {
      name: "",
      slug: null as string | null,
      publisher: "",
      description: "",
      scopes: [{ key: 1, first: "list-cases", purpose: "" }] as Row[],
      hosts: [] as Row[],
      public_key: "",
    },
    onSubmit: ({ value }) => {
      setSent({ scopes: keptKeys(value.scopes), hosts: keptKeys(value.hosts) });
      setChecked(null);
      handOn(
        manifestOf({
          ...value,
          slug: value.slug ?? appSlugOf(value.name),
          publicKey: value.public_key,
        }),
        (sentence) => setChecked(notJson(sentence)),
        onRead,
      );
    },
  });
  const name = useStore(form.store, (state) => state.values.name);
  const submit = (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    void form.handleSubmit();
  };
  return (
    <ManifestForm
      label="Describe an app"
      onSubmit={submit}
      summary={
        <ErrorSummary
          id={`${id}-problems`}
          listed={listed}
          others={others}
          // The refusal's general sentence goes once its parts say what is wrong.
          unshown={others.length && unshown === answer ? null : unshown}
        />
      }
    >
      <div className="flex flex-col gap-4 md:flex-row">
        <form.Field name="name">
          {(field) => (
            <TextField
              id={`${id}-name`}
              label="Name"
              problem={problemOf(`${id}-name`)}
              value={field.state.value}
              onChange={(event) => field.handleChange(event.target.value)}
              aria-required
              autoFocus
            />
          )}
        </form.Field>
        <form.Field name="slug">
          {(field) => (
            <TextField
              id={`${id}-slug`}
              label="Slug"
              problem={problemOf(`${id}-slug`)}
              description={`Its channel is app:${field.state.value ?? (appSlugOf(name) || "…")}.`}
              value={field.state.value ?? appSlugOf(name)}
              onChange={(event) => field.handleChange(event.target.value)}
            />
          )}
        </form.Field>
      </div>
      <div className="flex flex-col gap-4 md:flex-row">
        <form.Field name="publisher">
          {(field) => (
            <TextField
              id={`${id}-publisher`}
              label="Publisher"
              problem={problemOf(`${id}-publisher`)}
              value={field.state.value}
              onChange={(event) => field.handleChange(event.target.value)}
            />
          )}
        </form.Field>
        <form.Field name="description">
          {(field) => (
            <TextField
              id={`${id}-description`}
              label="Description"
              problem={problemOf(`${id}-description`)}
              value={field.state.value}
              onChange={(event) => field.handleChange(event.target.value)}
            />
          )}
        </form.Field>
      </div>
      <form.Field name="scopes">
        {(field) => (
          <Rows
            id={`${id}-scopes`}
            legend="It asks to"
            rows={field.state.value}
            add="Add a scope"
            onChange={field.handleChange}
            problemOf={problemOf}
            first={(row, change) => (
              <Select
                id={`${id}-scope-${row.key}`}
                label="Operation"
                problem={problemOf(`${id}-scope-${row.key}`)}
                value={row.first}
                onChange={change}
                className="md:flex-1"
              >
                {selectOptions(operationChoices)}
              </Select>
            )}
          />
        )}
      </form.Field>
      <form.Field name="hosts">
        {(field) => (
          <Rows
            id={`${id}-hosts`}
            legend="It sends to"
            rows={field.state.value}
            add="Add a host"
            onChange={field.handleChange}
            problemOf={problemOf}
            first={(row, change) => (
              <TextField
                id={`${id}-host-${row.key}`}
                label="Host"
                problem={problemOf(`${id}-host-${row.key}`)}
                placeholder="hooks.example.com"
                value={row.first}
                onChange={(event) => change(event.target.value)}
              />
            )}
          />
        )}
      </form.Field>
      <form.Field name="public_key">
        {(field) => (
          <TextareaField
            id={`${id}-key`}
            label="Public key"
            description="Optional. A P-256 or RSA key of at least 2048 bits, as a JWK, if the app signs its token requests."
            problem={problemOf(`${id}-key`)}
            rows={3}
            value={field.state.value}
            onChange={(event) => field.handleChange(event.target.value)}
          />
        )}
      </form.Field>
      <div className="flex flex-wrap gap-2">
        <Button type="submit" touch>
          Review
        </Button>
        <Button variant="ghost" touch onClick={onPaste}>
          Paste a manifest instead
        </Button>
        <Button variant="ghost" touch onClick={onCancel}>
          Cancel
        </Button>
      </div>
    </ManifestForm>
  );
}
