import { Button } from "@ofrecord/ui/components/button";
import { useForm } from "@tanstack/react-form";
import { useSuspenseQuery } from "@tanstack/react-query";
import { PlusIcon } from "lucide-react";
import { useId, useState } from "react";
import { ActionsMenu } from "@/components/actions-menu";
import { ConfirmDialog } from "@/components/confirm-dialog";
import { Select, selectOptions, TextField, useProblems } from "@/components/fields";
import { DialogForm, FormDialog } from "@/components/form-dialog";
import { ListGroup, ListRow } from "@/components/list-rows";
import { Section } from "@/components/section";
import type { Output } from "@/lib/api";
import { useFocusOn } from "@/lib/focus";
import { formatDate } from "@/lib/format";
import { keys } from "@/lib/keys";
import { nextRow } from "@/lib/next-row";
import { clientKindWords, personKinds } from "@/lib/permissions";
import { administersOrganization, useSession } from "@/lib/session";
import { connectionList, oauthClientList, permissionRules } from "@/lib/settings";
import { useRoundKey, useWrite } from "@/lib/writes";
import { ChosenMode } from "./permissions";
import { SETTINGS_HEADING, SettingsLayout, useOfflineReason } from "./settings-layout";

type Connection = Output<"list-connections">["items"][number];
type AllowedClient = Output<"list-oauth-clients">["items"][number];

/** A row's id, by its client's, which its menu's control and its dialogs return focus by. */
const rowOf = (id: string) => `client-${id}`;
/** Allow a client's button, which a revoke of the last live client hands focus to. */
const ALLOW_CLIENT = "connections-allow";

/**
 * Where focus goes once the row `id` leaves `ids`, the list's rows: the next row's menu, else the
 * one before's, else `none` (docs/client-architecture.md, Layers).
 */
const focusAfter = (ids: string[], id: string, none: string) => {
  const next = nextRow(
    ids.map((each) => ({ id: each })),
    new Set([id]),
  );
  return next ? `${rowOf(next.id)}-menu` : none;
};

/**
 * Connected clients (ADR 0013, section 9, Clients): the clients the reader connected in this
 * organization, as GitHub lists a person's authorized OAuth apps, each with when it was connected
 * and last used, and Disconnect, asked first in a dialog, which ends its tokens at once; what clients
 * may do as the reader, their own mode per channel; and, for an administrator, the organization's
 * allowed clients, as GitHub's and Linear's OAuth application settings, with Allow and Revoke.
 */
export function ConnectionsPage() {
  const connections = useSuspenseQuery(connectionList).data.items;
  const admin = administersOrganization(useSession());
  // A row unmounts with its dialog once disconnected, so the list, which stays, places focus.
  const focusOn = useFocusOn();
  const ids = connections.map((c) => c.oauth_client_id);
  return (
    <SettingsLayout section="Connected clients">
      {connections.length === 0 ? (
        <p className="py-3 text-sm text-muted-foreground">
          No connected clients. When you connect an MCP client such as Claude Code, it shows here.
        </p>
      ) : (
        <ListGroup name="Connected clients" layout="plain">
          {connections.map((c) => (
            <ConnectionRow
              key={c.oauth_client_id}
              connection={c}
              // The last one gone, the page's heading: never the mode select below, which saves on change.
              onGone={() => focusOn(focusAfter(ids, c.oauth_client_id, SETTINGS_HEADING))}
            />
          ))}
        </ListGroup>
      )}
      <AsMe />
      {admin && <AllowedClients />}
    </SettingsLayout>
  );
}

