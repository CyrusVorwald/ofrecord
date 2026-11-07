import { Button } from "@ofrecord/ui/components/button";
import {
  Collapsible,
  CollapsibleContent,
  CollapsibleTrigger,
} from "@ofrecord/ui/components/collapsible";
import { useForm } from "@tanstack/react-form";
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
import { useId, useState } from "react";
import { CommandButton } from "@/components/command-button";
import { ConfirmDialog } from "@/components/confirm-dialog";
import { NotHere } from "@/components/empty-states";
import { ErrorMessage } from "@/components/error-message";
import { type Fact, Facts } from "@/components/facts";
import { Check, TextField, useProblems } from "@/components/fields";
import { DialogForm, FormDialog } from "@/components/form-dialog";
import { ListGroup, ListRow, rowStandard } from "@/components/list-rows";
import { RadioChoice } from "@/components/radio-choice";
import { Section } from "@/components/section";
import { PageHeading } from "@/components/shell/page-header";
import { useListNavigation } from "@/hooks/use-list-navigation";
import type { Output } from "@/lib/api";
import { counted, formatAge, formatDateTime } from "@/lib/format";
import { keys } from "@/lib/keys";
import { useSession } from "@/lib/session";
import {
  type Delivery,
  deliveryList,
  useActorNames,
  type Webhook,
  webhookList,
} from "@/lib/tables";
import { type WebhookEvent, webhookEventGroups } from "@/lib/webhook-events";
import { failingText, lastDeliveryText, lastFailed } from "@/lib/webhook-health";
import { useWrite } from "@/lib/writes";
import { LinkRowMenu } from "./link-row";
import { SecretDialog } from "./secret-once";
import {
  SECTION_ACTION_KEY,
  SettingsLayout,
  useAskedToOpen,
  useOfflineReason,
  useSectionAction,
} from "./settings-layout";

const invalidates = [keys.lists("webhooks"), keys.lists("webhook-deliveries")];

/** What a webhook sends: every type its owner reads, or how many. */
const eventsText = (events: string[]) =>
  events.length === 0 ? "All events" : counted(events.length, "event");

/** Why a webhook is off, in words. */
const offBecause: Record<string, string> = {
  by_owner: "Off",
  failing: "Off: its deliveries failed for three days",
  receiver_gone: "Off: its receiver said it is gone",
  owner_removed: "Off: its owner left the organization",
};

/** A webhook's standing in words, never by colour alone. */
const statusText = (w: Webhook) =>
  w.status === "active" ? "On" : (offBecause[w.disabled_reason ?? "by_owner"] ?? "Off");

/**
 * Webhooks (ADR 0014; docs/client/settings.md, Settings), as Linear's API settings list them:
 * the reader's own, every one for an administrator, each a link to its page with its delivery log;
 * Add webhook in the header opens the form, and the secret shows once.
 */
export function WebhooksPage() {
  const hooks = useSuspenseQuery(webhookList).data.items;
  const [adding, setAdding] = useAskedToOpen(true);
  useSectionAction("Webhooks", true, () => setAdding(true));
  // The new webhook's secret, shown once in its own dialog, then its page.
  const [made, setMade] = useState<Made | null>(null);
  const navigate = useNavigate();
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
        // A layer over the list (review S8), Add webhook its trigger, which says it is open.
        <FormDialog
          open={adding}
          onOpenChange={setAdding}
          title="Add webhook"
          trigger={
            <Button variant="outline" touch aria-keyshortcuts={SECTION_ACTION_KEY.aria}>
              <PlusIcon aria-hidden />
              Add webhook
            </Button>
          }
        >
          <AddWebhook
            onMade={(made) => {
              setAdding(false);
              setMade(made);
            }}
          />
        </FormDialog>
      }
    >
      <SecretDialog
        title="The webhook is added"
        values={made && [["Signing secret", made.secret]]}
        onDone={() => {
          if (made)
            void navigate({ to: "/settings/webhooks/$webhookId", params: { webhookId: made.id } });
          setMade(null);
        }}
      />
      <p className="text-sm text-muted-foreground">
        A webhook sends each change you can read to an address, naming what changed but never its
        content, signed so the receiver can check it came from OfRecord.
      </p>
      {hooks.length === 0 && !adding && <NotHere title="No webhooks" level={2} />}
      {hooks.length > 0 && (
        <ListGroup name="Webhooks" layout="plain">
          {hooks.map((w) => (
            <WebhookItem key={w.id} hook={w} item={itemProps(w.id)} />
          ))}
        </ListGroup>
      )}
    </SettingsLayout>
  );
}

/**
 * One webhook: its description or address, then the address, its events, its standing, and how its
 * last delivery went with its glyph, as GitHub's hooks list marks each (wave 7, SA-7); its menu
 * opens it, turns it off or on, sends a test, or copies its link.
 */
