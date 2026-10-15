import { Button } from "@ofrecord/ui/components/button";
import { useForm } from "@tanstack/react-form";
import { queryOptions, useSuspenseQuery } from "@tanstack/react-query";
import { PlusIcon } from "lucide-react";
import { useId, useRef, useState } from "react";
import { Select, selectOptions, TextField, useProblems } from "@/components/fields";
import { InlineConfirm } from "@/components/inline-confirm";
import { ListGroup, ListRow } from "@/components/list-rows";
import { Section } from "@/components/section";
import { apiFetch, type Output } from "@/lib/api";
import { formatDate } from "@/lib/format";
import { keys } from "@/lib/keys";
import { clientKindWords, personKinds } from "@/lib/permissions";
import { administersOrganization, useSession } from "@/lib/session";
import { useWrite } from "@/lib/writes";
import { ChosenMode, oauthClientList, permissionRules } from "./permissions";
import { SettingsForm, SettingsLayout, useOfflineReason } from "./settings-layout";

type Connection = Output<"list-connections">["items"][number];
type AllowedClient = Output<"list-oauth-clients">["items"][number];

/** The reader's own connections: each MCP or OAuth client they signed in to here. */
export const connectionList = queryOptions({
  queryKey: keys.lists("connections"),
  queryFn: ({ signal }) => apiFetch("list-connections", {}, { signal }),
});

/**
 * Connected clients (ADR 0013, section 9, Clients): the clients the reader connected in this
 * organization, as GitHub lists a person's authorized OAuth apps, each with when it was connected
 * and last used, and Disconnect, confirmed in place, which ends its tokens at once; what clients
 * may do as the reader, their own mode per channel; and, for an administrator, the organization's
 * allowed clients, as GitHub's and Linear's OAuth application settings, with Allow and Revoke.
 */
export function ConnectionsPage() {
  const connections = useSuspenseQuery(connectionList).data.items;
  const admin = administersOrganization(useSession());
  return (
    <SettingsLayout section="Connected clients">
      <p className="text-sm text-pretty text-muted-foreground">
        A connected client acts as you. Anything sensitive it does waits as a draft for you to send.
      </p>
      {connections.length === 0 ? (
        <p className="py-3 text-sm text-muted-foreground">
          No connected clients. When you connect an MCP client such as Claude Code, it shows here.
        </p>
      ) : (
        <ListGroup name="Connected clients" layout="plain">
          {connections.map((c) => (
            <ConnectionRow key={c.oauth_client_id} connection={c} />
          ))}
        </ListGroup>
      )}
      <AsMe />
      {admin && <AllowedClients />}
    </SettingsLayout>
  );
}

