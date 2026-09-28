import type { ViewRow } from "@ofrecord/schemas";
import { Button } from "@ofrecord/ui/components/button";
import {
  DropdownMenu,
  DropdownMenuCheckboxItem,
  DropdownMenuContent,
  DropdownMenuGroup,
  DropdownMenuItem,
  DropdownMenuLabel,
  DropdownMenuTrigger,
} from "@ofrecord/ui/components/dropdown-menu";
import { Input } from "@ofrecord/ui/components/input";
import { NativeSelect, NativeSelectOption } from "@ofrecord/ui/components/native-select";
import { useQueryClient, useSuspenseQuery } from "@tanstack/react-query";
import { Link } from "@tanstack/react-router";
import { ChevronDownIcon, EllipsisIcon, UsersIcon } from "lucide-react";
import { type FormEvent, useEffect, useRef, useState } from "react";
import { ErrorMessage } from "@/components/error-message";
import { usePaletteGroups } from "@/components/shell/command-palette";
import { ApiError } from "@/lib/api";
import {
  builtInViews,
  type CasesSearch,
  openView,
  sameList,
  searchOf,
  viewFrom,
  viewOf,
} from "@/lib/case-list";
import { uuidv7 } from "@/lib/ids";
import { useOnline } from "@/lib/online";
import { useSession } from "@/lib/session";
import { useViewWrites, viewList } from "@/lib/views";

/** How many saved Views show as tabs; the rest, and the current one's neighbours, are under More views. */
const SAVED_TABS = 3;

type View = { id: string; name: string; search: CasesSearch; row?: ViewRow };

/**
 * The Views of the list: the built-in ones, then those saved in the Project, as tabs on a wide
 * screen (the saved ones past the first few under More views) and a select on a phone. A list
 * changed from its View says so and offers to reset it, save it to the View when the server says
 * the reader may, or save it as a new View. Saving asks the server to refuse a View that changed
 * since it was read, and a refusal offers to read it again.
 */
