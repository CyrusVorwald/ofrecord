import { slugOf } from "@ofrecord/schemas/slug";
import { Button } from "@ofrecord/ui/components/button";
import { Collapsible, CollapsibleContent } from "@ofrecord/ui/components/collapsible";
import { useForm, useStore } from "@tanstack/react-form";
import { useSuspenseQuery } from "@tanstack/react-query";
import { Link, type LinkOptions, useNavigate } from "@tanstack/react-router";
import { PlusIcon } from "lucide-react";
import { type ReactNode, useId, useState } from "react";
import { ActorName } from "@/components/actor-name";
import { DisclosureTrigger } from "@/components/disclosure-trigger";
import { TextField, useProblems } from "@/components/fields";
import { DialogForm, FormDialog } from "@/components/form-dialog";
import { ListGroup, ListRow, rowStandard } from "@/components/list-rows";
import { Section } from "@/components/section";
import { useListNavigation } from "@/hooks/use-list-navigation";
import { focusShown } from "@/lib/focus";
import { counted, formatShortDate, grouped, noun } from "@/lib/format";
import { type DefinitionSummary, definitionSummaries } from "@/lib/tables";

/** A row of a definitions section, by the key its page is found by. */
export interface DefinitionRow {
  key: string;
  /** What the filter matches: its name. */
  name: string;
  children: ReactNode;
}

/** Past this many rows a section offers a filter by name (AU-5). */
const FILTER_FROM = 8;

/**
 * What the authoring index says under a definition's name (AU-5), as Airtable's "Last updated by"
 * and Zapier's Last modified: "Changed 3 Oct by Avery Admin", what uses it, and "Your draft"
 * where the reader keeps an unpublished one.
 */
export function SummaryLine({ summary }: { summary: DefinitionSummary | undefined }) {
  if (!summary) return null;
  const parts: ReactNode[] = [];
  if (summary.changed_at && summary.changed_by_actor_id)
    parts.push(
      <span key="changed">
        Changed {formatShortDate(summary.changed_at)} by{" "}
        <ActorName id={summary.changed_by_actor_id} />
      </span>,
    );
  if (summary.kind === "policy" && (summary.citing_requirements || summary.decisions))
    parts.push(
      <span key="cited">
        {counted(summary.citing_requirements, "citing step")} ·{" "}
        {counted(summary.decisions, "decision")}
      </span>,
    );
  else if (summary.used_by.length)
    parts.push(<span key="used">Used by {summary.used_by.map((u) => u.name).join(", ")}</span>);
  if (summary.your_draft) parts.push(<span key="draft">Your draft</span>);
  return parts.length ? (
    <span className="flex flex-wrap gap-x-3 text-muted-foreground md:ml-auto">{parts}</span>
  ) : null;
}

/** The authoring index's summaries of a project, by id (AU-5). */
export const useSummaries = (projectId: string) =>
  new Map(useSuspenseQuery(definitionSummaries(projectId)).data.items.map((s) => [s.id, s]));

