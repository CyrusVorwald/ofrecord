import type { AppManifest } from "@ofrecord/schemas";
import { operationTitle } from "@ofrecord/schemas/operation-text";
import { type OperationName, operations } from "@ofrecord/schemas/operations";
import { Button } from "@ofrecord/ui/components/button";
import { useForm, useStore } from "@tanstack/react-form";
import { PlusIcon, XIcon } from "lucide-react";
import { type FormEvent, type ReactNode, useId, useState } from "react";
import { Select, selectOptions, TextareaField, TextField } from "@/components/fields";

/** The API version a manifest made here names: the one this deployment serves. */
const API_VERSION = "2026-10-11";

/**
 * Every operation, for a Scope's choice, by its plain title with its name after it (SA-11); the
 * server refuses one no app may hold.
 */
const operationChoices = (Object.keys(operations) as OperationName[])
  .sort()
  .map((op) => [op, `${operationTitle(op)} (${op})`] as const);

/** A name as an app's slug: lowercase letters, digits, and dashes, at most 40. */
export const slugOf = (name: string): string =>
  name
    .toLowerCase()
    .normalize("NFKD")
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "")
    .slice(0, 40)
    .replace(/-+$/, "");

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
}: {
  id: string;
  legend: string;
  rows: Row[];
  first: (row: Row, change: (value: string) => void) => ReactNode;
  add: string;
  onChange: (rows: Row[]) => void;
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
            problem={undefined}
            id={`${id}-${row.key}-purpose`}
            label={`Purpose ${i + 1}`}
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
    slug: fields.slug.trim() || slugOf(fields.name),
    name: fields.name.trim(),
    ...(fields.description.trim() ? { description: fields.description.trim() } : {}),
    ...(fields.publisher.trim() ? { publisher: fields.publisher.trim() } : {}),
    api_version: API_VERSION,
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

/** The install's first step as a form: Escape cancels it, and its fields stack. */
export function ManifestForm({
  label,
  onSubmit,
  onCancel,
  children,
}: {
  label: string;
  onSubmit: (event: FormEvent<HTMLFormElement>) => void;
  onCancel: () => void;
  children: ReactNode;
}) {
  return (
    <form
      noValidate
      onSubmit={onSubmit}
      onKeyDown={(event) => event.key === "Escape" && onCancel()}
      aria-label={label}
      className="flex flex-col gap-4"
    >
      {children}
    </form>
  );
}

/**
 * Describing an app by a form (parity P-B2), as Linear creates an OAuth application: its name,
 * slug, publisher, what it asks for and why, where it sends, and its key; Review then shows the
 * same consent a pasted manifest does, and nothing is granted until Install, where the server
 * checks it. Held by TanStack Form (SET-X5); the one thing checked here is that the key is JSON.
 */
export function DescribeApp({
  onRead,
  onPaste,
  onCancel,
}: {
  onRead: (manifest: AppManifest) => void;
  onPaste: () => void;
  onCancel: () => void;
}) {
  const id = useId();
  const [problem, setProblem] = useState<string>();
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
    onSubmit: ({ value }) =>
      handOn(
        manifestOf({
          ...value,
          slug: value.slug ?? slugOf(value.name),
          publicKey: value.public_key,
        }),
        setProblem,
        onRead,
      ),
  });
  const name = useStore(form.store, (state) => state.values.name);
  const submit = (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    void form.handleSubmit();
  };
  return (
    <ManifestForm label="Describe an app" onSubmit={submit} onCancel={onCancel}>
      <div className="flex flex-col gap-4 md:flex-row">
        <form.Field name="name">
          {(field) => (
            <TextField
              problem={undefined}
              id={`${id}-name`}
              label="Name"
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
              problem={undefined}
              id={`${id}-slug`}
              label="Slug"
              description={`Its channel is app:${field.state.value ?? (slugOf(name) || "…")}.`}
              value={field.state.value ?? slugOf(name)}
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
              problem={undefined}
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
              problem={undefined}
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
            first={(row, change) => (
              <Select
                id={`${id}-scope-${row.key}`}
                label="Operation"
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
            first={(row, change) => (
              <TextField
                problem={undefined}
                id={`${id}-host-${row.key}`}
                label="Host"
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
            problem={problem}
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
