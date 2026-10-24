import { slugOf } from "@ofrecord/schemas/slug";
import { Button } from "@ofrecord/ui/components/button";
import { Collapsible, CollapsibleContent } from "@ofrecord/ui/components/collapsible";
import { useForm, useStore } from "@tanstack/react-form";
import { Link, type LinkOptions, useNavigate } from "@tanstack/react-router";
import { ChevronRightIcon, PlusIcon } from "lucide-react";
import { type ReactNode, useId, useRef, useState } from "react";
import { CommandButton } from "@/components/command-button";
import { DisclosureTrigger } from "@/components/disclosure-trigger";
import { ErrorMessage } from "@/components/error-message";
import { TextField, useProblems } from "@/components/fields";
import { ListGroup, ListRow } from "@/components/list-rows";
import { Section } from "@/components/section";
import { useListNavigation } from "@/hooks/use-list-navigation";
import { focusShown } from "@/lib/focus";
import { FormDialog } from "./form-dialog";
import { useOfflineReason } from "./settings-layout";

/** A row of a definitions section, by the key its page is found by. */
export interface DefinitionRow {
  key: string;
  children: ReactNode;
}

/**
 * A project's definitions of one kind, its own listed (wave 7, SA-10), then the organization's
 * that apply here folded under one line that opens them, as Linear's team settings keep the
 * workspace's own apart; each row a link to its page, the keys moving through what is shown.
 */
export function DefinitionSection({
  title,
  create,
  empty,
  rows,
  archived = [],
  inherited,
  page,
}: {
  title: string;
  create?:
    | { label: string; form: (close: () => void, open: (key: string) => void) => ReactNode }
    | false
    | undefined;
  empty: string;
  rows: DefinitionRow[];
  /** The archived (wave 7, AU-4), behind "Archived (n)", closed at first, as an object's attributes are. */
  archived?: DefinitionRow[];
  /** The organization's of this kind that apply here, named by their plural noun ("policies"). */
  inherited?: { one: string; noun: string; rows: DefinitionRow[] } | undefined;
  page?: { link: (key: string) => LinkOptions; heading: string };
}) {
  const navigate = useNavigate();
  const [creating, setCreating] = useState(false);
  const [showing, setShowing] = useState(false);
  const listId = useId();
  const others = inherited?.rows ?? [];
  const shown = showing ? [...rows, ...others] : rows;
  const newButton = useRef<HTMLButtonElement>(null);
  const close = () => {
    setCreating(false);
    newButton.current?.focus();
  };
  const open = async (key: string) => {
    if (!page) return;
    await navigate(page.link(key));
    focusShown(document.getElementById(page.heading));
  };
  const { itemProps } = useListNavigation(page ? shown.map((r) => r.key) : [], (key) => {
    void open(key);
  });
  const list = (name: string, items: DefinitionRow[]) => (
    <ListGroup name={name} layout="plain">
      {items.map((r) => (
        <li key={r.key}>
          <ListRow
            layout="plain"
            {...(page ? { render: <Link {...page.link(r.key)} />, ...itemProps(r.key) } : {})}
            className="max-md:flex-col max-md:items-start max-md:gap-1"
          >
            {r.children}
          </ListRow>
        </li>
      ))}
    </ListGroup>
  );
  return (
    <Section
      title={title}
      actions={
        create && (
          <Button
            ref={newButton}
            variant="ghost"
            size="sm"
            touch
            aria-expanded={creating}
            onClick={() => setCreating(true)}
          >
            <PlusIcon aria-hidden />
            {create.label}
          </Button>
        )
      }
    >
      {create && (
        <FormDialog open={creating} title={create.label} onClose={close}>
          {create.form(close, (key) => void open(key))}
        </FormDialog>
      )}
      {!rows.length && !others.length && <p className="text-muted-foreground">{empty}</p>}
      {rows.length > 0 && list(title, rows)}
      {inherited && others.length > 0 && (
        <div className="flex flex-col gap-1">
          <Button
            variant="ghost"
            size="sm"
            touch
            aria-expanded={showing}
            aria-controls={listId}
            onClick={() => setShowing((now) => !now)}
            className="self-start text-muted-foreground"
          >
            <ChevronRightIcon
              aria-hidden
              className={showing ? "rotate-90 transition-transform" : "transition-transform"}
            />
            {others.length} organization {others.length === 1 ? inherited.one : inherited.noun}{" "}
            {others.length === 1 ? "applies" : "apply"} here
          </Button>
          <div id={listId}>{showing && list(`Organization ${inherited.noun}`, others)}</div>
        </div>
      )}
      {archived.length > 0 && (
        <Collapsible className="flex flex-col gap-2 text-muted-foreground">
          <DisclosureTrigger>Archived ({archived.length})</DisclosureTrigger>
          <CollapsibleContent render={<ul aria-label={`Archived ${title.toLowerCase()}`} />}>
            {archived.map((r) => (
              <li key={r.key}>
                <ListRow
                  layout="plain"
                  {...(page ? { render: <Link {...page.link(r.key)} /> } : {})}
                  className="max-md:flex-col max-md:items-start max-md:gap-1"
                >
                  {r.children}
                </ListRow>
              </li>
            ))}
          </CollapsibleContent>
        </Collapsible>
      )}
    </Section>
  );
}

