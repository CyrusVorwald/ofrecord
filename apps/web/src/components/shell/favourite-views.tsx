import {
  Collapsible,
  CollapsibleContent,
  CollapsibleTrigger,
} from "@ofrecord/ui/components/collapsible";
import {
  SidebarGroup,
  SidebarGroupLabel,
  SidebarMenu,
  SidebarMenuButton,
  SidebarMenuItem,
  SidebarMenuSub,
  SidebarMenuSubItem,
  useSidebar,
} from "@ofrecord/ui/components/sidebar";
import { useForm } from "@tanstack/react-form";
import { useQuery } from "@tanstack/react-query";
import { Link, useMatchRoute, useSearch } from "@tanstack/react-router";
import { ChevronRightIcon, FolderIcon, LayersIcon } from "lucide-react";
import { useId, useState } from "react";
import { TextField } from "@/components/fields";
import { DialogForm, FormDialog } from "@/components/form-dialog";
import { RowMenu } from "@/components/row-menu";
import type { Action } from "@/lib/actions";
import type { Output } from "@/lib/api";
import { favouriteViews, filedFavourites, useFavouriteFiling } from "@/lib/follows";

type Favourite = Output<"list-favourite-views">["items"][number];

/** What the folder dialog asks for: a new folder for one favourite, or a folder's new name. */
type Naming = { kind: "new"; favourite: Favourite } | { kind: "rename"; folder: string };

/** A favourite's and a folder's control in the sidebar, where focus returns from its menu's dialog. */
const favouriteId = (viewId: string) => `favourite-${viewId}`;
const folderId = (name: string) => `favourite-folder-${encodeURIComponent(name)}`;

/**
 * The reader's favourite Views in the sidebar (docs/client-architecture.md, Favorites and
 * subscriptions), as Linear's Favorites section: each by name, with its Project's where the reader
 * has several, opening its list; those filed in a folder under it, which folds, as Linear's
 * favorite folders. A favourite's menu (a right press) files it in a folder or out of one; a
 * folder's renames it. Nothing while there are none.
 */
export function FavouriteViews({ projectCount }: { projectCount: number }) {
  const items = useQuery(favouriteViews).data?.items ?? [];
  const filing = useFavouriteFiling();
  const [naming, setNaming] = useState<Naming | null>(null);
  if (items.length === 0) return null;
  const { top, folders } = filedFavourites(items);
  const names = folders.map((f) => f.name);
  const item = (f: Favourite) => (
    <FavouriteItem
      key={f.view_id}
      favourite={f}
      projectCount={projectCount}
      actions={fileActions(f, names, filing.file, () => setNaming({ kind: "new", favourite: f }))}
    />
  );
  return (
    <SidebarGroup>
      <SidebarGroupLabel>Favorites</SidebarGroupLabel>
      <SidebarMenu aria-label="Favorites">
        {top.map(item)}
        {folders.map((folder) => (
          <FavouriteFolder
            key={folder.name}
            name={folder.name}
            onRename={() => setNaming({ kind: "rename", folder: folder.name })}
          >
            {folder.items.map(item)}
          </FavouriteFolder>
        ))}
      </SidebarMenu>
      <FolderDialog
        naming={naming}
        onClose={() => setNaming(null)}
        onName={(name) => {
          if (naming?.kind === "new") filing.file(naming.favourite, name);
          if (naming?.kind === "rename") filing.rename(naming.folder, name);
          setNaming(null);
        }}
      />
    </SidebarGroup>
  );
}

/** A favourite's menu: into each folder it is not in, a new one, or out of its own. */
function fileActions(
  f: Favourite,
  folders: string[],
  file: (f: Favourite, folder: string | null) => void,
  newFolder: () => void,
): Action[] {
  return [
    ...folders
      .filter((name) => name !== f.folder)
      .map(
        (name): Action => ({
          id: `file:${name}`,
          label: `Move to ${name}`,
          scope: "row",
          kind: "soft",
          run: () => file(f, name),
        }),
      ),
    { id: "file:new", label: "Move to a new folder", scope: "row", kind: "focus", run: newFolder },
    ...(f.folder === null
      ? []
      : [
          {
            id: "file:out",
            label: "Remove from folder",
            scope: "row",
            kind: "soft",
            run: () => file(f, null),
          } satisfies Action,
        ]),
  ];
}

/** A folder: its name, folding its favourites under it, and a menu to rename it. */
function FavouriteFolder({
  name,
  onRename,
  children,
}: {
  name: string;
  onRename: () => void;
  children: React.ReactNode;
}) {
  return (
    <Collapsible defaultOpen render={<SidebarMenuItem />}>
      <RowMenu
        label={name}
        actions={[
          {
            id: "folder:rename",
            label: "Rename folder",
            scope: "row",
            kind: "focus",
            run: onRename,
          },
        ]}
        render={<div />}
      >
        <CollapsibleTrigger
          id={folderId(name)}
          render={<SidebarMenuButton className="group/folder max-md:h-11" />}
        >
          <FolderIcon aria-hidden />
          <span className="truncate">{name}</span>
          <ChevronRightIcon
            aria-hidden
            className="ml-auto transition-transform group-data-[panel-open]/folder:rotate-90"
          />
        </CollapsibleTrigger>
      </RowMenu>
      <CollapsibleContent>
        <SidebarMenuSub>{children}</SidebarMenuSub>
      </CollapsibleContent>
    </Collapsible>
  );
}