/** "1 decision", "39 decisions". */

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
    | {
        label: string;
        form: (close: () => void, open: (key: string) => void) => ReactNode;
        /** The id of the field focused as the dialog opens, where it is not the first control. */
        focus?: string;
      }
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
  const [unfolded, setShowing] = useState(false);
  const { all, filter, setFilter, typed, own, others } = useFiltered(rows, inherited?.rows ?? []);
  // Typing opens the organization's that match, as a search over the whole section.
  const showing = unfolded || (typed !== "" && others.length > 0);
  const shown = showing ? [...own, ...others] : own;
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
            // The row standard (VS-1): one 44 px line from 768 px, its meta 12 px.
            className={`text-xs max-md:flex-col max-md:items-start max-md:gap-1 md:items-center ${rowStandard.one}`}
          >
            {r.children}
          </ListRow>
        </li>
      ))}
    </ListGroup>
  );
  return (
    <Section
      id={title.toLowerCase()}
      title={title}
      actions={
        create && (
          // A layer over the list, its New the trigger that says it is open (review S8).
          <FormDialog
            open={creating}
            onOpenChange={setCreating}
            title={create.label}
            size="lg"
            initialFocus={create.focus}
            trigger={
              <Button variant="ghost" size="sm" touch>
                <PlusIcon aria-hidden />
                {create.label}
              </Button>
            }
          >
            {create.form(
              () => setCreating(false),
              (key) => void open(key),
            )}
          </FormDialog>
        )
      }
    >
      {all.length > FILTER_FROM && (
        <SectionFilter noun={title.toLowerCase()} value={filter} onChange={setFilter} />
      )}
      <EmptyLine
        noun={title.toLowerCase()}
        filter={typed && !own.length && !others.length ? filter.trim() : null}
        empty={all.length ? null : empty}
        clear={() => setFilter("")}
      />
      {own.length > 0 && list(title, own)}
      {inherited && others.length > 0 && (
        <Collapsible open={showing} onOpenChange={setShowing} className="flex flex-col gap-1">
          <DisclosureTrigger>
            {grouped(others.length)} organization{" "}
            {noun(others.length, inherited.one, inherited.noun)}{" "}
            {noun(others.length, "applies", "apply")} here
          </DisclosureTrigger>
          <CollapsibleContent>{list(`Organization ${inherited.noun}`, others)}</CollapsibleContent>
        </Collapsible>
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
                  className={`text-xs max-md:flex-col max-md:items-start max-md:gap-1 md:items-center ${rowStandard.one}`}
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

/** A section's rows and the organization's, narrowed by what is typed in its filter (AU-5). */
function useFiltered(rows: DefinitionRow[], inherited: DefinitionRow[]) {
  const [filter, setFilter] = useState("");
  const typed = filter.trim().toLowerCase();
  const matches = (r: DefinitionRow) => !typed || r.name.toLowerCase().includes(typed);
  return {
    all: [...rows, ...inherited],
    filter,
    setFilter,
    typed,
    own: rows.filter(matches),
    others: inherited.filter(matches),
  };
}

/** The filter over a long section (AU-5): typing narrows it by name, Escape clears it. */
function SectionFilter({
  noun,
  value,
  onChange,
}: {
  noun: string;
  value: string;
  onChange: (value: string) => void;
}) {
  const id = useId();
  return (
    <TextField
      id={id}
      label={`Filter ${noun}`}
      hideLabel
      type="search"
      placeholder={`Filter ${noun}`}
      value={value}
      onChange={(event) => onChange(event.target.value)}
      onKeyDown={(event) => {
        if (event.key === "Escape" && value) {
          event.preventDefault();
          onChange("");
        }
      }}
      className="max-w-xs"
    />
  );
}

/** What a section says with no rows: none match the `filter`, with Clear filter, or it is `empty`. */
function EmptyLine({
  noun,
  filter,
  empty,
  clear,
}: {
  noun: string;
  filter: string | null;
  empty: string | null;
  clear: () => void;
}) {
  if (filter)
    return (
      <div className="flex items-center gap-3 text-muted-foreground">
        <p>
          No {noun} match {filter}.
        </p>
        <Button variant="ghost" size="sm" touch onClick={clear}>
          Clear filter
        </Button>
      </div>
    );
  return empty ? <p className="text-muted-foreground">{empty}</p> : null;
}

/** A field a new definition takes beside its name and slug, at `path` in the create's input. */
export interface ExtraField {
  path: string;
  /** Beside the name, after the slug, or with the slug under More (authoring A9). */
  at: "beside" | "after" | "more";
  initial?: string;
  /** What it is while left empty, from the name as typed, as the slug follows it (authoring A37). */
  follows?: (name: string) => string;
  field: (props: {
    id: string;
    value: string;
    onChange: (value: string) => void;
    problem: string | undefined;
  }) => ReactNode;
}

/** The extra fields' values, each left empty taking what it follows from the name. */
const followed = (extra: ExtraField[], values: Record<string, string>, name: string) =>
  Object.fromEntries(
    extra.map((e) => [e.path, values[e.path] || (e.follows?.(name.trim()) ?? "")]),
  );

/** What a new definition's form sends: the name, the slug as typed or taken from the name, and each extra field. */
export type NewDefinitionValues = { name: string; slug: string; extra: Record<string, string> };

/**
 * A new definition's form in its `FormDialog` (SET-X5: on TanStack Form, as every settings form
 * with more than one field is; review S8: the shared `DialogForm`): its name, a slug that follows
 * the name until typed in, the `extra` fields, then Cancel and its act. The server alone checks
 * what was sent, each problem at its field.
 */
export function NewDefinition({
  id: given,
  label,
  act,
  write,
  prefix,
  extra = [],
  onSubmit,
}: {
  id?: string;
  label: string;
  act: string;
  write: { error: Error | null; isPending: boolean };
  /** The slug a name with no letters takes, numbered. */
  prefix: string;
  extra?: ExtraField[];
  onSubmit: (values: NewDefinitionValues) => void;
}) {
  const own = useId();
  const id = given ?? own;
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
      onSubmit({
        name: value.name,
        slug: value.slug ?? slugFrom(value.name),
        extra: followed(extra, value.extra, value.name),
      }),
  });
  const name = useStore(form.store, (state) => state.values.name);
  const [more, setMore] = useState(false);
  const moreFields = extra.filter((e) => e.at === "more");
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
              value: field.state.value[e.path] || (e.follows?.(name) ?? ""),
              onChange: (value) => field.handleChange({ ...field.state.value, [e.path]: value }),
              problem: problems[e.path],
            })
          }
        </form.Field>
      ));
  return (
    <DialogForm form={form} label={label} act={act} pending={write.isPending} error={unshown}>
      <form.Field name="name">
        {(field) => (
          <TextField
            id={`${id}-name`}
            label="Name"
            value={field.state.value}
            onChange={(event) => field.handleChange(event.target.value)}
            problem={problems.name}
            aria-required
          />
        )}
      </form.Field>
      {extraFields("beside")}
      {/* The address is filled in from the name, so it waits under More (authoring A9); a problem with it, or with a field there, opens it. */}
      <Collapsible
        open={more || !!problems.slug || moreFields.some((e) => problems[e.path])}
        onOpenChange={setMore}
        className="flex flex-col gap-4"
      >
        <DisclosureTrigger>More</DisclosureTrigger>
        <CollapsibleContent keepMounted className="flex flex-col gap-4">
          {extraFields("more")}
          <form.Field name="slug">
            {(field) => (
              <TextField
                id={`${id}-slug`}
                label="Address"
                description="The last part of its address, filled in from the name."
                value={field.state.value ?? slugFrom(name)}
                onChange={(event) => field.handleChange(event.target.value || null)}
                problem={problems.slug}
                spellCheck={false}
              />
            )}
          </form.Field>
        </CollapsibleContent>
      </Collapsible>
      {extraFields("after")}
    </DialogForm>
  );
}