function WebhookItem({
  hook,
  item,
}: {
  hook: Webhook;
  item: ReturnType<ReturnType<typeof useListNavigation>["itemProps"]>;
}) {
  const update = useWrite("update-webhook", { invalidates });
  const ping = useWrite("ping-webhook", { invalidates });
  const nameOf = useActorNames();
  // An administrator reads every member's webhooks: each says whose it is (wave 7, SA-5).
  const owner =
    hook.owner_actor_id === useSession().actor.id
      ? undefined
      : (nameOf(hook.owner_actor_id) ?? "An app");
  const on = hook.status === "active";
  const failed = lastFailed(hook);
  const { Icon, tone } = failed
    ? glyph.failed
    : hook.last_delivery?.status === "delivered"
      ? glyph.delivered
      : glyph.pending;
  return (
    <LinkRowMenu
      label={hook.description || hook.url}
      href={`/settings/webhooks/${hook.id}`}
      actions={[
        {
          id: "toggle",
          label: on ? "Turn off" : "Turn on",
          scope: "row",
          kind: "soft",
          run: () => update.mutate({ webhook_id: hook.id, active: !on }),
        },
        {
          id: "ping",
          label: "Send a test",
          scope: "row",
          kind: "soft",
          run: () => ping.mutate({ webhook_id: hook.id }),
        },
      ]}
    >
      <ListRow
        layout="plain"
        render={<Link to="/settings/webhooks/$webhookId" params={{ webhookId: hook.id }} />}
        {...item}
        className={`flex-col items-start ${rowStandard.two}`}
      >
        <span data-row-title className={`w-full min-w-0 truncate ${rowStandard.title}`}>
          {hook.description || hook.url}
        </span>
        <span className={`w-full min-w-0 truncate ${rowStandard.meta}`}>
          {[
            ...(owner ? [`${owner}'s`] : []),
            ...(hook.description ? [hook.url] : []),
            eventsText(hook.events),
            statusText(hook),
          ].join(" · ")}
        </span>
        <span
          className={`flex w-full min-w-0 items-center gap-1.5 text-xs ${failed && on ? "text-destructive" : "text-muted-foreground"}`}
        >
          <Icon aria-hidden className={`size-3.5 shrink-0 ${tone}`} />
          <span className="truncate">{lastDeliveryText(hook)}</span>
        </span>
      </ListRow>
      {(update.error ?? ping.error) && (
        <div className="px-3 pb-2">
          <ErrorMessage error={update.error ?? ping.error} />
        </div>
      )}
    </LinkRowMenu>
  );
}

type Made = Output<"create-webhook">;

/**
 * Which events a webhook sends, as GitHub's form asks it: All events, or Choose events, whose boxes
 * show only once chosen, so nothing reads ticked and unticked at once (wave 7, slice C). A group's
 * own box ticks or clears its events.
 */
function EventChoice({
  id,
  choosing,
  chosen,
  problem,
  onChoosing,
  onChange,
}: {
  id: string;
  choosing: boolean;
  chosen: string[];
  problem: string | undefined;
  onChoosing: (choosing: boolean) => void;
  onChange: (chosen: string[]) => void;
}) {
  return (
    <fieldset
      className="flex flex-col gap-1"
      aria-describedby={problem ? `${id}-problem` : undefined}
    >
      <legend className="mb-1 text-sm font-medium">Events</legend>
      <RadioChoice
        id={`${id}-all`}
        name={`${id}-which`}
        label="All events"
        checked={!choosing}
        onChange={() => onChoosing(false)}
      />
      <RadioChoice
        id={`${id}-choose`}
        name={`${id}-which`}
        label="Choose events"
        checked={choosing}
        onChange={() => onChoosing(true)}
      />
      {problem && (
        <p id={`${id}-problem`} className="text-sm font-medium text-destructive">
          {problem}
        </p>
      )}
      {choosing && (
        <div className="grid gap-x-6 gap-y-3 pt-2 md:grid-cols-2">
          {webhookEventGroups.map((group) => {
            const types: string[] = group.events.map((e) => e.type);
            const all = types.every((t) => chosen.includes(t));
            return (
              <fieldset key={group.name} className="flex flex-col">
                <legend className="mb-0.5 text-xs font-medium text-muted-foreground">
                  {group.name}
                </legend>
                <Check
                  id={`${id}-${group.name.replaceAll(" ", "-")}-all`}
                  label={`All ${group.name.toLowerCase()}`}
                  checked={all}
                  onChange={(on) =>
                    onChange([...chosen.filter((t) => !types.includes(t)), ...(on ? types : [])])
                  }
                />
                {group.events.map(({ type, label }) => (
                  <Check
                    key={type}
                    id={`${id}-${type}`}
                    label={label}
                    checked={chosen.includes(type)}
                    onChange={(on) =>
                      onChange(on ? [...chosen, type] : chosen.filter((t) => t !== type))
                    }
                  />
                ))}
              </fieldset>
            );
          })}
        </div>
      )}
    </fieldset>
  );
}

