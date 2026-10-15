import { eventTypes } from "@ofrecord/schemas/events";
import { Button } from "@ofrecord/ui/components/button";
import { useSuspenseQuery } from "@tanstack/react-query";
import { Link, useNavigate } from "@tanstack/react-router";
import {
  CircleCheckIcon,
  CircleDashedIcon,
  CircleXIcon,
  type LucideIcon,
  MinusIcon,
  PlusIcon,
} from "lucide-react";
import { type FormEvent, useId, useRef, useState } from "react";
import { CommandButton } from "@/components/command-button";
import { NotHere } from "@/components/empty-states";
import { ErrorMessage } from "@/components/error-message";
import { type Fact, Facts } from "@/components/facts";
import { Check, problemAt, TextField } from "@/components/fields";
import { InlineConfirm } from "@/components/inline-confirm";
import { ListGroup, ListRow } from "@/components/list-rows";
import { Section } from "@/components/section";
import { PageHeading } from "@/components/shell/page-header";
import { useListNavigation } from "@/hooks/use-list-navigation";
import type { Output } from "@/lib/api";
import { useFocusOn } from "@/lib/focus";
import { formatAge, formatDateTime } from "@/lib/format";
import { keys } from "@/lib/keys";
import { useSession } from "@/lib/session";
import {
  type Delivery,
  deliveryList,
  useActorNames,
  type Webhook,
  webhookList,
} from "@/lib/tables";
import { useWrite } from "@/lib/writes";
import { SecretOnce } from "./secret-once";
import { SettingsLayout, useOfflineReason } from "./settings-layout";

const invalidates = [keys.lists("webhooks"), keys.lists("webhook-deliveries")];
const plural = (n: number, one: string, many: string) => `${n} ${n === 1 ? one : many}`;

/** What a webhook sends: every type its owner reads, or how many. */
const eventsText = (events: string[]) =>
  events.length === 0 ? "All events" : plural(events.length, "event", "events");

/** Why a webhook is off, in words, the closer reason first. */
const offBecause: Record<string, string> = {
  by_owner: "Off",
  failing: "Off: its deliveries failed for three days",
  receiver_gone: "Off: its receiver said it is gone",
  owner_removed: "Off: its owner left the organization",
};

/** A webhook's standing in words, never by colour alone. */
const statusText = (w: Webhook) =>
  w.status === "active"
    ? "On"
    : (offBecause[w.disabled_detail ?? w.disabled_reason ?? "by_owner"] ?? "Off");

/**
 * Webhooks (ADR 0014; docs/client-architecture.md, Settings), as Linear's API settings list them:
 * the reader's own, every one for an administrator, each a link to its page with its delivery log;
 * Add webhook in the header opens the form, and the secret shows once.
 */
export function WebhooksPage() {
  const hooks = useSuspenseQuery(webhookList).data.items;
  const [adding, setAdding] = useState(false);
  const addButton = useRef<HTMLButtonElement>(null);
  const close = () => {
    setAdding(false);
    addButton.current?.focus();
  };
  const { itemProps } = useListNavigation(
    hooks.map((w) => w.id),
    undefined,
    false,
    { primary: true },
  );
  return (
    <SettingsLayout
      section="Webhooks"
      actions={
        <Button
          ref={addButton}
          variant="outline"
          touch
          aria-expanded={adding}
          onClick={() => setAdding(true)}
        >
          <PlusIcon aria-hidden />
          Add webhook
        </Button>
      }
    >
      <p className="text-sm text-muted-foreground">
        A webhook sends each change you can read to an address, naming what changed but never its
        content, signed so the receiver can check it came from OfRecord.
      </p>
      {adding && <AddWebhook onClose={close} />}
      {hooks.length === 0 && !adding && <NotHere title="No webhooks" level={2} />}
      {hooks.length > 0 && (
        <ListGroup name="Webhooks" layout="plain">
          {hooks.map((w) => (
            <li key={w.id}>
              <ListRow
                layout="plain"
                render={<Link to="/settings/webhooks/$webhookId" params={{ webhookId: w.id }} />}
                {...itemProps(w.id)}
                className="flex-col items-start gap-0.5 max-md:min-h-11"
              >
                <span className="w-full min-w-0 truncate font-medium">
                  {w.description || w.url}
                </span>
                <span className="w-full min-w-0 truncate text-xs text-muted-foreground">
                  {[...(w.description ? [w.url] : []), eventsText(w.events), statusText(w)].join(
                    " · ",
                  )}
                </span>
              </ListRow>
            </li>
          ))}
        </ListGroup>
      )}
    </SettingsLayout>
  );
}

