import { delegableKinds } from "@ofrecord/schemas/lists";
import { Button } from "@ofrecord/ui/components/button";
import { Field, FieldLabel } from "@ofrecord/ui/components/field";
import { useForm, useStore } from "@tanstack/react-form";
import { useQuery, useSuspenseQuery } from "@tanstack/react-query";
import { Link, useNavigate } from "@tanstack/react-router";
import { Component, type ReactNode, Suspense, useId } from "react";
import { ErrorMessage, Pending } from "@/components/error-message";
import { FieldProblem } from "@/components/field-problem";
import { Select, selectOptions, useProblems } from "@/components/fields";
import { DialogForm, FormDialog } from "@/components/form-dialog";
import { useDelegateDirectory } from "@/components/settings/delegate-form";
import { textLink } from "@/components/tab-link";
import { WhenList } from "@/components/when-chooser";
import { cannotDelegateTo, delegationReads, zonedMidnight } from "@/lib/delegations";
import { instantOfWall, pinnedZone, readerZone, wallOf } from "@/lib/format";
import type { SnoozeOption } from "@/lib/inbox";
import { mayRun, useSession } from "@/lib/session";
import { delegationList, projectList } from "@/lib/tables";
import { say } from "@/lib/toasts";
import { useRoundKey, useWrite } from "@/lib/writes";

// Away (wave 7, daily walkthrough D-16), as Slack's status opens from the avatar menu and Ramp's
// delegation asks only for whom: until when, and who decides for you, with every project and every
// kind of decision by default. The full Delegate form stays in Settings for anything finer.