/** One connection: what it may do, when connected and last used, and Disconnect at the row's end. */
function ConnectionRow({ connection, onGone }: { connection: Connection; onGone: () => void }) {
  const offline = useOfflineReason();
  const [confirming, setConfirming] = useState(false);
  const disconnect = useWrite("disconnect-connection", {
    invalidates: [keys.lists("connections")],
  });
  const access = connection.access === "write" ? "Reads and drafts" : "Reads only";
  return (
    <ListRow layout="plain" render={<li />} className="group/row flex-col items-stretch gap-2">
      <div className="flex w-full items-center gap-3">
        <span className="min-w-0 flex-1">
          <span className="font-medium">{connection.name}</span>
          <span className="block text-sm text-muted-foreground">
            {access} · Connected {formatDate(connection.connected_at)} · Last used{" "}
            {formatDate(connection.last_used_at)}
          </span>
        </span>
        {
          <ActionsMenu
            id={`${rowOf(connection.oauth_client_id)}-menu`}
            label={`Actions for ${connection.name}`}
            onRow
            actions={[
              {
                label: "Disconnect",
                run: () => setConfirming(true),
                opens: true,
                destructive: true,
              },
            ]}
          />
        }
      </div>
      <ConfirmDialog
        open={confirming}
        title={`Disconnect ${connection.name}?`}
        text={`It stops acting as you at once. To use it again, sign in to it again.`}
        action="Disconnect"
        pending={disconnect.isPending}
        error={disconnect.error}
        describedBy={offline}
        // Cancelled, back to the row's menu; disconnected, `onGone` places focus.
        finalFocus={() => document.getElementById(`${rowOf(connection.oauth_client_id)}-menu`)}
        onConfirm={() =>
          disconnect
            .mutateAsync({ oauth_client_id: connection.oauth_client_id })
            .then(() => {
              setConfirming(false);
              onGone();
            })
            .catch(() => {})
        }
        onCancel={() => {
          disconnect.reset();
          setConfirming(false);
        }}
      />
    </ListRow>
  );
}

/**
 * What clients may do as the reader: their own mode per channel (the person layer), from what the
 * organization offers, never looser than a Project's or the organization's.
 */
function AsMe() {
  const modes = useSuspenseQuery(permissionRules).data.modes;
  return (
    <Section title="What clients may do as me">
      <p className="text-sm text-pretty text-muted-foreground">
        Choose a stricter mode for clients acting as you. A stricter mode a project or the
        organization sets still applies.
      </p>
      <ul aria-label="What clients may do as me" className="flex flex-col divide-y">
        {personKinds().map((kind) => (
          <ChosenMode key={kind} kind={kind} modes={modes} place={{ layer: "person" }} />
        ))}
      </ul>
    </Section>
  );
}

/**
 * The organization's allowed clients, newest first, revoked ones kept: each by name, what it may do,
 * its kind, and when it was allowed or revoked, with Revoke asked first in a dialog; Allow a client
 * opens a dialog that takes the client id a member was shown, or a metadata document's address.
 */
function AllowedClients() {
  const clients = useSuspenseQuery(oauthClientList).data.items;
  const [adding, setAdding] = useState(false);
  // The live clients and the one revoked, as its dialog closes over the list read again.
  const liveWith = (id: string) =>
    clients.filter((c) => !c.revoked_at || c.id === id).map((c) => c.id);
  return (
    <Section
      title="Allowed clients"
      actions={
        <FormDialog
          open={adding}
          onOpenChange={setAdding}
          title="Allow a client"
          size="sm"
          trigger={
            <Button id={ALLOW_CLIENT} variant="outline" size="sm" touch>
              <PlusIcon aria-hidden />
              Allow a client
            </Button>
          }
        >
          <AllowClient onDone={() => setAdding(false)} />
        </FormDialog>
      }
    >
      <p className="text-sm text-pretty text-muted-foreground">
        A client signs anyone in only once it is allowed here. Revoking it signs everyone out of it
        at once.
      </p>
      {clients.length === 0 && (
        <p className="py-3 text-sm text-muted-foreground">No allowed clients.</p>
      )}
      {clients.length > 0 && (
        <ListGroup name="Allowed clients" layout="plain">
          {clients.map((c) => (
            <AllowedRow
              key={c.id}
              client={c}
              focusAfter={focusAfter(liveWith(c.id), c.id, ALLOW_CLIENT)}
            />
          ))}
        </ListGroup>
      )}
    </Section>
  );
}