export function ViewsBar({
  projectId,
  search,
  go,
}: {
  projectId: string;
  search: CasesSearch;
  go: (next: CasesSearch, options?: { replace?: boolean }) => void;
}) {
  const session = useSession();
  const online = useOnline();
  const queryClient = useQueryClient();
  const saved = useSuspenseQuery(viewList(projectId)).data.items;
  const writes = useViewWrites(projectId, session);
  const [mode, setMode] = useState<"idle" | "naming" | "deleting">("idle");
  const tabs = useRef(new Map<string, HTMLElement>());
  const focusTab = useRef<string | null>(null);
  useEffect(() => {
    const id = focusTab.current;
    if (id === null) return;
    const tab = [tabs.current.get(id), tabs.current.get("select")].find((element) =>
      element?.checkVisibility(),
    );
    if (!tab) return;
    focusTab.current = null;
    tab.focus();
  });

  const views: View[] = [
    ...builtInViews,
    ...saved.map((row) => ({ id: row.id, name: row.name, search: searchOf(row), row })),
  ];
  const current = views.find((v) => v.id === viewFrom(search, saved).id) as View;
  const { row } = current;
  const changed = !sameList(search, current.search);
  const failed = writes.create.error ?? writes.update.error ?? writes.remove.error;
  const inline: View[] = [
    ...builtInViews,
    ...saved
      .slice(0, SAVED_TABS)
      .concat(saved.slice(SAVED_TABS).filter((v) => v.id === current.id))
      .map((r) => views.find((v) => v.id === r.id) as View),
  ];
  const overflow = saved.slice(SAVED_TABS).filter((v) => v.id !== current.id);
  const open = (view: View, options?: { replace?: boolean }) =>
    go(openView(view.id, view.search), options);
  const settle = (id: string) => {
    focusTab.current = id;
    setMode("idle");
  };

  const saveAsNew = (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    const name = String(new FormData(event.currentTarget).get("name") ?? "").trim();
    if (!name) return;
    const id = uuidv7();
    const before = search;
    const { process_id, definition } = viewOf(search);
    writes.create.mutate(
      {
        input: {
          project_id: projectId,
          id,
          name,
          definition,
          ...(process_id ? { process_id } : {}),
        },
        key: uuidv7(),
      },
      { onError: () => go(before, { replace: true }) },
    );
    const { view: _view, ...list } = search;
    go({ view: id, ...list }, { replace: true });
    settle(id);
  };
  const update = (
    view: ViewRow,
    change: { definition?: ViewRow["definition"]; process_id?: string | null; is_shared?: boolean },
  ) =>
    writes.update.mutate({
      input: {
        project_id: projectId,
        view_id: view.id,
        expected_updated_at: view.updated_at,
        ...change,
      },
      key: uuidv7(),
    });
  const remove = (view: ViewRow) => {
    const before = search;
    writes.remove.mutate(
      { input: { project_id: projectId, view_id: view.id }, key: uuidv7() },
      { onError: () => go(before, { replace: true }) },
    );
    open(views[0] as View, { replace: true });
    settle(builtInViews[0]?.id ?? "active");
  };
  // Registered again on each render, since what it runs changes with it.
  usePaletteGroups(
    changed
      ? [
          {
            value: "This view",
            items: [
              {
                value: "reset",
                label: "Reset",
                keywords: ["view", "filter"],
                run: () => {
                  open(current, { replace: true });
                  settle(current.id);
                },
              },
              ...(row?.may_change
                ? [
                    {
                      value: "save",
                      label: "Save changes",
                      keywords: ["view"],
                      run: () => {
                        update(row, viewOf(search));
                        settle(row.id);
                      },
                    },
                  ]
                : []),
              {
                value: "save-new",
                label: "Save as new view",
                run: () => setMode("naming"),
              },
            ],
          },
        ]
      : [],
  );
  const reload = async () => {
    await queryClient.invalidateQueries({ queryKey: viewList(projectId).queryKey });
    writes.update.reset();
  };

  return (
    <div className="contents md:flex md:flex-col md:border-b md:px-4">
      <div className="contents md:flex md:items-center md:gap-4">
        <nav aria-label="Views" className="flex min-w-0 items-center gap-4 max-md:hidden">
          {inline.map((view) => (
            <Link
              key={view.id}
              ref={(element) => {
                if (element) tabs.current.set(view.id, element);
                else tabs.current.delete(view.id);
              }}
              to="."
              search={() => openView(view.id, view.search)}
              // The router would mark All's tab under every View; the tab is the View the list came from.
              activeOptions={{ exact: true }}
              aria-current={view === current ? "page" : undefined}
              className="flex h-10 max-w-48 shrink-0 items-center gap-1.5 border-b-2 border-transparent text-sm font-medium text-muted-foreground outline-none hover:text-foreground focus-visible:ring-3 focus-visible:ring-ring/50 focus-visible:ring-inset aria-[current=page]:border-foreground aria-[current=page]:text-foreground"
            >
              <span className="truncate">{view.name}</span>
              {view.row?.is_shared && <SharedMark />}
              {view === current && changed && (
                <span
                  role="img"
                  aria-label="Changed"
                  className="size-1.5 shrink-0 rounded-full bg-foreground"
                />
              )}
            </Link>
          ))}
          {overflow.length > 0 && (
            <MoreViews
              views={overflow}
              reader={session.actor.id}
              open={(r) => open(views.find((v) => v.id === r.id) as View)}
            />
          )}
        </nav>
        <NativeSelect
          ref={(element: HTMLSelectElement | null) => {
            if (element) tabs.current.set("select", element);
          }}
          aria-label="View"
          size="touch"
          value={current.id}
          onChange={(event) => {
            const view = views.find((v) => v.id === event.target.value);
            if (view) open(view);
          }}
          className="flex-1 md:hidden"
        >
          {views.map((view) => (
            <NativeSelectOption key={view.id} value={view.id}>
              {view.name}
              {changed && view === current ? " (changed)" : ""}
            </NativeSelectOption>
          ))}
        </NativeSelect>
        {(changed || mode !== "idle" || row?.may_change) && (
          <div className="flex flex-wrap items-center gap-1 max-md:order-last max-md:w-full md:ml-auto">
            {!online && (changed || row?.may_change) ? (
              <p className="text-xs text-muted-foreground">
                You are offline. Saving a view needs a connection.
              </p>
            ) : mode === "naming" ? (
              <form onSubmit={saveAsNew} className="flex items-center gap-2">
                <Input
                  name="name"
                  aria-label="Name of the view"
                  placeholder="Name of the view"
                  required
                  autoFocus
                  className="h-11 w-48 md:h-7 md:w-44"
                />
                <Button type="submit" size="sm" className="max-md:h-11">
                  Save view
                </Button>
                <Button
                  variant="ghost"
                  size="sm"
                  onClick={() => setMode("idle")}
                  className="max-md:h-11"
                >
                  Cancel
                </Button>
              </form>
            ) : mode === "deleting" && row ? (
              <div className="flex flex-wrap items-center gap-2">
                <p className="text-sm">Delete {row.name}? You cannot undo this.</p>
                <Button
                  variant="destructive"
                  size="sm"
                  onClick={() => remove(row)}
                  className="max-md:h-11"
                >
                  Delete view
                </Button>
                <Button
                  variant="ghost"
                  size="sm"
                  onClick={() => setMode("idle")}
                  autoFocus
                  className="max-md:h-11"
                >
                  Keep it
                </Button>
              </div>
            ) : (
              <>
                {changed && (
                  <Button
                    variant="ghost"
                    size="sm"
                    onClick={() => {
                      open(current, { replace: true });
                      settle(current.id);
                    }}
                    className="text-muted-foreground max-md:h-11"
                  >
                    Reset
                  </Button>
                )}
                {changed && row?.may_change && (
                  <Button
                    variant="ghost"
                    size="sm"
                    onClick={() => {
                      update(row, viewOf(search));
                      settle(row.id);
                    }}
                    className="max-md:h-11"
                  >
                    Save changes
                  </Button>
                )}
                {changed && (
                  <Button
                    variant="ghost"
                    size="sm"
                    onClick={() => setMode("naming")}
                    className="max-md:h-11"
                  >
                    Save as new view
                  </Button>
                )}
                {row?.may_change && (
                  <ViewMenu
                    view={row}
                    onShare={(is_shared) => update(row, { is_shared })}
                    onDelete={() => setMode("deleting")}
                  />
                )}
              </>
            )}
          </div>
        )}
      </div>
      {failed && (
        <div className="flex flex-wrap items-center gap-2 pb-2 max-md:order-last max-md:w-full">
          {failed instanceof ApiError && failed.code === "conflict" ? (
            <>
              <p className="text-sm">{failed.message}</p>
              <Button
                variant="outline"
                size="sm"
                onClick={() => void reload()}
                className="max-md:h-11"
              >
                Reload view
              </Button>
            </>
          ) : (
            <ErrorMessage error={failed} />
          )}
        </div>
      )}
    </div>
  );
}