/**
 * Add webhook: its address, a description, and its events, held by TanStack Form (SET-X5), the
 * server's problems at their fields; then its secret, once.
 */
function AddWebhook({ onMade }: { onMade: (made: Made) => void }) {
  const id = useId();
  const create = useWrite("create-webhook", { invalidates });
  const form = useForm({
    defaultValues: { url: "", description: "", choosing: false, events: [] as string[] },
    onSubmit: ({ value }) => {
      // Choose events sends what is ticked, none included, which the server refuses at the events.
      const description = value.description.trim();
      create.mutate(
        {
          url: value.url,
          ...(value.choosing ? { events: value.events as WebhookEvent[] } : {}),
          ...(description ? { description } : {}),
        },
        { onSuccess: onMade },
      );
    },
  });
  const { problems, unshown } = useProblems(create.error, [
    ["url", `${id}-url`],
    ["description", `${id}-description`],
    ["events", `${id}-events-choose`],
  ]);
  return (
    <DialogForm
      form={form}
      label="Add a webhook"
      act="Add webhook"
      pending={create.isPending}
      error={unshown}
    >
      <form.Field name="url">
        {(field) => (
          <TextField
            id={`${id}-url`}
            label="Address"
            placeholder="https://"
            value={field.state.value}
            onChange={(event) => field.handleChange(event.target.value)}
            problem={problems.url}
            aria-required
          />
        )}
      </form.Field>
      <form.Field name="description">
        {(field) => (
          <TextField
            id={`${id}-description`}
            label="Description"
            value={field.state.value}
            onChange={(event) => field.handleChange(event.target.value)}
            problem={problems.description}
          />
        )}
      </form.Field>
      <form.Field name="choosing">
        {(choosing) => (
          <form.Field name="events">
            {(field) => (
              <EventChoice
                id={`${id}-events`}
                choosing={choosing.state.value}
                chosen={field.state.value}
                problem={problems.events}
                onChoosing={choosing.handleChange}
                onChange={field.handleChange}
              />
            )}
          </form.Field>
        )}
      </form.Field>
    </DialogForm>
  );
}

const REMOVE = "webhook-remove";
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
    ["Status", failingText(hook) ?? statusText(hook)],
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
          write={update}
          showError={false}
          aria-describedby={offline}
          onClick={() => update.mutate({ webhook_id: hook.id, active: !on })}
        >
          {on ? "Turn off" : "Turn on"}
        </CommandButton>
        <CommandButton
          variant="ghost"
          size="sm"
          touch
          write={ping}
          showError={false}
          aria-describedby={offline}
          onClick={() => ping.mutate({ webhook_id: hook.id })}
        >
          Send a test
        </CommandButton>
        <CommandButton
          variant="ghost"
          size="sm"
          touch
          write={rotate}
          showError={false}
          aria-describedby={offline}
          onClick={() =>
            rotate.mutate({ webhook_id: hook.id }, { onSuccess: (r) => setRotated(r.secret) })
          }
        >
          Rotate secret
        </CommandButton>
        <ConfirmDialog
          open={deleting}
          trigger={
            <Button id={REMOVE} variant="ghost" size="sm" touch>
              Remove
            </Button>
          }
          onOpen={() => setDeleting(true)}
          title="Remove this webhook?"
          text="Nothing more is sent to its address."
          action="Remove"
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
            remove.reset();
            setDeleting(false);
          }}
        />
      </div>
      {update.error && <ErrorMessage error={update.error} />}
      {rotate.error && <ErrorMessage error={rotate.error} />}
      {ping.error && <ErrorMessage error={ping.error} />}
      <SecretDialog
        values={rotated === null ? null : [["Signing secret", rotated]]}
        onDone={() => setRotated(null)}
      />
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
              <Collapsible
                key={d.id}
                open={shown}
                onOpenChange={(next) => setOpen(next ? d.id : null)}
                render={<li className="flex flex-col" />}
              >
                <CollapsibleTrigger className="flex min-h-9 w-full items-center gap-3 rounded-md px-3 py-1.5 text-left text-sm outline-none hover:bg-muted/50 focus-visible:ring-2 focus-visible:ring-ring pointer-coarse:min-h-11">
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
                </CollapsibleTrigger>
                <CollapsibleContent>
                  <DeliveryDetail webhookId={webhookId} delivery={d} />
                </CollapsibleContent>
              </Collapsible>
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
          write={again}
          showError={false}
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
