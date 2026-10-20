import type { LegalHold } from "@ofrecord/schemas";
import { type HoldScopeProblem, holdScopeProblems } from "@ofrecord/schemas/hold-scope";
import { Button } from "@ofrecord/ui/components/button";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@ofrecord/ui/components/dialog";
import { useForm } from "@tanstack/react-form";
import { useQueries, useQueryClient, useSuspenseQuery } from "@tanstack/react-query";
import { useId, useRef, useState } from "react";
import { CommandButton } from "@/components/command-button";
import { ErrorMessage } from "@/components/error-message";
import { FieldProblem } from "@/components/field-problem";
import { Check, problemAt, TextareaField, TextField } from "@/components/fields";
import { InlineConfirm } from "@/components/inline-confirm";
import { ListGroup, ListRow } from "@/components/list-rows";
import { ReferencePicker } from "@/components/process/reference-picker";
import { RadioChoice } from "@/components/radio-choice";
import { useListNavigation } from "@/hooks/use-list-navigation";
import { useFocusOn } from "@/lib/focus";
import { formatDate } from "@/lib/format";
import { keys } from "@/lib/keys";
import {
  holdDays,
  holdKindLabels,
  holdScope,
  holdStanding,
  stillProtects,
} from "@/lib/legal-holds";
import {
  holdCaseChoices,
  holdCaseMatches,
  holdMeetingChoices,
  legalHoldList,
  memberList,
  projectList,
  useActorNames,
} from "@/lib/tables";
import { useWrite } from "@/lib/writes";
import { SettingsLayout, useOfflineReason } from "./settings-layout";

const rowId = (id: string) => `hold-${id}`;
const invalidates = [keys.lists("legal-holds")];

/**
 * Legal holds (docs/client-architecture.md, Legal holds; ADR 0018, section 8), for records
 * officers: each hold in a row, what it covers in a sentence and where it stands, with Export and
 * Release while it is in force; Place hold in the header opens the form. Placing, releasing, and
 * exporting are each recorded in the audit log.
 */
export function HoldsPage() {
  const holds = useSuspenseQuery(legalHoldList).data.items;
  const [placing, setPlacing] = useState(false);
  const placeButton = useRef<HTMLButtonElement>(null);
  const focusOn = useFocusOn();
  const { itemProps } = useListNavigation(
    holds.map((h) => h.id),
    (id) => document.getElementById(rowId(id))?.querySelector("button")?.focus(),
    false,
    { primary: true },
  );
  return (
    <SettingsLayout
      section="Legal holds"
      actions={
        <Button ref={placeButton} variant="outline" touch onClick={() => setPlacing(true)}>
          Place hold
        </Button>
      }
    >
      <PlaceHoldDialog
        open={placing}
        onOpenChange={(open) => {
          setPlacing(open);
          if (!open) placeButton.current?.focus();
        }}
        onPlaced={(id) => {
          setPlacing(false);
          focusOn(rowId(id));
        }}
      />
      {holds.length === 0 ? (
        <p className="text-sm text-muted-foreground">
          No legal holds. Place one to stop anything it covers from being deleted.
        </p>
      ) : (
        <ListGroup name="Legal holds" layout="plain">
          {holds.map((h) => (
            <HoldItem key={h.id} hold={h} item={itemProps(h.id)} />
          ))}
        </ListGroup>
      )}
    </SettingsLayout>
  );
}

/** What an export answered, until the reader leaves: its link, valid five minutes. */
type Download = { url: string; items: number };

/** The confirmations a row asks before a destructive act. */
const asks = {
  release: {
    text: "Release this hold? What it covers can be deleted again 30 days from now.",
    action: "Release",
    operation: "release-legal-hold",
  },
  end: {
    text: "End this hold's protection now? What it covered can be deleted at once, by schedule or by a person.",
    action: "End protection",
    operation: "end-hold-protection",
  },
} as const;
type Ask = keyof typeof asks;

const ghost = {
  variant: "ghost",
  size: "xs",
  touch: true,
  className: "text-muted-foreground",
} as const;

/**
 * One hold: its name and kind, what it covers and its days, where it stands, and its last export.
 * In force it offers Export and Release; released, Reactivate, and End protection while it still
 * protects. Release and End protection ask first.
 */