type Made = Output<"create-webhook">;

/** Each event's group, by what it is about, as GitHub groups a webhook's events (exploratory X-N13). */
const groupOf: Record<string, string> = {
  case: "Cases",
  assignment: "Assignments",
  notice: "Notices",
  document_version: "Documents",
  document: "Documents",
  evidence: "Documents",
  record: "Records",
  comment: "Comments",
  view: "Views",
  definition: "Settings",
  audit_package: "Audit packages",
  check_run: "Checks",
  member: "People and access",
  role_grant: "People and access",
  delegation: "People and access",
  project: "Settings",
  organization: "Settings",
  installation: "Apps and webhooks",
  webhook: "Apps and webhooks",
  notification: "Inbox",
  inbox_state: "Inbox",
};

/** The events by group, in the order each group first appears. */
export function eventGroups(): [string, string[]][] {
  const groups = new Map<string, string[]>();
  for (const type of eventTypes) {
    const group = groupOf[type.slice(0, type.indexOf("."))] ?? "Other";
    groups.set(group, [...(groups.get(group) ?? []), type]);
  }
  return [...groups];
}

/** The subjects that share a group with another, whose events name their subject too. */
const shared = new Set(
  Object.keys(groupOf).filter((k) =>
    Object.keys(groupOf).some((other) => other !== k && groupOf[other] === groupOf[k]),
  ),
);

/**
 * An event's plain name, from its id: `case.requirement_changed` is "Requirement changed", and
 * `project.changed`, in a group with others, "Project changed".
 */
export const eventName = (type: string): string => {
  const subject = type.slice(0, type.indexOf("."));
  const what = type.slice(type.indexOf(".") + 1).replaceAll("_", " ");
  const words = shared.has(subject) ? `${subject.replaceAll("_", " ")} ${what}` : what;
  return `${words.charAt(0).toUpperCase()}${words.slice(1)}`;
};

/** The events to choose from, as checks, with All events first, which clears the rest. */
function EventChoice({
  id,
  chosen,
  onChange,
}: {
  id: string;
  chosen: string[];
  onChange: (chosen: string[]) => void;
}) {
  return (
    <fieldset className="flex flex-col gap-1">
      <legend className="mb-1 text-sm font-medium">Events</legend>
      <Check
        id={`${id}-all`}
        label="All events"
        checked={chosen.length === 0}
        onChange={(on) => on && onChange([])}
      />
      <div className="grid gap-x-6 gap-y-3 md:grid-cols-2">
        {eventGroups().map(([group, types]) => (
          <div key={group} className="flex flex-col">
            <span className="text-xs font-medium text-muted-foreground">{group}</span>
            {types.map((type) => (
              <Check
                key={type}
                id={`${id}-${type}`}
                label={
                  <span>
                    {eventName(type)} <code className="text-xs text-muted-foreground">{type}</code>
                  </span>
                }
                checked={chosen.includes(type)}
                onChange={(on) =>
                  onChange(on ? [...chosen, type] : chosen.filter((t) => t !== type))
                }
              />
            ))}
          </div>
        ))}
      </div>
    </fieldset>
  );
}

