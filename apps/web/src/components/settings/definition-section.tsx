import { slugOf } from "@ofrecord/schemas/slug";
import { Button } from "@ofrecord/ui/components/button";
import { Collapsible, CollapsibleContent } from "@ofrecord/ui/components/collapsible";
import { Link, type LinkOptions, useNavigate } from "@tanstack/react-router";
import { PlusIcon } from "lucide-react";
import { type ReactNode, useId, useRef, useState } from "react";
import { CommandButton } from "@/components/command-button";
import { DisclosureTrigger } from "@/components/disclosure-trigger";
import { ErrorMessage } from "@/components/error-message";
import { TextField, useProblems } from "@/components/fields";
import { ListGroup, ListRow } from "@/components/list-rows";
import { Section } from "@/components/section";
import { useListNavigation } from "@/hooks/use-list-navigation";
import { focusShown } from "@/lib/focus";
import { useOfflineReason } from "./settings-layout";

/** A row of a definitions section, by the key its page is found by. */
export interface DefinitionRow {
  key: string;
  children: ReactNode;
}

export function DefinitionSection({
  title,
  create,
  empty,
  rows,
  archived = [],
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
  page?: { link: (key: string) => LinkOptions; heading: string };
}) {
  const navigate = useNavigate();
  const [creating, setCreating] = useState(false);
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
  const { itemProps } = useListNavigation(page ? rows.map((r) => r.key) : [], (key) => {
    void open(key);
  });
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
      {create && creating && create.form(close, (key) => void open(key))}
      {!rows.length && <p className="text-muted-foreground">{empty}</p>}
      <ListGroup name={title} layout="plain">
        {rows.map((r) => (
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

/** Each of `paths` is shown by the control whose id is `id` and the path joined by a dash. */
export function NewDefinition({
  id: given,
  label,
  act,
  write,
  prefix,
  beside,
  after,
  paths = [],
  onSubmit,
  onClose,
}: {
  id?: string;
  label: string;
  act: string;
  write: { error: Error | null; isPending: boolean };
  /** The slug a name with no letters takes, numbered. */
  prefix: string;
  beside?: ReactNode;
  after?: ReactNode;
  paths?: string[];
  onSubmit: (data: FormData) => void;
  onClose: () => void;
}) {
  const own = useId();
  const id = given ?? own;
  const offline = useOfflineReason();
  const [name, setName] = useState("");
  // Null while the slug follows the name.
  const [slug, setSlug] = useState<string | null>(null);
  const { problems, unshown } = useProblems(
    write.error,
    ["name", "slug", ...paths].map((path) => [path, `${id}-${path}`]),
  );
  return (
    <form
      noValidate
      onSubmit={(event) => {
        event.preventDefault();
        onSubmit(new FormData(event.currentTarget));
      }}
      onKeyDown={(event) => event.key === "Escape" && onClose()}
      aria-label={label}
      className="flex flex-col gap-3"
    >
      <div className="flex flex-col gap-3 md:flex-row md:flex-wrap md:items-start">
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
        {beside}
        <TextField
          id={`${id}-slug`}
          name="slug"
          label="Slug"
          value={slug ?? (name.trim() ? slugOf(name, prefix) : "")}
          onChange={(event) => setSlug(event.target.value || null)}
          problem={problems.slug}
          spellCheck={false}
        />
        {after}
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