function HoldItem({
  hold,
  item,
}: {
  hold: LegalHold;
  item: ReturnType<ReturnType<typeof useListNavigation>["itemProps"]>;
}) {
  const nameOf = useActorNames();
  const [asking, setAsking] = useState<Ask | null>(null);
  const [download, setDownload] = useState<Download | null>(null);
  const inForce = hold.state === "in_force";
  const [last] = hold.exports;
  return (
    <ListRow
      layout="plain"
      render={<li />}
      id={rowId(hold.id)}
      {...item}
      className="flex-col items-start gap-1"
    >
      <div className="flex w-full flex-wrap items-center gap-x-3 gap-y-1">
        <span className={`min-w-0 flex-1 text-pretty ${inForce ? "" : "text-muted-foreground"}`}>
          <span className="font-medium">{hold.name}</span>
          <span className="text-muted-foreground"> · {holdKindLabels[hold.kind]}</span>
        </span>
        {inForce ? (
          <InForceActions hold={hold} asking={asking} onAsk={setAsking} onExported={setDownload} />
        ) : (
          <ReleasedActions hold={hold} asking={asking} onAsk={setAsking} />
        )}
      </div>
      <p className="text-sm text-muted-foreground">
        {[holdScope(hold), holdDays(hold), holdStanding(hold)].filter(Boolean).join(" · ")}
      </p>
      <p className="text-sm text-muted-foreground">
        Placed by {nameOf(hold.placed_by_actor_id) ?? "Unknown"} on {formatDate(hold.placed_at)}
        {last &&
          `. Exported by ${nameOf(last.exported_by_actor_id) ?? "Unknown"} on ${formatDate(last.exported_at)}`}
      </p>
      {download && (
        <p className="text-sm">
          <a href={download.url} className="underline underline-offset-4">
            Download the export
          </a>
          <span className="text-muted-foreground">
            {" "}
            · {download.items} {download.items === 1 ? "item" : "items"}. The link works for five
            minutes.
          </span>
        </p>
      )}
      {asking && <AskFirst hold={hold} ask={asking} onDone={() => setAsking(null)} />}
    </ListRow>
  );
}

/** Export and Release, for a hold in force. */
function InForceActions({
  hold,
  asking,
  onAsk,
  onExported,
}: {
  hold: LegalHold;
  asking: Ask | null;
  onAsk: (ask: Ask) => void;
  onExported: (download: Download) => void;
}) {
  const offline = useOfflineReason();
  const exporting = useWrite("export-held-material", { invalidates });
  return (
    <>
      <CommandButton
        {...ghost}
        aria-label={`Export what ${hold.name} covers`}
        aria-describedby={offline}
        pending={exporting.isPending}
        onClick={() =>
          exporting
            .mutateAsync({ legal_hold_id: hold.id })
            .then((e) =>
              onExported({
                url: e.download_url,
                items: Object.values(e.counts).reduce((a, b) => a + b, 0),
              }),
            )
            .catch(() => {})
        }
      >
        Export
      </CommandButton>
      <Button
        {...ghost}
        aria-label={`Release ${hold.name}`}
        aria-expanded={asking === "release"}
        onClick={() => onAsk("release")}
      >
        Release
      </Button>
      {exporting.error && <ErrorMessage error={exporting.error} />}
    </>
  );
}

/** Reactivate, at once, and End protection, which asks first, while the hold still protects. */
function ReleasedActions({
  hold,
  asking,
  onAsk,
}: {
  hold: LegalHold;
  asking: Ask | null;
  onAsk: (ask: Ask) => void;
}) {
  const offline = useOfflineReason();
  const focusOn = useFocusOn();
  const reactivate = useWrite("reactivate-legal-hold", { invalidates });
  return (
    <>
      <CommandButton
        {...ghost}
        aria-label={`Reactivate ${hold.name}`}
        aria-describedby={offline}
        pending={reactivate.isPending}
        onClick={() =>
          reactivate
            .mutateAsync({ legal_hold_id: hold.id })
            .then(() => focusOn(rowId(hold.id)))
            .catch(() => {})
        }
      >
        Reactivate
      </CommandButton>
      {stillProtects(hold) && (
        <Button
          {...ghost}
          aria-label={`End the protection of ${hold.name} now`}
          aria-expanded={asking === "end"}
          onClick={() => onAsk("end")}
        >
          End protection
        </Button>
      )}
      {reactivate.error && <ErrorMessage error={reactivate.error} />}
    </>
  );
}