/** Add webhook: its address, a description, and its events; then its secret, once. */
function AddWebhook({ onClose }: { onClose: () => void }) {
  const id = useId();
  const offline = useOfflineReason();
  const navigate = useNavigate();
  const [events, setEvents] = useState<string[]>([]);
  const [made, setMade] = useState<Made | null>(null);
  const create = useWrite("create-webhook", { invalidates });
  if (made)
    return (
      <SecretOnce
        title="The webhook is added"
        values={[["Signing secret", made.secret]]}
        onDone={() =>
          navigate({ to: "/settings/webhooks/$webhookId", params: { webhookId: made.id } })
        }
      />
    );
  const submit = (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    const data = new FormData(event.currentTarget);
    const description = String(data.get("description") ?? "").trim();
    create.mutate(
      {
        url: String(data.get("url") ?? ""),
        ...(events.length ? { events: events as (typeof eventTypes)[number][] } : {}),
        ...(description ? { description } : {}),
      },
      { onSuccess: setMade },
    );
  };
  const urlProblem = problemAt(create.error, "url");
  return (
    <form
      noValidate
      onSubmit={submit}
      onKeyDown={(event) => event.key === "Escape" && onClose()}
      aria-label="Add a webhook"
      className="flex flex-col gap-4"
    >
      <TextField
        id={`${id}-url`}
        name="url"
        label="Address"
        placeholder="https://"
        problem={urlProblem}
        aria-required
        autoFocus
      />
      <TextField
        id={`${id}-description`}
        name="description"
        label="Description"
        problem={problemAt(create.error, "description")}
      />
      <EventChoice id={`${id}-events`} chosen={events} onChange={setEvents} />
      {create.error && !urlProblem && <ErrorMessage error={create.error} />}
      <div className="flex gap-2">
        <CommandButton type="submit" touch pending={create.isPending} aria-describedby={offline}>
          Add webhook
        </CommandButton>
        <Button variant="ghost" touch onClick={onClose}>
          Cancel
        </Button>
      </div>
    </form>
  );
}

const DELETE = "webhook-delete";
const HEADING = "webhook-heading";

/** One webhook: what it sends and where, its secret, turning it off, and its delivery log. */
export function WebhookPage({ webhookId }: { webhookId: string }) {
  const hook = useSuspenseQuery({
    ...webhookList,
    select: (page) => page.items.find((w) => w.id === webhookId),
  }).data;
  return hook ? (
    <WebhookSettings hook={hook} />
  ) : (
    <SettingsLayout section="Webhooks">
      <NotHere title="This webhook does not exist, or is not yours" level={2} />
    </SettingsLayout>
  );
}