/** One favourite: its name, its Project's where there are several, opening its list. */
function FavouriteItem({
  favourite: f,
  projectCount,
  actions,
}: {
  favourite: Favourite;
  projectCount: number;
  actions: Action[];
}) {
  const { setOpenMobile } = useSidebar();
  const matchRoute = useMatchRoute();
  const view = useSearch({ strict: false, select: (s: { view?: unknown }) => s.view });
  const params = { projectSlug: f.project_slug };
  const cases = f.target === "cases" || !f.object_slug;
  const shown =
    view === f.view_id &&
    !!matchRoute({
      to: cases ? "/projects/$projectSlug/cases" : "/projects/$projectSlug/objects/$objectSlug",
      params: cases ? params : { ...params, objectSlug: f.object_slug ?? "" },
      fuzzy: true,
    });
  const Item = f.folder === null ? SidebarMenuItem : SidebarMenuSubItem;
  return (
    <RowMenu label={f.name} actions={actions} render={<Item />}>
      <SidebarMenuButton
        render={
          cases ? (
            <Link to="/projects/$projectSlug/cases" params={params} search={{ view: f.view_id }} />
          ) : (
            <Link
              to="/projects/$projectSlug/objects/$objectSlug"
              params={{ ...params, objectSlug: f.object_slug ?? "" }}
              search={{ view: f.view_id }}
            />
          )
        }
        id={favouriteId(f.view_id)}
        isActive={shown}
        onClick={() => setOpenMobile(false)}
        className="max-md:h-11"
      >
        <LayersIcon aria-hidden />
        <span className="truncate">{f.name}</span>
        {projectCount > 1 && (
          <span className="ml-auto truncate text-xs text-muted-foreground">{f.project_name}</span>
        )}
      </SidebarMenuButton>
    </RowMenu>
  );
}

/**
 * The folder's name, for a new folder or a rename, in a small `FormDialog`; a folder is the name its
 * favourites share. Opened from a row's menu, focus goes back to that row (the folder by its new
 * name, once it is shown). Escape keeps the name typed for the same row; Cancel discards it.
 */
function FolderDialog({
  naming,
  onClose,
  onName,
}: {
  naming: Naming | null;
  onClose: () => void;
  onName: (name: string) => void;
}) {
  // The last asked stays shown while it closes.
  const [shown, setShown] = useState(naming);
  if (naming !== null && naming !== shown) setShown(naming);
  const [named, setNamed] = useState<string | null>(null);
  const row =
    shown?.kind === "new" ? favouriteId(shown.favourite.view_id) : folderId(shown?.folder ?? "");
  return (
    <FormDialog
      open={naming !== null}
      onOpenChange={(open) => !open && onClose()}
      size="sm"
      title={shown?.kind === "rename" ? "Rename folder" : "New folder"}
      finalFocus={() =>
        (named !== null && shown?.kind === "rename"
          ? document.getElementById(folderId(named))
          : null) ?? document.getElementById(row)
      }
    >
      <FolderForm
        key={row}
        naming={shown}
        onName={(name) => {
          setNamed(name);
          onName(name);
        }}
      />
    </FormDialog>
  );
}

function FolderForm({ naming, onName }: { naming: Naming | null; onName: (name: string) => void }) {
  const id = useId();
  const [problem, setProblem] = useState<string | undefined>();
  const form = useForm({
    defaultValues: { name: "" },
    onSubmit: ({ value }) => {
      const named = value.name.trim();
      if (!named) return setProblem("Name the folder.");
      if (named.length > 60) return setProblem("Use 60 characters or fewer.");
      discard();
      onName(named);
    },
  });
  const discard = () => {
    form.reset();
    setProblem(undefined);
  };
  return (
    <DialogForm
      form={{ handleSubmit: form.handleSubmit, reset: discard }}
      label={naming?.kind === "rename" ? "Rename folder" : "New folder"}
      act={naming?.kind === "rename" ? "Rename" : "Move"}
      pending={false}
    >
      <form.Field name="name">
        {(field) => (
          <TextField
            id={`${id}-name`}
            label="Name"
            value={field.state.value}
            placeholder={naming?.kind === "rename" ? naming.folder : undefined}
            onChange={(e) => field.handleChange(e.target.value)}
            problem={problem}
          />
        )}
      </form.Field>
    </DialogForm>
  );
}