/** One allowed client, and Revoke at its end until it is revoked. */
function AllowedRow({ client, focusAfter }: { client: AllowedClient; focusAfter: string }) {
  const offline = useOfflineReason();
  const [confirming, setConfirming] = useState(false);
  const revoke = useWrite("revoke-oauth-client", {
    invalidates: [keys.lists("oauth-clients"), keys.lists("connections")],
  });
  const access = client.access === "write" ? "Reads and drafts" : "Reads only";
  const when = client.revoked_at
    ? `Revoked ${formatDate(client.revoked_at)}`
    : `Allowed ${formatDate(client.created_at)}`;
  return (
    <ListRow layout="plain" render={<li />} className="group/row flex-col items-stretch gap-2">
      <div className="flex w-full items-center gap-3">
        <span className="min-w-0 flex-1">
          <span className={client.revoked_at ? "text-muted-foreground" : "font-medium"}>
            {client.name}
          </span>
          <span className="block text-sm text-muted-foreground">
            {access} · {clientKindWords(client.channel)} · {when}
          </span>
        </span>
        {!client.revoked_at && (
          <ActionsMenu
            id={`${rowOf(client.id)}-menu`}
            label={`Actions for ${client.name}`}
            onRow
            actions={[
              { label: "Revoke", run: () => setConfirming(true), opens: true, destructive: true },
            ]}
          />
        )}
      </div>
      <ConfirmDialog
        open={confirming}
        title={`Revoke ${client.name}?`}
        text="Every member connected through it is signed out of it at once."
        action="Revoke"
        pending={revoke.isPending}
        error={revoke.error}
        describedBy={offline}
        // Revoked, the row stays without its menu: focus goes on to the next live client's menu,
        // else Allow a client.
        finalFocus={() =>
          document.getElementById(`${rowOf(client.id)}-menu`) ?? document.getElementById(focusAfter)
        }
        onConfirm={() =>
          revoke.mutate({ oauth_client_id: client.id }, { onSuccess: () => setConfirming(false) })
        }
        onCancel={() => {
          revoke.reset();
          setConfirming(false);
        }}
      />
    </ListRow>
  );
}

/** Allow a client: the client id or metadata address a member was shown, and what it may do. */
function AllowClient({ onDone }: { onDone: () => void }) {
  const id = useId();
  const allow = useWrite("allow-oauth-client", { invalidates: [keys.lists("oauth-clients")] });
  const round = useRoundKey();
  const form = useForm({
    defaultValues: { client_id: "", access: "write" as "read" | "write" },
    onSubmit: ({ value }) =>
      round
        .send((key) =>
          allow.mutateAsync({ client_id: value.client_id.trim(), access: value.access }, key),
        )
        .then(() => {
          form.reset();
          onDone();
        }),
  });
  const { problems, unshown } = useProblems(allow.error, [
    ["client_id", `${id}-client`],
    ["access", `${id}-access`],
  ]);
  return (
    <DialogForm
      form={form}
      label="Allow a client"
      act="Allow"
      pending={allow.isPending}
      error={unshown}
    >
      <form.Field name="client_id">
        {(field) => (
          <TextField
            id={`${id}-client`}
            label="Client id or metadata address"
            description="The client id a member was shown when their sign-in was refused, or the https address of the client's metadata document."
            value={field.state.value}
            onChange={(event) => field.handleChange(event.target.value)}
            problem={problems.client_id}
            aria-required
            autoFocus
          />
        )}
      </form.Field>
      <form.Field name="access">
        {(field) => (
          <Select
            id={`${id}-access`}
            label="May"
            value={field.state.value}
            onChange={(v) => field.handleChange(v as "read" | "write")}
            problem={problems.access}
          >
            {selectOptions([
              ["write", "Read, and write as each member under the draft rules"],
              ["read", "Only read"],
            ])}
          </Select>
        )}
      </form.Field>
    </DialogForm>
  );
}
