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
import { TextField, useProblems } from "@/components/fields";
import { DialogForm, FormDialog } from "@/components/form-dialog";
import { RowMenu } from "@/components/row-menu";
import type { Action } from "@/lib/actions";
import type { Output } from "@/lib/api";
import { favoriteViews, filedFavorites, useFavoriteFiling, useFolderWrites } from "@/lib/follows";

type Favorite = Output<"list-favorite-views">["items"][number];

/** What the folder dialog asks for: a new folder for one favorite, or a folder's new name. */
type Naming = { kind: "new"; favorite: Favorite } | { kind: "rename"; folder: string };

/** A favorite's and a folder's control in the sidebar, where focus returns from its menu's dialog. */
const favoriteId = (viewId: string) => `favorite-${viewId}`;
const folderId = (name: string) => `favorite-folder-${encodeURIComponent(name)}`;

/**
 * The reader's favorite Views in the sidebar (docs/client/lists.md, Favorites and
 * subscriptions), as Linear's Favorites section: each by name, with its Project's where the reader
 * has several, opening its list; those filed in a folder under it, which folds, as Linear's
 * favorite folders. A favorite's menu (a right press) files it in a folder or out of one; a
 * folder's renames it. Nothing while there are none.
 */
export function FavoriteViews({ projectCount }: { projectCount: number }) {
  const items = useQuery(favoriteViews).data?.items ?? [];
  const filing = useFavoriteFiling();
  const [naming, setNaming] = useState<Naming | null>(null);
  if (items.length === 0) return null;
  const { top, folders } = filedFavorites(items);
  const names = folders.map((f) => f.name);
  const item = (f: Favorite) => (
    <FavoriteItem
      key={f.view_id}
      favorite={f}
      projectCount={projectCount}
      actions={fileActions(f, names, filing.file, () => setNaming({ kind: "new", favorite: f }))}
    />
  );
  return (
    <SidebarGroup>
      <SidebarGroupLabel>Favorites</SidebarGroupLabel>
      <SidebarMenu aria-label="Favorites">
        {top.map(item)}
        {folders.map((folder) => (
          <FavoriteFolder
            key={folder.name}
            name={folder.name}
            onRename={() => setNaming({ kind: "rename", folder: folder.name })}
          >
            {folder.items.map(item)}
          </FavoriteFolder>
        ))}
      </SidebarMenu>
      <FolderDialog naming={naming} onClose={() => setNaming(null)} />
    </SidebarGroup>
  );
}

/** A favorite's menu: into each folder it is not in, a new one, or out of its own. */
function fileActions(
  f: Favorite,
  folders: string[],
  file: (f: Favorite, folder: string | null) => void,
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

/** A folder: its name, folding its favorites under it, and a menu to rename it. */
function FavoriteFolder({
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
          render={<SidebarMenuButton className="group/folder pointer-coarse:h-11" />}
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

/** One favorite: its name, its Project's where there are several, opening its list. */
function FavoriteItem({
  favorite: f,
  projectCount,
  actions,
}: {
  favorite: Favorite;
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
        id={favoriteId(f.view_id)}
        isActive={shown}
        onClick={() => setOpenMobile(false)}
        className="pointer-coarse:h-11"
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
 * favorites share. Opened from a row's menu, focus goes back to that row (the folder by its new
 * name, once it is shown). A rename starts from the folder's name. Escape keeps the name typed for
 * the same row; Cancel discards it.
 */
function FolderDialog({ naming, onClose }: { naming: Naming | null; onClose: () => void }) {
  // The last asked stays shown while it closes.
  const [shown, setShown] = useState(naming);
  if (naming !== null && naming !== shown) setShown(naming);
  const [named, setNamed] = useState<string | null>(null);
  const row =
    shown?.kind === "new" ? favoriteId(shown.favorite.view_id) : folderId(shown?.folder ?? "");
  const id = useId();
  // The name is said as the folder's when it is new and as the one it becomes when renamed; a
  // rename starts from the name, selected, as Save as new view's drafted name and Finder's are.
  const nameId = `${id}-name`;
  return (
    <FormDialog
      open={naming !== null}
      onOpenChange={(open) => !open && onClose()}
      size="sm"
      title={shown?.kind === "rename" ? "Rename folder" : "New folder"}
      initialFocus={nameId}
      selectsInitial
      finalFocus={() =>
        (named !== null && shown?.kind === "rename"
          ? document.getElementById(folderId(named))
          : null) ?? document.getElementById(row)
      }
    >
      <FolderForm
        key={row}
        nameId={nameId}
        naming={shown}
        onDone={(name) => {
          setNamed(name);
          onClose();
        }}
      />
    </FormDialog>
  );
}

/**
 * The folder's name, sent by its own write, which the dialog waits on: "Sending" on the act, Cancel
 * and Escape wait, and a refusal stays in the dialog, at the name where it names it
 * (docs/client-architecture.md, Layers, not reveals). The name is checked by its contract alone.
 * Its writes are its own, so a refused move from a favorite's menu never shows here.
 */
function FolderForm({
  nameId,
  naming,
  onDone,
}: {
  nameId: string;
  naming: Naming | null;
  onDone: (name: string) => void;
}) {
  const writes = useFolderWrites();
  const write = naming?.kind === "rename" ? writes.rename : writes.file;
  const { problems, unshown } = useProblems(write.error, [
    ["folder", nameId],
    ["to", nameId],
  ]);
  const form = useForm({
    defaultValues: { name: naming?.kind === "rename" ? naming.folder : "" },
    onSubmit: async ({ value }) => {
      if (naming?.kind === "new")
        await writes.file.mutateAsync({
          project_id: naming.favorite.project_id,
          view_id: naming.favorite.view_id,
          folder: value.name,
        });
      if (naming?.kind === "rename")
        await writes.rename.mutateAsync({ from: naming.folder, to: value.name });
      discard();
      onDone(value.name.trim());
    },
  });
  const discard = () => {
    form.reset();
    writes.file.reset();
    writes.rename.reset();
  };
  return (
    <DialogForm
      form={{ handleSubmit: form.handleSubmit, reset: discard }}
      label={naming?.kind === "rename" ? "Rename folder" : "New folder"}
      act={naming?.kind === "rename" ? "Rename" : "Move"}
      pending={write.isPending}
      error={unshown}
    >
      <form.Field name="name">
        {(field) => (
          <TextField
            id={nameId}
            label="Name"
            value={field.state.value}
            onChange={(e) => field.handleChange(e.target.value)}
            problem={problems.folder ?? problems.to}
          />
        )}
      </form.Field>
    </DialogForm>
  );
}
