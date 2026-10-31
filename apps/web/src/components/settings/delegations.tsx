import { Button } from "@ofrecord/ui/components/button";
import { useSuspenseQuery } from "@tanstack/react-query";
import { useRef } from "react";
import { ActionsMenu } from "@/components/actions-menu";
import { OFFLINE_REASON } from "@/components/command-button";
import { ErrorMessage } from "@/components/error-message";
import { FormDialog } from "@/components/form-dialog";
import { ListGroup, ListRow, rowStandard } from "@/components/list-rows";
import { openMenu, RowMenu } from "@/components/row-menu";
import { useListNavigation } from "@/hooks/use-list-navigation";
import {
  delegationGroups,
  delegationReads,
  type ShownDelegation,
  undoDelegation,
} from "@/lib/delegations";
import { useFocusOn } from "@/lib/focus";
import { mayRun, useSession } from "@/lib/session";
import { delegationList, projectList, useActorNames } from "@/lib/tables";
import { useUndoableWrite } from "@/lib/writes";
import { DelegateForm } from "./delegate-form";
import {
  SECTION_ACTION_KEY,
  SettingsLayout,
  useAskedToOpen,
  useOfflineReason,
  useSectionAction,
} from "./settings-layout";

const rowId = (id: string) => `delegation-${id}`;
const invalidates = delegationReads;

/**
 * Delegations (docs/client-architecture.md, Settings): the reader's own, made or held, and every
 * one of a project where they manage assignments, each in the server's sentence, those made
 * together across projects as one row (wave 7, SA-6); Delegate in the header opens the form in a
 * dialog over the list, which
 * plans one ahead and covers all the reader's projects; Revoke, in a row's menu, ends one, said in
 * a toast with Undo, which delegates the rest of its time again.
 */
export function DelegationsPage() {
  const session = useSession();
  const delegations = useSuspenseQuery(delegationList).data.items;
  const projects = useSuspenseQuery(projectList).data.items;
  const open = projects.filter((p) => !p.archived_at && mayRun(session, "delegate", p.id));
  const rows = delegationGroups(delegations, projects);
  const [delegating, setDelegating] = useAskedToOpen(open.length > 0);
  // Set yourself away opens the form on All my projects, every kind ticked.
  const [, , away] = useAskedToOpen(open.length > 0, "away");
  useSectionAction("Delegations", open.length > 0, () => setDelegating(true));
  const made = useRef<string | null>(null);
  const focusOn = useFocusOn();
  const { itemProps } = useListNavigation(
    rows.map((d) => d.id),
    // Enter opens the row's menu, never its first control (wave 7, SA-1).
    (id) => openMenu(document.getElementById(rowId(id))),
    false,
    { primary: true },
  );
  return (
    <SettingsLayout
      section="Delegations"
      actions={
        open.length > 0 && (
          <FormDialog
            open={delegating}
            onOpenChange={(opening) => {
              if (opening) made.current = null;
              setDelegating(opening);
            }}
            title="Delegate decisions"
            description="While it is in force, your delegate may decide for you. You can still decide yourself."
            size="lg"
            // Once made, focus goes to its row as it shows (`focusOn`), else back to Delegate.
            finalFocus={() => !made.current}
            trigger={
              <Button variant="outline" touch aria-keyshortcuts={SECTION_ACTION_KEY.aria}>
                Delegate
              </Button>
            }
          >
            <DelegateForm
              projects={open}
              everywhere={away}
              onDone={(id) => {
                made.current = `${rowId(id)}-row`;
                setDelegating(false);
                focusOn(made.current);
              }}
            />
          </FormDialog>
        )
      }
    >
      {rows.length === 0 ? (
        <p className="text-sm text-muted-foreground">
          No delegations. Delegate your decisions while you are away.
        </p>
      ) : (
        <ListGroup name="Delegations" layout="plain">
          {rows.map((d) => (
            <DelegationItem key={d.id} shown={d} item={itemProps(d.id)} />
          ))}
        </ListGroup>
      )}
    </SettingsLayout>
  );
}

/**
 * One delegation, or several made together, in the server's sentence, then its projects when the
 * reader sees several, muted once it no longer holds or waits to; Revoke in its menu.
 */
function DelegationItem({
  shown,
  item,
}: {
  shown: ShownDelegation;
  item: ReturnType<ReturnType<typeof useListNavigation>["itemProps"]>;
}) {
  const { delegation, projectNames } = shown;
  const nameOf = useActorNames();
  const offline = useOfflineReason();
  const from = delegation.from_actor_id;
  const whose = from === useSession().actor.id ? "your" : `${nameOf(from) ?? "Unknown"}'s`;
  const past = delegation.standing === "ended" || delegation.standing === "revoked";
  const object = `${whose} delegation to ${nameOf(delegation.to_actor_id) ?? "Unknown"}`;
  const label = `End ${object}`;
  const revoke = useUndoableWrite("revoke-delegation", {
    invalidates,
    undo: () => undoDelegation(shown, `Ended ${object}`),
  });
  const actions = delegation.may_revoke
    ? [
        {
          id: "revoke-delegation",
          label,
          scope: "row" as const,
          kind: "soft" as const,
          enabled: !offline && !revoke.isPending,
          disabledReason: OFFLINE_REASON,
          run: () =>
            revoke
              .mutateAsync({ project_id: delegation.project_id, delegation_id: delegation.id })
              .catch(() => {}),
        },
      ]
    : [];
  return (
    <RowMenu
      label={delegation.text}
      actions={actions}
      render={<li id={rowId(shown.id)} className="group/row flex flex-col" />}
    >
      <ListRow
        layout="plain"
        id={`${rowId(shown.id)}-row`}
        {...item}
        className={`items-start gap-x-2 ${rowStandard.one}`}
      >
        <span
          data-row-title
          className={`min-w-0 flex-1 text-pretty text-base md:text-row md:leading-4 ${past ? "text-muted-foreground" : ""}`}
        >
          {delegation.text}
          {projectNames.length > 0 && (
            <span className="text-muted-foreground"> · {projectNames.join(", ")}</span>
          )}
        </span>
        {actions.length > 0 && (
          <ActionsMenu
            label={`Actions for ${whose} delegation`}
            onRow
            // Within the row's one 16 px line, so the menu never makes it taller (VS-1).
            className="-my-1.5"
            actions={[
              {
                label: "End",
                run: () => void actions[0]?.run(),
                disabledReason: offline ? OFFLINE_REASON : undefined,
              },
            ]}
          />
        )}
      </ListRow>
      {revoke.error && (
        <div className="px-3 pb-2">
          <ErrorMessage error={revoke.error} />
        </div>
      )}
    </RowMenu>
  );
}