function WebhookSettings({ hook }: { hook: Webhook }) {
  const offline = useOfflineReason();
  const navigate = useNavigate();
  const focusOn = useFocusOn();
  const nameOf = useActorNames();
  const session = useSession();
  const [deleting, setDeleting] = useState(false);
  const [rotated, setRotated] = useState<string | null>(null);
  const update = useWrite("update-webhook", { invalidates });
  const remove = useWrite("delete-webhook", { invalidates });
  const rotate = useWrite("rotate-webhook-secret", { invalidates });
  const ping = useWrite("ping-webhook", { invalidates });
  const on = hook.status === "active";
  const facts: Fact[] = [
    [
      "Address",
      <span key="url" className="wrap-anywhere">
        {hook.url}
      </span>,
    ],
    ["Events", hook.events.length ? hook.events.join(", ") : "All events"],
    ["Status", statusText(hook)],
    [
      "Secret",
      <span key="secret">
        <code>whsec_…{hook.secret_hint}</code>
        {hook.previous_secret_expires_at &&
          ` · the old one signs too until ${formatDateTime(hook.previous_secret_expires_at)}`}
      </span>,
    ],
    ...(hook.owner_actor_id !== session.actor.id
      ? ([["Owner", nameOf(hook.owner_actor_id) ?? "An app"]] as Fact[])
      : []),
  ];
  return (
    <SettingsLayout section="Webhooks" page={hook.description || hook.url}>
      <div className="flex flex-wrap items-center gap-2">
        <PageHeading id={HEADING}>{hook.description || hook.url}</PageHeading>
        <CommandButton
          variant="ghost"
          size="sm"
          touch
          pending={update.isPending}
          aria-describedby={offline}
          onClick={() => update.mutate({ webhook_id: hook.id, active: !on })}
        >
          {on ? "Turn off" : "Turn on"}
        </CommandButton>
        <CommandButton
          variant="ghost"
          size="sm"
          touch
          pending={ping.isPending}
          aria-describedby={offline}
          onClick={() => ping.mutate({ webhook_id: hook.id })}
        >
          Send a test
        </CommandButton>
        <CommandButton
          variant="ghost"
          size="sm"
          touch
          pending={rotate.isPending}
          aria-describedby={offline}
          onClick={() =>
            rotate.mutate({ webhook_id: hook.id }, { onSuccess: (r) => setRotated(r.secret) })
          }
        >
          Rotate secret
        </CommandButton>
        {!deleting && (
          <Button id={DELETE} variant="ghost" size="sm" touch onClick={() => setDeleting(true)}>
            Delete
          </Button>
        )}
      </div>
      {update.error && <ErrorMessage error={update.error} />}
      {rotate.error && <ErrorMessage error={rotate.error} />}
      {ping.error && <ErrorMessage error={ping.error} />}
      {rotated && (
        <SecretOnce
          title="The new secret"
          values={[["Signing secret", rotated]]}
          onDone={() => {
            setRotated(null);
            focusOn(HEADING);
          }}
        />
      )}
      {deleting && (
        <InlineConfirm
          text="Delete this webhook. Nothing more is sent to its address."
          action="Delete"
          pending={remove.isPending}
          error={remove.error}
          describedBy={offline}
          onConfirm={() =>
            remove.mutate(
              { webhook_id: hook.id },
              { onSuccess: () => navigate({ to: "/settings/webhooks" }) },
            )
          }
          onCancel={() => {
            setDeleting(false);
            focusOn(DELETE);
          }}
        />
      )}
      <Facts facts={facts} />
      <Deliveries webhookId={hook.id} />
    </SettingsLayout>
  );
}

/** A delivery's standing in words. */
function deliveryText(d: Delivery): string {
  if (d.status === "delivered") return "Delivered";
  if (d.status === "failed") return "Failed";
  if (d.status === "cancelled") return "Not sent";
  return d.attempts.length ? "Trying again" : "Waiting";
}

/** A delivery's glyph in its colour beside its name, as every status is (status.tsx). */
const glyph: Record<Delivery["status"], { Icon: LucideIcon; tone: string }> = {
  delivered: { Icon: CircleCheckIcon, tone: "text-success" },
  failed: { Icon: CircleXIcon, tone: "text-destructive" },
  cancelled: { Icon: MinusIcon, tone: "text-muted-foreground" },
  pending: { Icon: CircleDashedIcon, tone: "text-muted-foreground" },
};

/**
 * The delivery log, as GitHub's Recent Deliveries: each delivery's standing, event, last answer,
 * and when, newest first; opened, every try with what was sent and what came back, and Send again.
 */