/** The mark a shared View carries in its tab. */
function SharedMark() {
  return <UsersIcon role="img" aria-label="Shared" className="size-3.5 shrink-0" />;
}

/** The saved Views that are not tabs: the reader's own, then those shared with the Project. */
function MoreViews({
  views,
  reader,
  open,
}: {
  views: ViewRow[];
  reader: string;
  open: (view: ViewRow) => void;
}) {
  const groups = [
    { label: "Your views", views: views.filter((v) => v.owner_actor_id === reader) },
    { label: "Shared", views: views.filter((v) => v.owner_actor_id !== reader) },
  ].filter((group) => group.views.length > 0);
  return (
    <DropdownMenu>
      <DropdownMenuTrigger
        render={<Button variant="ghost" size="sm" className="shrink-0 text-muted-foreground" />}
      >
        More views
        <ChevronDownIcon aria-hidden />
      </DropdownMenuTrigger>
      <DropdownMenuContent className="max-w-72 min-w-56">
        {groups.map((group) => (
          <DropdownMenuGroup key={group.label}>
            <DropdownMenuLabel>{group.label}</DropdownMenuLabel>
            {group.views.map((view) => (
              <DropdownMenuItem key={view.id} onClick={() => open(view)}>
                <span className="truncate">{view.name}</span>
                {view.is_shared && <SharedMark />}
              </DropdownMenuItem>
            ))}
          </DropdownMenuGroup>
        ))}
      </DropdownMenuContent>
    </DropdownMenu>
  );
}

function ViewMenu({
  view,
  onShare,
  onDelete,
}: {
  view: ViewRow;
  onShare: (shared: boolean) => void;
  onDelete: () => void;
}) {
  return (
    <DropdownMenu>
      <DropdownMenuTrigger
        render={
          <Button
            variant="ghost"
            size="icon-sm"
            aria-label={`Options for ${view.name}`}
            className="max-md:size-11"
          />
        }
      >
        <EllipsisIcon aria-hidden />
      </DropdownMenuTrigger>
      <DropdownMenuContent align="end" className="min-w-56">
        {view.may_share && (
          <DropdownMenuCheckboxItem
            checked={view.is_shared}
            onCheckedChange={(shared: boolean) => onShare(shared)}
          >
            Shared with the project
          </DropdownMenuCheckboxItem>
        )}
        <DropdownMenuItem variant="destructive" onClick={onDelete}>
          Delete view
        </DropdownMenuItem>
      </DropdownMenuContent>
    </DropdownMenu>
  );
}