/** The day `instant` falls on in `zone`, "YYYY-MM-DD". */
const dayOf = (instant: Date, zone: string | null) => {
  const d = wallOf(instant, zone);
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}`;
};

/** The day after `day`, "YYYY-MM-DD". */
const nextDay = (day: string) =>
  new Date(Date.parse(`${day}T00:00:00.000Z`) + 86_400_000).toISOString().slice(0, 10);

/** Noon in `zone` of the day `days` after `wall`'s, a day as the list holds one. */
const noonIn = (wall: Date, days: number, zone: string | null) => {
  const d = new Date(wall);
  d.setDate(d.getDate() + days);
  d.setHours(12, 0, 0, 0);
  return instantOfWall(d, zone);
};

/**
 * Away's presets, each the last day away, on the days of the zone times are shown in (review S6):
 * the end of this working week and of the next; on a weekend the week ahead is "next week", as
 * Things and Todoist call it (review N8).
 */
function awayOptions(now: Date, zone: string | null = pinnedZone()): SnoozeOption[] {
  const wall = wallOf(now, zone);
  // Days to Friday: today on a Friday, the coming one on a weekend.
  const friday = (5 - wall.getDay() + 7) % 7;
  const weekend = wall.getDay() === 0 || wall.getDay() === 6;
  return [
    {
      id: "week",
      label: weekend ? "End of next week" : "End of this week",
      until: noonIn(wall, friday, zone),
    },
    {
      id: "next-week",
      label: weekend ? "End of the week after" : "End of next week",
      until: noonIn(wall, friday + 7, zone),
    },
  ];
}

/** "Through Fri 30 Oct": the last day away, at a row's end. */
const through = (until: Date) =>
  `Through ${new Intl.DateTimeFormat("en-GB", {
    weekday: "short",
    day: "numeric",
    month: "short",
    timeZone: readerZone(),
  })
    .format(until)
    .replace(",", "")}`;

/** "30 October", in the reader's zone. */
const longDay = (instant: Date) =>
  new Intl.DateTimeFormat("en-GB", {
    day: "numeric",
    month: "long",
    timeZone: readerZone(),
  }).format(instant);

/**
 * The user menu's Away…: a dialog (a sheet on a phone) that sets the reader away by delegating
 * their decisions, every kind in every project the chosen delegate can decide in, until the day
 * chosen. A delegation changes who may decide, so it waits for the server ("Sending" on Delegate,
 * principle 4), and its delegate is told by the server.
 */
export function AwayDialog({
  open,
  onOpenChange,
  finalFocus,
}: {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  finalFocus: () => HTMLElement | null;
}) {
  return (
    <FormDialog
      open={open}
      onOpenChange={onOpenChange}
      title="Away"
      description="Until you are back, the person you choose decides for you. You can still decide yourself."
      finalFocus={finalFocus}
    >
      {open && (
        <AwayBoundary>
          <Suspense fallback={<Pending error={undefined} what="people who can decide for you" />}>
            <AwayForm onDone={() => onOpenChange(false)} />
          </Suspense>
        </AwayBoundary>
      )}
    </FormDialog>
  );
}

/**
 * A read the form needs that failed, said in the dialog with Try again, instead of the route's
 * error page taking the screen (review N1).
 */
class AwayBoundary extends Component<{ children: ReactNode }, { error: unknown }> {
  override state: { error: unknown } = { error: undefined };
  static getDerivedStateFromError(error: unknown) {
    return { error };
  }
  override render() {
    if (this.state.error === undefined) return this.props.children;
    return (
      <ErrorMessage error={this.state.error}>
        <Button
          type="button"
          variant="outline"
          size="sm"
          touch
          className="self-start"
          onClick={() => this.setState({ error: undefined })}
        >
          Try again
        </Button>
      </ErrorMessage>
    );
  }
}

function AwayForm({ onDone }: { onDone: () => void }) {
  const id = useId();
  const session = useSession();
  const directory = useDelegateDirectory();
  const projects = useSuspenseQuery(projectList).data.items.filter(
    (p) => !p.archived_at && mayRun(session, "delegate", p.id),
  );
  const mine = (useQuery(delegationList).data?.items ?? []).filter(
    (d) => d.from_actor_id === session.actor.id,
  );
  const people = directory.members
    .filter((m) => m.status === "active" && m.actor_id !== session.actor.id)
    .filter((m) => projects.some((p) => !cannotDelegateTo(m.actor_id, p, directory)))
    .sort((a, b) => a.display_name.localeCompare(b.display_name));
  // The last person the reader delegated to, while they can still decide for them somewhere.
  const last = [...mine]
    .sort((a, b) => b.starts_at.localeCompare(a.starts_at))
    .find((d) => people.some((m) => m.actor_id === d.to_actor_id));
  const one = useWrite("delegate", { invalidates: delegationReads });
  const across = useWrite("delegate-across-projects", { invalidates: delegationReads });
  const round = useRoundKey();
  const form = useForm({
    defaultValues: {
      until: null as Date | null,
      row: "",
      // Never chosen for them: who gets authority is the person's own choice each time (EF-3,
      // the coordinator under the owner's "do as you recommend", review S7); the last delegate is a
      // suggestion, one press away.
      to: "",
    },
    onSubmit: ({ value }) => send(value),
  });
  const values = useStore(form.store, (s) => s.values);
  const covered = values.to
    ? projects.filter((p) => !cannotDelegateTo(values.to, p, directory))
    : projects;
  const left = projects.filter((p) => !covered.includes(p));
  const write = covered.length > 1 ? across : one;
  const { problems, unshown } = useProblems(write.error, [
    ["ends_at", `${id}-until`],
    ["to_actor_id", `${id}-to`],
    ["project_ids", `${id}-to`],
  ]);
  const name = people.find((m) => m.actor_id === values.to)?.display_name;
  function send(value: typeof values) {
    const zone = readerZone();
    const common = {
      to_actor_id: value.to,
      requirement_kinds: [...delegableKinds],
      // Through the last day away, to the midnight that ends it where the reader is.
      ends_at: value.until ? zonedMidnight(nextDay(dayOf(value.until, pinnedZone())), zone) : "",
      time_zone: zone,
    };
    const ids = covered.map((p) => p.id);
    const sent: Promise<unknown> = round.send((key) =>
      ids.length > 1
        ? across.mutateAsync({ project_ids: ids, ...common }, key)
        : one.mutateAsync({ project_id: ids[0] ?? "", ...common }, key).then(() => undefined),
    );
    return sent.then(() => {
      const until = value.until ? longDay(value.until) : "";
      say(`Away until ${until}. ${name ?? "Your delegate"} decides for you.`);
      onDone();
    });
  }
  return (
    <DialogForm
      form={form}
      label="Set yourself away"
      act="Delegate"
      pending={write.isPending}
      error={unshown}
    >
      <Field data-invalid={problems.ends_at ? true : undefined}>
        <FieldLabel htmlFor={`${id}-until`}>Until</FieldLabel>
        <div className="overflow-hidden rounded-lg border">
          <WhenList
            fieldId={`${id}-until`}
            purpose="away"
            days
            options={awayOptions(new Date())}
            describe={through}
            chosen={values.row}
            autoFocus
            onChoose={(until, row) => {
              form.setFieldValue("until", until);
              form.setFieldValue("row", row);
            }}
          />
        </div>
        <p className="min-h-5 text-sm text-muted-foreground" aria-live="polite">
          {values.until ? `Back on ${longDay(new Date(values.until.getTime() + 86_400_000))}.` : ""}
        </p>
        <FieldProblem id={`${id}-until`} problem={problems.ends_at} />
      </Field>
      <form.Field name="to">
        {(field) => (
          <Select
            id={`${id}-to`}
            label="Who decides for you"
            problem={problems.to_actor_id ?? problems.project_ids}
            value={field.state.value}
            onChange={field.handleChange}
            aria-required
            description={
              <AwayScope
                name={name}
                kinds={kindsWords}
                covered={covered}
                left={left}
                onLeave={onDone}
              />
            }
          >
            {selectOptions([
              ["", "Choose a member"],
              ...people.map((m) => [m.actor_id, m.display_name] as const),
            ])}
          </Select>
        )}
      </form.Field>
      <LastTime
        name={people.find((m) => m.actor_id === last?.to_actor_id)?.display_name}
        shown={!values.to}
        onUse={() => last && form.setFieldValue("to", last.to_actor_id)}
      />
    </DialogForm>
  );
}

/**
 * "Last time: Ada Approver · Use": the person last delegated to, offered while the field is empty,
 * as EF-3 offers a value read from before. Its line keeps its height once used, so nothing moves.
 */
function LastTime({
  name,
  shown,
  onUse,
}: {
  name: string | undefined;
  shown: boolean;
  onUse: () => void;
}) {
  if (!name) return null;
  return (
    <p className="-mt-2 flex min-h-11 items-center gap-1 text-sm text-muted-foreground">
      {shown && (
        <>
          Last time: {name} ·
          <Button
            type="button"
            variant="link"
            touch
            className="h-auto px-1"
            onClick={onUse}
            aria-label={`Use ${name}`}
          >
            Use
          </Button>
        </>
      )}
    </p>
  );
}

const and = new Intl.ListFormat("en", { type: "conjunction" });

/** "reviews, approvals, and submissions", as every kind is delegated. */
const kindsWords = and.format(delegableKinds.map((k) => `${k}s`));

/** What the delegate decides, where, and what is left out, with the way to choose finer. */
function AwayScope({
  name,
  kinds,
  covered,
  left,
  onLeave,
}: {
  name: string | undefined;
  kinds: string;
  covered: { name: string }[];
  left: { name: string }[];
  /** The dialog closes as Settings opens. */
  onLeave: () => void;
}) {
  const navigate = useNavigate();
  const where = and.format(covered.map((p) => p.name));
  return (
    <>
      {name
        ? `${name} decides your ${kinds} in ${where}.`
        : `They decide your ${kinds} in ${where}.`}
      {left.length > 0 &&
        ` ${name ?? "They"} cannot decide in ${and.format(left.map((p) => p.name))}, which stays with you.`}{" "}
      <Link
        to="/settings/delegations"
        search={{ open: true }}
        className={textLink}
        onClick={(event) => {
          // The dialog's own history entry goes first, then Settings opens: Back from there
          // returns to the page the reader was on, not to the dialog.
          event.preventDefault();
          const go = () => void navigate({ to: "/settings/delegations", search: { open: true } });
          window.addEventListener("popstate", go, { once: true });
          onLeave();
        }}
      >
        Change what they decide…
      </Link>
    </>
  );
}