/** A field a new definition takes beside its name and slug, at `path` in the create's input. */
export interface ExtraField {
  path: string;
  /** Beside the name, or after the slug. */
  at: "beside" | "after";
  initial?: string;
  field: (props: {
    id: string;
    value: string;
    onChange: (value: string) => void;
    problem: string | undefined;
  }) => ReactNode;
}

/** What a new definition's form sends: the name, the slug as typed or taken from the name, and each extra field. */
export type NewDefinitionValues = { name: string; slug: string; extra: Record<string, string> };

/**
 * A new definition's form in place (SET-X5: on TanStack Form, as every settings form with more than
 * one field is): its name, a slug that follows the name until typed in, the `extra` fields, its act
 * and Cancel; Escape cancels. The server alone checks what was sent, each problem at its field.
 */
export function NewDefinition({
  id: given,
  label,
  act,
  write,
  prefix,
  extra = [],
  onSubmit,
  onClose,
}: {
  id?: string;
  label: string;
  act: string;
  write: { error: Error | null; isPending: boolean };
  /** The slug a name with no letters takes, numbered. */
  prefix: string;
  extra?: ExtraField[];
  onSubmit: (values: NewDefinitionValues) => void;
  onClose: () => void;
}) {
  const own = useId();
  const id = given ?? own;
  const offline = useOfflineReason();
  const slugFrom = (name: string) => (name.trim() ? slugOf(name, prefix) : "");
  const form = useForm({
    defaultValues: {
      name: "",
      // Null while the slug follows the name.
      slug: null as string | null,
      extra: Object.fromEntries(extra.map((e) => [e.path, e.initial ?? ""])) as Record<
        string,
        string
      >,
    },
    onSubmit: ({ value }) =>
      onSubmit({ name: value.name, slug: value.slug ?? slugFrom(value.name), extra: value.extra }),
  });
  const name = useStore(form.store, (state) => state.values.name);
  const { problems, unshown } = useProblems(
    write.error,
    ["name", "slug", ...extra.map((e) => e.path)].map((path) => [path, `${id}-${path}`]),
  );
  const extraFields = (at: ExtraField["at"]) =>
    extra
      .filter((e) => e.at === at)
      .map((e) => (
        <form.Field key={e.path} name="extra">
          {(field) =>
            e.field({
              id: `${id}-${e.path}`,
              value: field.state.value[e.path] ?? "",
              onChange: (value) => field.handleChange({ ...field.state.value, [e.path]: value }),
              problem: problems[e.path],
            })
          }
        </form.Field>
      ));
  return (
    <form
      noValidate
      onSubmit={(event) => {
        event.preventDefault();
        void form.handleSubmit();
      }}
      onKeyDown={(event) => event.key === "Escape" && onClose()}
      aria-label={label}
      className="flex flex-col gap-3"
    >
      <div className="flex flex-col gap-3 md:flex-row md:flex-wrap md:items-start">
        <form.Field name="name">
          {(field) => (
            <TextField
              id={`${id}-name`}
              label="Name"
              value={field.state.value}
              onChange={(event) => field.handleChange(event.target.value)}
              problem={problems.name}
              aria-required
              autoFocus
            />
          )}
        </form.Field>
        {extraFields("beside")}
        <form.Field name="slug">
          {(field) => (
            <TextField
              id={`${id}-slug`}
              label="Slug"
              value={field.state.value ?? slugFrom(name)}
              onChange={(event) => field.handleChange(event.target.value || null)}
              problem={problems.slug}
              spellCheck={false}
            />
          )}
        </form.Field>
        {extraFields("after")}
        <div className="flex gap-2 md:mt-7">
          <CommandButton type="submit" touch pending={write.isPending} aria-describedby={offline}>
            {act}
          </CommandButton>
          <Button variant="ghost" touch onClick={onClose}>
            Cancel
          </Button>
        </div>
      </div>
      {unshown && <ErrorMessage error={unshown} />}
    </form>
  );
}
