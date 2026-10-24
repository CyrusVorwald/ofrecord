import { operations } from "@ofrecord/schemas/operations";
import { Button, buttonVariants } from "@ofrecord/ui/components/button";
import { useQuery } from "@tanstack/react-query";
import { useState } from "react";
import { ConfirmDialog } from "@/components/confirm-dialog";
import { Section } from "@/components/section";
import { textLink } from "@/components/tab-link";
import type { Output } from "@/lib/api";
import { formatDate } from "@/lib/format";
import { keys } from "@/lib/keys";
import { chatWorkspacesOptions } from "@/lib/notifications";
import { mayRun, useSession } from "@/lib/session";
import { useWrite } from "@/lib/writes";
import { useOfflineReason } from "./settings-layout";

type Workspace = Output<"list-chat-workspaces">["items"][number];

/** Where Add to Slack starts, on the API process; Slack's return comes back to this page. */
const ADD_TO_SLACK = "/chat/slack/install";

/**
 * Slack in the organization's settings (docs/client-architecture.md, Settings; ADR 0014): Add to
 * Slack, as Ramp and Brex add theirs, then the workspace by the name Slack gave it, with Remove,
 * asked first in a `ConfirmDialog` by the operation's own sentence. Only to a reader who may add one, and only
 * where the deployment draws cards in Slack. A removal shows once the server answers.
 */
/** What Add to Slack's return said, by the address it came back to (SA-12). */
const returnWords: Record<string, string> = {
  added:
    "OfRecord is in your Slack workspace. Members connect their own accounts in Notifications.",
  cancelled: "Adding to Slack was cancelled. Nothing changed.",
};

export function SlackWorkspacesSection({ returned }: { returned?: string | undefined } = {}) {
  const permitted = mayRun(useSession(), "add-chat-workspace");
  const listed = useQuery({ ...chatWorkspacesOptions, enabled: permitted });
  if (!(permitted && listed.data?.slack)) return null;
  const { items } = listed.data;
  return (
    <Section id="slack" title="Slack">
      {returned && returnWords[returned] && (
        <p role="status" className="text-sm">
          {returnWords[returned]}
        </p>
      )}
      <p className="text-muted-foreground">
        Members approve from Slack once OfRecord is in your workspace and each connects their own
        account in their notification settings. Return, reject, and anything that needs a reason
        open in OfRecord.
      </p>
      {items.length ? (
        <ul aria-label="Slack workspaces" className="flex flex-col divide-y rounded-lg border">
          {items.map((workspace) => (
            <WorkspaceRow key={workspace.id} workspace={workspace} />
          ))}
        </ul>
      ) : (
        <div className="flex flex-col gap-2 md:flex-row md:items-center md:justify-between">
          <p>OfRecord is not in a Slack workspace yet.</p>
          {/* A full page to Slack and back, never a fetch: Slack's own page asks to allow it. */}
          <a href={ADD_TO_SLACK} className={buttonVariants({ touch: true })}>
            Add to Slack
          </a>
        </div>
      )}
    </Section>
  );
}

function WorkspaceRow({ workspace }: { workspace: Workspace }) {
  const [removing, setRemoving] = useState(false);
  const remove = useWrite("remove-chat-workspace", {
    invalidates: [keys.chatWorkspaces(), keys.chatIdentities()],
  });
  const offline = useOfflineReason();
  return (
    <li className="flex flex-col gap-2 p-3">
      <div className="flex flex-col gap-2 md:flex-row md:items-center md:justify-between">
        <div className="flex min-w-0 flex-col">
          <span className="font-medium">{workspace.name}</span>
          <span className="text-muted-foreground">
            Added {workspace.added_by ? `by ${workspace.added_by} ` : ""}on{" "}
            {formatDate(workspace.created_at)}.
          </span>
          {workspace.needs_update && (
            <span>
              Update permissions to preview case links in Slack.{" "}
              {/* The same full-page trip as Add: the workspace is updated, its members stay connected. */}
              <a href={ADD_TO_SLACK} className={textLink}>
                Update permissions
              </a>
            </span>
          )}
        </div>
        <ConfirmDialog
          open={removing}
          trigger={
            <Button variant="outline" touch>
              Remove
            </Button>
          }
          onOpen={() => setRemoving(true)}
          title={`Remove ${workspace.name}?`}
          text={operations["remove-chat-workspace"].confirmation ?? ""}
          action="Remove from Slack"
          pending={remove.isPending}
          error={remove.error}
          describedBy={offline}
          onConfirm={() => {
            if (offline === undefined)
              remove.mutate(
                { chat_workspace_id: workspace.id },
                { onSuccess: () => setRemoving(false) },
              );
          }}
          onCancel={() => {
            remove.reset();
            setRemoving(false);
          }}
        />
      </div>
    </li>
  );
}