/** Release or End protection, confirmed in place, the row keeping focus after. */
function AskFirst({ hold, ask, onDone }: { hold: LegalHold; ask: Ask; onDone: () => void }) {
  const offline = useOfflineReason();
  const focusOn = useFocusOn();
  const { text, action, operation } = asks[ask];
  const write = useWrite(operation, { invalidates });
  return (
    <InlineConfirm
      text={text}
      action={action}
      pending={write.isPending}
      error={write.error}
      describedBy={offline}
      onConfirm={() =>
        write
          .mutateAsync({ legal_hold_id: hold.id })
          .then(() => {
            onDone();
            focusOn(rowId(hold.id));
          })
          .catch(() => {})
      }
      onCancel={onDone}
    />
  );
}

const kinds = Object.keys(holdKindLabels) as LegalHold["kind"][];

type Option = { value: string; label: string; group?: string };

/** The options of both, each once. */
const union = (a: Option[], b: Option[]) => [
  ...a,
  ...b.filter((o) => !a.some((x) => x.value === o.value)),
];
const addIds = (ids: string[], more: string[]) => [...new Set([...ids, ...more])];

type Project = { id: string; name: string };
type CaseChoice = { id: string; number: number; title: string | null };
type MeetingChoice = { id: string; title: string; starts_at: string };

/**
 * A case as a hold's chip names it: with its Project's name where there are several, since case
 * numbers repeat across Projects, as Linear leads an issue's number with its team's key.
 */
const caseOption = (p: Project, several: boolean) => (c: CaseChoice) => ({
  value: c.id,
  label: `Case ${c.number}${several ? ` in ${p.name}` : ""}${c.title ? `: ${c.title}` : ""}`,
  group: p.name,
});
const meetingOption = (p: Project) => (m: MeetingChoice) => ({
  value: m.id,
  label: `${m.title}, ${formatDate(m.starts_at)}`,
  group: p.name,
});

/** Each Project's newest cases and meetings, grouped by Project, to choose what a hold covers. */
function useChoices() {
  const projects = useSuspenseQuery(projectList).data.items;
  const several = projects.length > 1;
  const cases = useQueries({ queries: projects.map((p) => holdCaseChoices(p.id)) });
  const meetings = useQueries({ queries: projects.map((p) => holdMeetingChoices(p.id)) });
  return {
    projects,
    cases: projects.flatMap((p, i) => (cases[i]?.data?.items ?? []).map(caseOption(p, several))),
    meetings: projects.flatMap((p, i) => (meetings[i]?.data?.items ?? []).map(meetingOption(p))),
  };
}

/**
 * Holding by words, as a records request names words, not cases (Purview and Vault scope a hold
 * by a query): the cases and meetings whose titles hold every word, in every Project the reader
 * reads, are added to the hold's choices, which the reader then sees and may trim. The hold names
 * what matched when it is placed (DECISIONS.md, holds by words).
 */
function FindByWords({
  projects,
  several,
  onFound,
}: {
  projects: Project[];
  several: boolean;
  onFound: (found: { cases: Option[]; meetings: Option[] }) => void;
}) {
  const id = useId();
  const queryClient = useQueryClient();
  const [words, setWords] = useState("");
  const [said, setSaid] = useState<string | null>(null);
  const find = async () => {
    const q = words.trim();
    if (!q) return;
    const read = await Promise.all(
      projects.map(async (p) => ({
        cases: (await queryClient.fetchQuery(holdCaseMatches(p.id, q))).items.map(
          caseOption(p, several),
        ),
        meetings: (await queryClient.fetchQuery(holdMeetingChoices(p.id, q))).items.map(
          meetingOption(p),
        ),
      })),
    );
    const found = {
      cases: read.flatMap((r) => r.cases),
      meetings: read.flatMap((r) => r.meetings),
    };
    onFound(found);
    setSaid(foundWords(found.cases.length, found.meetings.length, q));
  };
  return (
    <div className="flex flex-col gap-1">
      <div className="flex items-end gap-2">
        <TextField
          id={`${id}-words`}
          label="Find by words"
          problem={undefined}
          className="flex-1"
          value={words}
          onChange={(e) => setWords(e.target.value)}
          onKeyDown={(e) => {
            if (e.key !== "Enter") return;
            e.preventDefault();
            void find();
          }}
        />
        <Button type="button" variant="outline" touch onClick={() => void find()}>
          Add matches
        </Button>
      </div>
      {said && (
        <p role="status" className="text-sm text-muted-foreground">
          {said}
        </p>
      )}
    </div>
  );
}