/** One connection: what it may do, when connected and last used, and Disconnect at the row's end. */
function ConnectionRow({ connection }: { connection: Connection }) {
  const offline = useOfflineReason();
  const [confirming, setConfirming] = useState(false);
  const disconnect = useWrite("disconnect-connection", {
    invalidates: [keys.lists("connections")],
  });
  const access = connection.scope.includes("write") ? "Reads and drafts" : "Reads only";
  return (
    <ListRow layout="plain" render={<li />} className="flex-col items-stretch gap-2">
      <div className="flex w-full items-center gap-3">
        <span className="min-w-0 flex-1">
          <span className="font-medium">{connection.name}</span>
          <span className="block text-sm text-muted-foreground">
            {access} · Connected {formatDate(connection.connected_at)} · Last used{" "}
            {formatDate(connection.last_used_at)}
          </span>
        </span>
        {!confirming && (
          <Button
            variant="ghost"
            size="xs"
            touch
            aria-label={`Disconnect ${connection.name}`}
            aria-describedby={offline}
            className="text-muted-foreground"
            onClick={() => setConfirming(true)}
          >
            Disconnect
          </Button>
        )}
      </div>
      {confirming && (
        <InlineConfirm
          text={`Disconnect ${connection.name}. It stops acting as you at once.`}
          action="Disconnect"
          pending={disconnect.isPending}
          error={disconnect.error}
          describedBy={offline}
          onConfirm={() => disconnect.mutate({ oauth_client_id: connection.oauth_client_id })}
          onCancel={() => setConfirming(false)}
        />
      )}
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
 * its kind, and when it was allowed or revoked, with Revoke confirmed in place; Allow a client takes
 * the client id a member was shown, or a metadata document's address.
 */
function AllowedClients() {
  const clients = useSuspenseQuery(oauthClientList).data.items;
  const [adding, setAdding] = useState(false);
  const allowButton = useRef<HTMLButtonElement>(null);
  const close = () => {
    setAdding(false);
    queueMicrotask(() => allowButton.current?.focus());
  };
  return (
    <Section
      title="Allowed clients"
      actions={
        !adding && (
          <Button
            ref={allowButton}
            variant="outline"
            size="sm"
            touch
            onClick={() => setAdding(true)}
          >
            <PlusIcon aria-hidden />
            Allow a client
          </Button>
        )
      }
    >
      <p className="text-sm text-pretty text-muted-foreground">
        A client signs anyone in only once it is allowed here. Revoking it signs everyone out of it
        at once.
      </p>
      {adding && <AllowClient onDone={close} />}
      {clients.length === 0 && !adding && (
        <p className="py-3 text-sm text-muted-foreground">No allowed clients.</p>
      )}
      {clients.length > 0 && (
        <ListGroup name="Allowed clients" layout="plain">
          {clients.map((c) => (
            <AllowedRow key={c.id} client={c} />
          ))}
        </ListGroup>
      )}
    </Section>
  );
}

/** One allowed client, and Revoke at its end until it is revoked. */
function AllowedRow({ client }: { client: AllowedClient }) {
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
    <ListRow layout="plain" render={<li />} className="flex-col items-stretch gap-2">
      <div className="flex w-full items-center gap-3">
        <span className="min-w-0 flex-1">
          <span className={client.revoked_at ? "text-muted-foreground" : "font-medium"}>
            {client.name}
          </span>
          <span className="block text-sm text-muted-foreground">
            {access} · {clientKindWords(client.channel)} · {when}
          </span>
        </span>
        {!client.revoked_at && !confirming && (
          <Button
            variant="ghost"
            size="xs"
            touch
            aria-label={`Revoke ${client.name}`}
            aria-describedby={offline}
            className="text-muted-foreground"
            onClick={() => setConfirming(true)}
          >
            Revoke
          </Button>
        )}
      </div>
      {confirming && (
        <InlineConfirm
          text={`Revoke ${client.name}. Every member connected through it is signed out of it at once.`}
          action="Revoke"
          pending={revoke.isPending}
          error={revoke.error}
          describedBy={offline}
          onConfirm={() =>
            revoke.mutate({ oauth_client_id: client.id }, { onSuccess: () => setConfirming(false) })
          }
          onCancel={() => setConfirming(false)}
        />
      )}
    </ListRow>
  );
}

/** Allow a client: the client id or metadata address a member was shown, and what it may do. */
function AllowClient({ onDone }: { onDone: () => void }) {
  const id = useId();
  const allow = useWrite("allow-oauth-client", { invalidates: [keys.lists("oauth-clients")] });
  const form = useForm({
    defaultValues: { client_id: "", access: "write" as "read" | "write" },
    onSubmit: ({ value }) =>
      allow.mutate(
        { client_id: value.client_id.trim(), access: value.access },
        { onSuccess: onDone },
      ),
  });
  const { problems, unshown } = useProblems(allow.error, [
    ["client_id", `${id}-client`],
    ["access", `${id}-access`],
  ]);
  return (
    <SettingsForm
      label="Allow a client"
      act="Allow"
      pending={allow.isPending}
      error={unshown}
      onSubmit={() => void form.handleSubmit()}
      onCancel={onDone}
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
    </SettingsForm>
  );
}
