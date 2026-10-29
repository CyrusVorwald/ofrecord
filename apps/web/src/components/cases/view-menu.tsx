import type { ViewReach, ViewRow } from "@ofrecord/schemas";
import { Button } from "@ofrecord/ui/components/button";
import {
  DropdownMenu,
  DropdownMenuCheckboxItem,
  DropdownMenuContent,
  DropdownMenuGroup,
  DropdownMenuItem,
  DropdownMenuLabel,
  DropdownMenuRadioGroup,
  DropdownMenuRadioItem,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from "@ofrecord/ui/components/dropdown-menu";
import { useForm } from "@tanstack/react-form";
import { useQuery } from "@tanstack/react-query";
import { useLocation, useRouter } from "@tanstack/react-router";
import { EllipsisIcon } from "lucide-react";
import { type ReactNode, type RefObject, useId, useRef, useState } from "react";
import { AnchoredForm } from "@/components/anchored-form";
import { ConfirmDialog } from "@/components/confirm-dialog";
import type { LeadItem } from "@/components/list-menu";
import { everyoneIn, ViewName } from "@/components/save-as-new-view";
import { inGroup, useActions } from "@/lib/actions";
import { openView, searchOf } from "@/lib/case-list";
import { copyLink } from "@/lib/copy-link";
import { useViewFollows } from "@/lib/follows";
import { viewReach } from "@/lib/views";
import type { ViewActs } from "./view-acts";

/**
 * One of a saved View's acts, drawn by the View's menu beside its tab, by the list's own "…" on a
 * phone, and listed by the palette (review S8, S9): an act, or a choice of a group ("Visible to",
 * "Tell me in Inbox when") with whether it holds.
 */
export interface ViewItem extends LeadItem {
  /** Its words in the palette, which has no menu around it. */
  palette: string;
  keywords: string[];
}

type Asking = { kind: "private" | "delete" } | null;

/**
 * The current saved View's acts, as the menu beside its tab, the phone's "…", and the palette
 * offer them, and the layers they open: Rename beside the menu, and the questions that making a
 * shared View private and deleting a shared or followed one ask first (review B1, S2).
 */
export function useViewMenu(acts: ViewActs, projectId: string, projectName: string) {
  const view = acts.current.row;
  const follows = useViewFollows(projectId, view?.id);
  const trigger = useRef<HTMLButtonElement>(null);
  // An act that opens a layer keeps focus there as the menu closes, as the list menu's As of does.
  const opening = useRef(false);
  const [renaming, setOpenRename] = useState(false);
  const [asking, setOpenAsk] = useState<Asking>(null);
  const setRenaming = (open: boolean) => {
    opening.current = open;
    setOpenRename(open);
  };
  const setAsking = (ask: Asking) => {
    opening.current = ask !== null;
    setOpenAsk(ask);
  };
  const copy = useCopyViewLink();
  const items = view
    ? viewItems(view, {
        projectName,
        sending: acts.sharing !== undefined,
        phone: acts.phone,
        follows,
        rename: () => setRenaming(true),
        copy: () => void copy(view),
        share: () => void acts.share(view, true).catch(() => {}),
        askPrivate: () => setAsking({ kind: "private" }),
        remove: () => {
          // Only a private View no one follows comes back whole by its Undo (S2).
          if (view.is_shared || follows.favourite || follows.subscribed)
            setAsking({ kind: "delete" });
          else acts.remove(view);
        },
      })
    : [];
  // Every act of the View is in the palette too (CT-8, KB-1).
  useActions(
    inGroup(
      "This view",
      items.map((item) => ({
        id: `view-${item.id}`,
        label: item.palette,
        keywords: item.keywords,
        detail: item.detail,
        kind: item.opens ? ("focus" as const) : ("soft" as const),
        opens: item.opens,
        destructive: item.destructive,
        ...(item.disabledReason ? { enabled: false, disabledReason: item.disabledReason } : {}),
        run: item.run,
      })),
    ),
  );
  const layers = view && (
    <>
      <RenameView
        key={view.id}
        view={view}
        open={renaming}
        onOpenChange={setRenaming}
        anchor={trigger}
        onRename={(name) => acts.update(view, { name })}
      />
      <AskFirst
        projectId={projectId}
        projectName={projectName}
        view={view}
        asking={asking}
        onDone={() => setAsking(null)}
        act={() =>
          asking?.kind === "private" ? acts.share(view, false) : acts.removeConfirmed(view)
        }
      />
    </>
  );
  return { view, items, layers, trigger, opening };
}

export type ViewMenuOf = ReturnType<typeof useViewMenu>;

type Follows = ReturnType<typeof useViewFollows>;

/** What a View's items do, and what they say of who sees it and who follows it. */
interface ItemActs {
  projectName: string;
  /** A Visible to is out, so neither choice may be made again until it answers. */
  sending: boolean;
  /** On a phone, whose Views are a select with no tabs. */
  phone: boolean;
  follows: Follows;
  rename: () => void;
  copy: () => void;
  share: () => void;
  askPrivate: () => void;
  remove: () => void;
}

/** A View's items in the menu's order, each only for whoever may use it. */
function viewItems(view: ViewRow, acts: ItemActs): ViewItem[] {
  const mayChange = view.may_change;
  return [
    ...(mayChange
      ? [
          {
            id: "rename",
            label: "Rename…",
            palette: "Rename view…",
            keywords: ["view", "name"],
            opens: true,
            run: acts.rename,
          },
        ]
      : []),
    {
      id: "copy-link",
      label: "Copy link",
      palette: "Copy link to view",
      keywords: ["view", "share", "url"],
      run: acts.copy,
    },
    ...(mayChange && view.may_share ? visibilityItems(view, acts) : []),
    ...followItems(view, acts.follows, acts.phone),
    ...(mayChange
      ? [
          {
            id: "delete",
            label: "Delete view",
            palette: "Delete view",
            keywords: ["view", "remove"],
            destructive: true,
            run: acts.remove,
          },
        ]
      : []),
  ];
}

/**
 * Visible to's two choices: sharing waits for the server, its choice saying "Sending" and the menu
 * kept open; making a shared View private asks first (B1).
 */
function visibilityItems(view: ViewRow, acts: ItemActs): ViewItem[] {
  const choice = (shared: boolean): ViewItem => ({
    id: shared ? "share" : "private",
    label: shared ? everyoneIn(acts.projectName) : "Only me",
    palette: shared ? `Share view with everyone in ${acts.projectName}` : "Make view private",
    keywords: ["view", "visible", "share", "private"],
    group: "Visible to",
    radio: true,
    checked: view.is_shared === shared,
    disabledReason: acts.sending ? "Sending" : undefined,
    ...(shared ? { keepsOpen: true } : { opens: view.is_shared }),
    run: () => {
      if (view.is_shared === shared) return;
      if (shared) acts.share();
      else acts.askPrivate();
    },
  });
  return [choice(false), choice(true)];
}

/** Favorite, which keeps the View as a tab and in the sidebar, and the Inbox's two subscriptions. */
function followItems(view: ViewRow, follows: Follows, phone: boolean): ViewItem[] {
  const inbox = "Tell me in Inbox when";
  return [
    {
      id: "favorite",
      label: "Favorite",
      palette: follows.favourite ? "Remove view from favorites" : "Favorite view",
      keywords: ["view", "favorite", "pin", "tab", "sidebar"],
      // A favorite is the reader's pin: always a tab here (R2-S2); a phone has no tabs.
      detail: phone ? "Kept in the sidebar." : "Kept as a tab here and in the sidebar.",
      checked: follows.favourite,
      run: follows.toggleFavourite,
    },
    ...(view.target === "cases"
      ? [
          {
            id: "subscribe",
            label: "A case newly matches",
            palette: follows.subscribed
              ? "Unsubscribe from new matches"
              : "Subscribe to new matches",
            keywords: ["view", "subscribe", "inbox", "notify"],
            group: inbox,
            checked: follows.subscribed,
            run: follows.toggleSubscription,
          },
          {
            id: "status-changes",
            label: "A matching case changes state",
            palette: follows.statusChanges
              ? "Unsubscribe from state changes"
              : "Subscribe to state changes",
            keywords: ["view", "subscribe", "inbox", "notify", "state"],
            group: inbox,
            checked: follows.statusChanges,
            run: follows.toggleStatusChanges,
          },
        ]
      : []),
  ];
}

/** Copies a saved View's link: a shared one's bare, so it opens the View as it is then (S7). */
function useCopyViewLink() {
  const router = useRouter();
  const pathname = useLocation({ select: (location) => location.pathname });
  return (view: ViewRow) => {
    // A shared View's link names it alone and opens its filter as it then is (`bareViewLink`);
    // a private View's carries its filter, which is all a colleague can see of it (RL-8c).
    const search = view.is_shared ? { view: view.id } : openView(view.id, searchOf(view));
    const { href } = router.buildLocation({ to: pathname, search });
    return copyLink(href, view.name, {
      ...(view.is_shared ? {} : { extra: "It is private, so others see only its filters." }),
    });
  };
}

/** The menu beside the current saved View's tab, its items grouped as they are listed. */
export function ViewMenu({ menu, unsent }: { menu: ViewMenuOf; unsent: object }) {
  const { view, items, trigger } = menu;
  if (!view) return null;
  return (
    <DropdownMenu
      onOpenChange={(next: boolean) => {
        if (next) menu.opening.current = false;
      }}
    >
      <DropdownMenuTrigger
        render={
          <Button
            ref={trigger}
            variant="ghost"
            size="icon-sm"
            aria-label={`Actions for ${view.name}`}
            {...unsent}
          />
        }
      >
        <EllipsisIcon aria-hidden />
      </DropdownMenuTrigger>
      <DropdownMenuContent
        align="start"
        className="min-w-64"
        // Rename and the questions open a layer of their own, which keeps focus.
        finalFocus={() => !menu.opening.current}
      >
        {sectionsOf(items).map((section, i) => (
          <MenuSection key={section.group ?? `acts-${i}`} section={section} first={i === 0} />
        ))}
      </DropdownMenuContent>
    </DropdownMenu>
  );
}

/** Items in runs: the acts alone, and each group's choices under its label. */
function sectionsOf(items: ViewItem[]) {
  const sections: { group?: string | undefined; items: ViewItem[] }[] = [];
  for (const item of items) {
    const last = sections.at(-1);
    if (last && last.group === item.group && !item.destructive && !last.items[0]?.destructive)
      last.items.push(item);
    else sections.push({ group: item.group, items: [item] });
  }
  return sections;
}

function MenuSection({
  section,
  first,
}: {
  section: ReturnType<typeof sectionsOf>[number];
  first: boolean;
}) {
  const press = (item: ViewItem) => () => item.run();
  const body = section.items.map((item) => {
    const note = item.disabledReason ?? item.detail;
    // The note describes the item, so its name stays its label.
    const words = (
      <span className="flex flex-col">
        <span>{item.label}</span>
        {note && (
          <span aria-hidden className="text-xs text-muted-foreground">
            {note}
          </span>
        )}
      </span>
    );
    if (item.radio)
      return (
        <DropdownMenuRadioItem
          key={item.id}
          aria-description={note}
          value={item.id}
          disabled={item.disabledReason !== undefined}
          // A choice that asks first closes the menu for its question; sharing keeps it open.
          closeOnClick={item.opens === true}
        >
          {words}
        </DropdownMenuRadioItem>
      );
    if (item.checked !== undefined)
      return (
        <DropdownMenuCheckboxItem
          key={item.id}
          checked={item.checked}
          onCheckedChange={press(item)}
        >
          {words}
        </DropdownMenuCheckboxItem>
      );
    return (
      <DropdownMenuItem
        key={item.id}
        aria-description={note}
        variant={item.destructive ? "destructive" : "default"}
        onClick={press(item)}
      >
        {words}
      </DropdownMenuItem>
    );
  });
  const radios = section.items.filter((i) => i.radio);
  return (
    <>
      {!first && <DropdownMenuSeparator />}
      <DropdownMenuGroup>
        {section.group && <DropdownMenuLabel>{section.group}</DropdownMenuLabel>}
        {radios.length ? (
          <DropdownMenuRadioGroup
            value={radios.find((i) => i.checked)?.id ?? ""}
            onValueChange={(id: string) => radios.find((i) => i.id === id)?.run()}
          >
            {body}
          </DropdownMenuRadioGroup>
        ) : (
          body
        )}
      </DropdownMenuGroup>
    </>
  );
}

/** Rename, beside the View's menu button: its name, changed at once with Undo (a soft write). */
function RenameView({
  view,
  open,
  onOpenChange,
  anchor,
  onRename,
}: {
  view: ViewRow;
  open: boolean;
  onOpenChange: (open: boolean) => void;
  anchor: RefObject<HTMLButtonElement | null>;
  onRename: (name: string) => void;
}) {
  const id = useId();
  const [unnamed, setUnnamed] = useState(false);
  const form = useForm({
    defaultValues: { name: view.name },
    onSubmit: ({ value }) => {
      const named = value.name.trim();
      if (!named) return setUnnamed(true);
      if (named !== view.name) onRename(named);
      onOpenChange(false);
    },
  });
  return (
    <AnchoredForm
      open={open}
      onOpenChange={(next) => {
        setUnnamed(false);
        onOpenChange(next);
      }}
      anchor={anchor}
      title="Rename view"
      act="Rename"
      pending={false}
      // Each opening starts from the View's name as it is now, never an earlier draft (S1).
      form={{ handleSubmit: form.handleSubmit, reset: () => form.reset({ name: view.name }) }}
      initialFocus={() => {
        // Opened from the menu, so its name is set here, as each opening starts.
        form.reset({ name: view.name });
        return document.getElementById(id);
      }}
    >
      <form.Field name="name">
        {(field) => (
          <ViewName
            id={id}
            value={field.state.value}
            unnamed={unnamed}
            onChange={(name) => {
              setUnnamed(false);
              field.handleChange(name);
            }}
          />
        )}
      </form.Field>
    </AnchoredForm>
  );
}

/** What a View's going takes from others, in words: "2 people lose their favorite or subscription." */
function reachWords(reach: ViewReach | undefined): string {
  if (!reach) return "Checking who follows it…";
  const people =
    reach.people > 0
      ? `${reach.people} ${reach.people === 1 ? "person loses their" : "people lose their"} favorite or subscription.`
      : "No one else follows it.";
  const pages =
    reach.pages > 0
      ? ` It leaves the ${reach.pages === 1 ? "page" : `${reach.pages} pages`} it is pinned on.`
      : "";
  return `${people}${pages}`;
}

/**
 * The question asked before a View's going reaches others (FB-4; review B1, S2): its
 * consequence, who loses it and how many people's favorites, subscriptions and pins go, Cancel
 * focused, and no Undo after, since nothing brings those back.
 */
function AskFirst({
  projectId,
  projectName,
  view,
  asking,
  onDone,
  act,
}: {
  projectId: string;
  projectName: string;
  view: ViewRow;
  asking: Asking;
  onDone: () => void;
  act: () => Promise<unknown>;
}) {
  const [pending, setPending] = useState(false);
  const [error, setError] = useState<Error | null>(null);
  // Who else has it is asked only of a View others can have, afresh each time the question opens;
  // until the count is in, the act waits, so the question never states an old one (R2-S1).
  const counted = useQuery({
    ...viewReach(projectId, view.id),
    enabled: asking !== null && view.is_shared,
  });
  const reach = counted.isFetching ? undefined : counted.data;
  const checking = view.is_shared && reach === undefined;
  const others = view.is_shared ? ` ${reachWords(reach)}` : "";
  const text: ReactNode =
    asking?.kind === "private"
      ? `Everyone else in ${projectName} loses it from their views.${others}`
      : view.is_shared
        ? `Everyone in ${projectName} loses it.${others}`
        : "Your favorite and subscription to it go with it, and cannot be brought back.";
  return (
    <ConfirmDialog
      open={asking !== null}
      title={asking?.kind === "private" ? `Make ${view.name} private?` : `Delete ${view.name}?`}
      text={text}
      action={asking?.kind === "private" ? "Make private" : "Delete view"}
      pending={pending}
      disabled={checking}
      error={error}
      onCancel={() => {
        setError(null);
        onDone();
      }}
      onConfirm={() => {
        setPending(true);
        setError(null);
        act().then(
          () => {
            setPending(false);
            onDone();
          },
          (refused: unknown) => {
            setPending(false);
            setError(refused instanceof Error ? refused : new Error("It could not be done."));
          },
        );
      }}
    />
  );
}