const plural = (n: number, one: string, many: string) => `${n} ${n === 1 ? one : many}`;
const foundWords = (cases: number, meetings: number, q: string) =>
  cases + meetings === 0
    ? `Nothing has a title with ${q}.`
    : `Added ${plural(cases, "case", "cases")} and ${plural(meetings, "meeting", "meetings")} with ${q} in the title.`;

/**
 * Places a hold: its name, whether it is for litigation or a records request, why, and what it
 * covers: cases, meetings, people (custodians), or what has words in its title, and the days of
 * their material, either end open. What it must name is checked here before it is sent, by the
 * API's rule; anything else the server names shows at its field.
 */
function PlaceHoldDialog({
  open,
  onOpenChange,
  onPlaced,
}: {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  onPlaced: (id: string) => void;
}) {
  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent className="max-h-svh overflow-y-auto sm:max-w-lg">
        <DialogHeader>
          <DialogTitle>Place hold</DialogTitle>
          <DialogDescription>
            Nothing the hold covers can be deleted until it is released. Private notes it covers are
            read only when a records officer exports them.
          </DialogDescription>
        </DialogHeader>
        {open && <PlaceHoldForm onPlaced={onPlaced} />}
      </DialogContent>
    </Dialog>
  );
}

function PlaceHoldForm({ onPlaced }: { onPlaced: (id: string) => void }) {
  const id = useId();
  const offline = useOfflineReason();
  const choices = useChoices();
  const [found, setFound] = useState<{ cases: Option[]; meetings: Option[] }>({
    cases: [],
    meetings: [],
  });
  const caseOptions = union(choices.cases, found.cases);
  const meetingOptions = union(choices.meetings, found.meetings);
  const [checked, setChecked] = useState<HoldScopeProblem[]>([]);
  const people = useSuspenseQuery(memberList)
    .data.items.map((m) => ({ value: m.actor_id, label: m.display_name }))
    .sort((a, b) => a.label.localeCompare(b.label));
  const place = useWrite("place-legal-hold", { invalidates });
  const wholeConfirmed = useRef(false);
  const form = useForm({
    defaultValues: {
      name: "",
      kind: "litigation" as LegalHold["kind"],
      reason: "",
      whole_organization: false,
      case_ids: [] as string[],
      meeting_ids: [] as string[],
      custodian_actor_ids: [] as string[],
      starts_on: "",
      ends_on: "",
    },
    onSubmit: async ({ value }) => {
      // What the hold must name is checked here first, by the API's own rule (`holdScopeProblems`).
      const problems = holdScopeProblems(value);
      setChecked(problems);
      if (problems.length > 0) return;
      // Holding everything is asked first, naming what it holds (DECISIONS.md, whole-Organization hold).
      if (value.whole_organization && !wholeConfirmed.current) {
        setAskingWhole(true);
        return;
      }
      const whole = value.whole_organization;
      const placed = await place.mutateAsync({
        ...value,
        case_ids: whole ? [] : value.case_ids,
        meeting_ids: whole ? [] : value.meeting_ids,
        custodian_actor_ids: whole ? [] : value.custodian_actor_ids,
        starts_on: value.starts_on || null,
        ends_on: value.ends_on || null,
      });
      onPlaced(placed.id);
    },
  });
  const [askingWhole, setAskingWhole] = useState(false);
  const problem = (path: string) =>
    checked.find((p) => p.path === path)?.message ?? problemAt(place.error, path);
  const shown = [
    "name",
    "reason",
    "whole_organization",
    "case_ids",
    "meeting_ids",
    "custodian_actor_ids",
    "starts_on",
    "ends_on",
  ];
  const unshown = place.error && !shown.some((p) => problem(p)) ? place.error : null;
  return (
    <div className="flex flex-col gap-4">
      <form
        noValidate
        className="flex flex-col gap-3"
        onSubmit={(event) => {
          event.preventDefault();
          void form.handleSubmit().catch(() => {});
        }}
      >
        <form.Field name="name">
          {(field) => (
            <TextField
              id={`${id}-name`}
              label="Name"
              aria-required
              autoFocus
              value={field.state.value}
              onChange={(e) => field.handleChange(e.target.value)}
              problem={problem("name")}
            />
          )}
        </form.Field>
        <form.Field name="kind">
          {(field) => (
            <fieldset className="flex flex-col gap-1 md:flex-row md:gap-4">
              <legend className="mb-1 text-sm font-medium">For</legend>
              {kinds.map((k) => (
                <RadioChoice
                  key={k}
                  id={`${id}-${k}`}
                  name={`${id}-kind`}
                  label={k === "litigation" ? "Litigation or an audit" : "A records request"}
                  checked={field.state.value === k}
                  onChange={() => field.handleChange(k)}
                />
              ))}
            </fieldset>
          )}
        </form.Field>
        <form.Field name="reason">
          {(field) => (
            <TextareaField
              id={`${id}-reason`}
              label="Reason"
              aria-required
              rows={2}
              value={field.state.value}
              onChange={(e) => field.handleChange(e.target.value)}
              problem={problem("reason")}
            />
          )}
        </form.Field>
        <form.Field name="whole_organization">
          {(field) => (
            <div className="flex flex-col gap-1">
              <Check
                id={`${id}-whole`}
                label="The whole organization"
                checked={field.state.value}
                onChange={(on) => {
                  field.handleChange(on);
                  setAskingWhole(false);
                }}
              />
              <FieldProblem id={`${id}-whole`} problem={problem("whole_organization")} />
            </div>
          )}
        </form.Field>
        <form.Subscribe selector={(s) => s.values.whole_organization}>
          {(whole) =>
            !whole && (
              <>
                <form.Field name="case_ids">
                  {(field) => (
                    <ReferencePicker
                      id={`${id}-cases`}
                      label="Cases"
                      options={caseOptions}
                      value={field.state.value}
                      onChange={field.handleChange}
                      problem={problem("case_ids")}
                    />
                  )}
                </form.Field>
                <form.Field name="meeting_ids">
                  {(field) => (
                    <ReferencePicker
                      id={`${id}-meetings`}
                      label="Meetings"
                      options={meetingOptions}
                      value={field.state.value}
                      onChange={field.handleChange}
                      problem={problem("meeting_ids")}
                    />
                  )}
                </form.Field>
                <FindByWords
                  projects={choices.projects}
                  several={choices.projects.length > 1}
                  onFound={(more) => {
                    setFound((was) => ({
                      cases: union(was.cases, more.cases),
                      meetings: union(was.meetings, more.meetings),
                    }));
                    form.setFieldValue("case_ids", (ids) =>
                      addIds(
                        ids,
                        more.cases.map((o) => o.value),
                      ),
                    );
                    form.setFieldValue("meeting_ids", (ids) =>
                      addIds(
                        ids,
                        more.meetings.map((o) => o.value),
                      ),
                    );
                  }}
                />
                <form.Field name="custodian_actor_ids">
                  {(field) => (
                    <ReferencePicker
                      id={`${id}-people`}
                      label="People"
                      options={people}
                      value={field.state.value}
                      onChange={field.handleChange}
                      problem={problem("custodian_actor_ids")}
                    />
                  )}
                </form.Field>
              </>
            )
          }
        </form.Subscribe>
        <div className="flex flex-col gap-3 md:flex-row">
          <form.Field name="starts_on">
            {(field) => (
              <TextField
                id={`${id}-from`}
                label="Material from"
                type="date"
                value={field.state.value}
                onChange={(e) => field.handleChange(e.target.value)}
                problem={problem("starts_on")}
              />
            )}
          </form.Field>
          <form.Field name="ends_on">
            {(field) => (
              <TextField
                id={`${id}-to`}
                label="Material until"
                type="date"
                value={field.state.value}
                onChange={(e) => field.handleChange(e.target.value)}
                problem={problem("ends_on")}
              />
            )}
          </form.Field>
        </div>
        {unshown && <ErrorMessage error={unshown} />}
        {askingWhole && (
          <InlineConfirm
            text="This holds everything in the organization: every case, meeting, transcript, page, and linked item, and every person's private notes and unsent words."
            action="Hold everything"
            pending={place.isPending}
            describedBy={offline}
            onConfirm={() => {
              wholeConfirmed.current = true;
              void form.handleSubmit().catch(() => {});
            }}
            onCancel={() => setAskingWhole(false)}
          />
        )}
        <DialogFooter>
          <form.Subscribe selector={(s) => s.isSubmitting}>
            {(submitting) => (
              <CommandButton type="submit" touch pending={submitting} aria-describedby={offline}>
                Place hold
              </CommandButton>
            )}
          </form.Subscribe>
        </DialogFooter>
      </form>
    </div>
  );
}