function Deliveries({ webhookId }: { webhookId: string }) {
  const deliveries = useSuspenseQuery(deliveryList(webhookId)).data.items;
  const [open, setOpen] = useState<string | null>(null);
  return (
    <Section title="Recent deliveries">
      {deliveries.length === 0 ? (
        <p className="text-sm text-muted-foreground">Nothing sent yet.</p>
      ) : (
        <ul aria-label="Recent deliveries" className="-mx-3 flex flex-col">
          {deliveries.map((d) => {
            const last = d.attempts.at(-1);
            const answer = last ? (last.status_code ?? "No answer") : "Not tried";
            const shown = open === d.id;
            return (
              <li key={d.id} className="flex flex-col">
                <button
                  type="button"
                  aria-expanded={shown}
                  onClick={() => setOpen(shown ? null : d.id)}
                  className="flex min-h-11 w-full items-center gap-3 rounded-md px-3 py-1.5 text-left text-sm outline-none hover:bg-muted/50 focus-visible:ring-3 focus-visible:ring-ring/50 md:min-h-9"
                >
                  <Glyph status={d.status} />
                  <span className="w-24 shrink-0">{deliveryText(d)}</span>
                  <code className="min-w-0 flex-1 text-xs max-md:break-all md:truncate">
                    {d.event_type}
                  </code>
                  <span className="shrink-0 text-xs text-muted-foreground tabular-nums">
                    {answer}
                  </span>
                  <span className="w-16 shrink-0 text-right text-xs text-muted-foreground">
                    {formatAge(d.created_at)}
                  </span>
                </button>
                {shown && <DeliveryDetail webhookId={webhookId} delivery={d} />}
              </li>
            );
          })}
        </ul>
      )}
    </Section>
  );
}

function Glyph({ status }: { status: Delivery["status"] }) {
  const { Icon, tone } = glyph[status];
  return <Icon aria-hidden className={`size-4 shrink-0 ${tone}`} />;
}

const pre = "max-h-64 overflow-auto rounded-md bg-muted p-2 font-mono text-xs whitespace-pre-wrap";

function DeliveryDetail({ webhookId, delivery }: { webhookId: string; delivery: Delivery }) {
  const offline = useOfflineReason();
  const nameOf = useActorNames();
  const again = useWrite("redeliver-webhook", { invalidates });
  const last = delivery.attempts.at(-1);
  return (
    <div className="flex flex-col gap-3 px-3 pt-1 pb-4 text-sm">
      <Facts
        inline
        facts={[
          ["Id", <code key="id">{delivery.id}</code>],
          ["Sent", formatDateTime(delivery.created_at)],
          ...(delivery.next_attempt_at
            ? ([["Next try", formatDateTime(delivery.next_attempt_at)]] as Fact[])
            : []),
        ]}
      />
      {delivery.attempts.length > 0 && (
        <ol aria-label="Tries" className="flex flex-col gap-0.5 text-xs">
          {delivery.attempts.map((a) => (
            <li key={a.id} className="flex flex-wrap gap-x-2">
              <span>Try {a.number}</span>
              <span className="text-muted-foreground">{formatDateTime(a.attempted_at)}</span>
              <span>{a.status_code ?? a.error}</span>
              <span className="text-muted-foreground">{a.duration_ms} ms</span>
              {a.requested_by_actor_id && (
                <span className="text-muted-foreground">
                  sent again by {nameOf(a.requested_by_actor_id) ?? "someone"}
                </span>
              )}
            </li>
          ))}
        </ol>
      )}
      <Section title="Request" level={3}>
        <pre className={pre}>
          {last
            ? Object.entries(last.request_headers)
                .map(([k, v]) => `${k}: ${v}`)
                .join("\n")
            : ""}
          {last ? "\n\n" : ""}
          {JSON.stringify(delivery.body, null, 2)}
        </pre>
      </Section>
      {last && (
        <Section title="Response" level={3}>
          <pre className={pre}>
            {last.status_code === null
              ? last.error
              : [
                  ...Object.entries(last.response_headers).map(([k, v]) => `${k}: ${v}`),
                  "",
                  last.response_body ?? "",
                ].join("\n")}
          </pre>
        </Section>
      )}
      <div className="flex flex-col items-start gap-2">
        <CommandButton
          variant="outline"
          size="sm"
          touch
          pending={again.isPending}
          aria-describedby={offline}
          onClick={() => again.mutate({ webhook_id: webhookId, delivery_id: delivery.id })}
        >
          Send again
        </CommandButton>
        {again.error && <ErrorMessage error={again.error} />}
      </div>
    </div>
  );
}
