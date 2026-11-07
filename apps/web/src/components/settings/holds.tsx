import type { LegalHold } from "@ofrecord/schemas";
import { holdScopeProblems } from "@ofrecord/schemas/hold-scope";
import { Button } from "@ofrecord/ui/components/button";
import { useForm } from "@tanstack/react-form";
import { useQuery, useSuspenseQuery } from "@tanstack/react-query";
import { type ReactElement, useId, useRef, useState } from "react";
import { ChipPicker } from "@/components/chip-picker";
import { CommandButton } from "@/components/command-button";
import { ConfirmDialog } from "@/components/confirm-dialog";
import { ErrorMessage } from "@/components/error-message";
import { FieldProblem } from "@/components/field-problem";
import { Check, TextareaField, TextField, useProblems } from "@/components/fields";
import { DialogForm, FormDialog } from "@/components/form-dialog";
import { ListGroup, ListRow } from "@/components/list-rows";
import { RadioChoice } from "@/components/radio-choice";
import { openMenu, RowMenu } from "@/components/row-menu";
import { useListNavigation } from "@/hooks/use-list-navigation";
import type { Output } from "@/lib/api";
import { useFocusOn } from "@/lib/focus";
import { counted, formatDate } from "@/lib/format";
import { keys } from "@/lib/keys";
import type { FinalFocus } from "@/lib/layer-focus";
import {
  holdDays,
  holdKindLabels,
  holdScope,
  holdStanding,
  stillProtects,
} from "@/lib/legal-holds";
import { byName } from "@/lib/order";
import { holdChoices, legalHoldList, memberList, projectList, useActorNames } from "@/lib/tables";
import { useWrite } from "@/lib/writes";
import {
  SECTION_ACTION_KEY,
  SettingsLayout,
  useAskedToOpen,
  useOfflineReason,
  useSectionAction,
} from "./settings-layout";

const rowId = (id: string) => `hold-${id}`;
const invalidates = [keys.lists("legal-holds")];

/**
 * Legal holds (docs/client/settings.md, Legal holds; ADR 0018, section 8), for records
 * officers: each hold in a row, what it covers in a sentence and where it stands, with Export and
 * Release while it is in force; Place hold in the header opens the form. Placing, releasing, and
 * exporting are each recorded in the audit log.
 */
export function HoldsPage() {
  const holds = useSuspenseQuery(legalHoldList).data.items;
  const [placing, setPlacing] = useAskedToOpen(true);
  useSectionAction("Legal holds", true, () => setPlacing(true));
  const placeButton = useRef<HTMLButtonElement>(null);
  const focusOn = useFocusOn();
  const { itemProps } = useListNavigation(
    holds.map((h) => h.id),
    // Enter opens the row's menu, never its first control (wave 7, SET-X1).
    (id) => openMenu(document.getElementById(`${rowId(id)}-menu`)),
    false,
    { primary: true },
  );
  return (
    <SettingsLayout
      section="Legal holds"
      actions={
        <Button
          ref={placeButton}
          variant="outline"
          touch
          aria-keyshortcuts={SECTION_ACTION_KEY.aria}
          onClick={() => setPlacing(true)}
        >
          Place hold
        </Button>
      }
    >
      <PlaceHoldDialog
        open={placing}
        onOpenChange={setPlacing}
        // Opened by the section's key too: focus goes to Place hold, or to the hold placed.
        finalFocus={placeButton}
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
    title: (name: string) => `Release ${name}?`,
    text: "What it covers can be deleted again 30 days from now.",
    action: "Release",
    operation: "release-legal-hold",
  },
  end: {
    title: (name: string) => `End the protection of ${name} now?`,
    text: "What it covered can be deleted at once, by schedule or by a person.",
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
  // The row's menu presses the row's own controls, so each act keeps its one path (SET-X1).
  const press = (act: string) => () => document.getElementById(`${rowId(hold.id)}-${act}`)?.click();
  const actions = (
    inForce
      ? [
          { id: "export", label: "Export", kind: "soft" as const },
          { id: "release", label: "Release", kind: "focus" as const, destructive: true },
        ]
      : [
          { id: "reactivate", label: "Reactivate", kind: "soft" as const },
          ...(stillProtects(hold)
            ? [{ id: "end", label: "End protection", kind: "focus" as const, destructive: true }]
            : []),
        ]
  ).map((a) => ({ ...a, scope: "row" as const, run: press(a.id) }));
  return (
    <RowMenu
      label={hold.name}
      actions={actions}
      render={<li id={`${rowId(hold.id)}-menu`} className="flex flex-col" />}
    >
      <ListRow layout="plain" id={rowId(hold.id)} {...item} className="flex-col items-start gap-1">
        <div className="flex w-full flex-wrap items-center gap-x-3 gap-y-1">
          <span className={`min-w-0 flex-1 text-pretty ${inForce ? "" : "text-muted-foreground"}`}>
            <span className="font-medium">{hold.name}</span>
            <span className="text-muted-foreground"> · {holdKindLabels[hold.kind]}</span>
          </span>
          {inForce ? (
            <InForceActions
              hold={hold}
              asking={asking}
              onAsk={setAsking}
              onExported={setDownload}
            />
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
              · {counted(download.items, "item")}. The link works for five minutes.
            </span>
          </p>
        )}
      </ListRow>
    </RowMenu>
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
  onAsk: (ask: Ask | null) => void;
  onExported: (download: Download) => void;
}) {
  const offline = useOfflineReason();
  const exporting = useWrite("export-held-material", { invalidates });
  return (
    <>
      <CommandButton
        {...ghost}
        id={`${rowId(hold.id)}-export`}
        aria-label={`Export what ${hold.name} covers`}
        aria-describedby={offline}
        write={exporting}
        showError={false}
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
      <AskFirst
        hold={hold}
        ask="release"
        open={asking === "release"}
        onAsk={onAsk}
        trigger={
          <Button {...ghost} id={`${rowId(hold.id)}-release`} aria-label={`Release ${hold.name}`}>
            Release
          </Button>
        }
      />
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
  onAsk: (ask: Ask | null) => void;
}) {
  const offline = useOfflineReason();
  const focusOn = useFocusOn();
  const reactivate = useWrite("reactivate-legal-hold", { invalidates });
  return (
    <>
      <CommandButton
        {...ghost}
        id={`${rowId(hold.id)}-reactivate`}
        aria-label={`Reactivate ${hold.name}`}
        aria-describedby={offline}
        write={reactivate}
        showError={false}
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
        <AskFirst
          hold={hold}
          ask="end"
          open={asking === "end"}
          onAsk={onAsk}
          trigger={
            <Button
              {...ghost}
              id={`${rowId(hold.id)}-end`}
              aria-label={`End the protection of ${hold.name} now`}
            >
              End protection
            </Button>
          }
        />
      )}
      {reactivate.error && <ErrorMessage error={reactivate.error} />}
    </>
  );
}

/**
 * Release or End protection, asked first in a dialog over the list with what it means; done, the
 * row has focus, since the control that asked is gone.
 */
function AskFirst({
  hold,
  ask,
  open,
  onAsk,
  trigger,
}: {
  hold: LegalHold;
  ask: Ask;
  open: boolean;
  onAsk: (ask: Ask | null) => void;
  trigger: ReactElement;
}) {
  const offline = useOfflineReason();
  const focusOn = useFocusOn();
  const { title, text, action, operation } = asks[ask];
  const write = useWrite(operation, { invalidates });
  return (
    <ConfirmDialog
      open={open}
      trigger={trigger}
      onOpen={() => onAsk(ask)}
      title={title(hold.name)}
      text={text}
      action={action}
      pending={write.isPending}
      error={write.error}
      describedBy={offline}
      onConfirm={() =>
        write
          .mutateAsync({ legal_hold_id: hold.id })
          .then(() => {
            onAsk(null);
            focusOn(rowId(hold.id));
          })
          .catch(() => {})
      }
      onCancel={() => {
        write.reset();
        onAsk(null);
      }}
    />
  );
}

const kinds = Object.keys(holdKindLabels) as LegalHold["kind"][];

type Project = { id: string; name: string };
type Choices = Output<"list-hold-choices">;

/**
 * A case as a hold's chip names it: with its Project's name where there are several, since case
 * numbers repeat across Projects, as Linear leads an issue's number with its team's key.
 */
const caseOption = (p: Project, several: boolean) => (c: Choices["cases"][number]) => ({
  value: c.id,
  label: `Case ${c.number}${several ? ` in ${p.name}` : ""}${c.title ? `: ${c.title}` : ""}`,
  group: p.name,
});
const meetingOption = (p: Project) => (m: Choices["meetings"][number]) => ({
  value: m.id,
  label: `${m.title}, ${formatDate(m.starts_at)}`,
  group: p.name,
});

/**
 * Each Project's newest cases and meetings, grouped by Project, to choose what a hold covers, in
 * one read while the dialog is open: two reads for every Project queued the dialog's own write
 * behind them.
 */
function useChoices(open: boolean) {
  const projects = useSuspenseQuery(projectList).data.items;
  const several = projects.length > 1;
  const choices = useQuery({ ...holdChoices, enabled: open }).data;
  const of = <T extends { project_id: string }>(rows: T[] | undefined, p: Project) =>
    (rows ?? []).filter((r) => r.project_id === p.id);
  return {
    projects,
    cases: projects.flatMap((p) => of(choices?.cases, p).map(caseOption(p, several))),
    meetings: projects.flatMap((p) => of(choices?.meetings, p).map(meetingOption(p))),
  };
}

/**
 * Places a hold: its name, whether it is for litigation or a records request, why, and what it
 * covers: cases, meetings, people (custodians), and words the material must hold, a standing
 * query, and the days of their material, either end open. It is checked by its contract before it
 * is sent, as every form is, each problem at its field until it changes; holding the whole
 * organization is asked first once what it must name passes the API's rule.
 */
function PlaceHoldDialog({
  open,
  onOpenChange,
  onPlaced,
  finalFocus,
}: {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  onPlaced: (id: string) => void;
  finalFocus: FinalFocus;
}) {
  return (
    <FormDialog
      open={open}
      onOpenChange={onOpenChange}
      title="Place hold"
      description="Nothing the hold covers can be deleted until it is released. Private notes it covers are read only when a records officer exports them."
      finalFocus={finalFocus}
    >
      <PlaceHoldForm open={open} onPlaced={onPlaced} />
    </FormDialog>
  );
}

function PlaceHoldForm({ open, onPlaced }: { open: boolean; onPlaced: (id: string) => void }) {
  const id = useId();
  const offline = useOfflineReason();
  const choices = useChoices(open);
  const caseOptions = choices.cases;
  const meetingOptions = choices.meetings;
  const people = (useQuery({ ...memberList, enabled: open }).data?.items ?? [])
    .map((m) => ({ value: m.actor_id, label: m.display_name }))
    .sort((a, b) => byName(a.label, b.label));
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
      search_terms: "",
      starts_on: "",
      ends_on: "",
    },
    onSubmit: async ({ value }) => {
      // What is sent: a hold on the whole organization names no case, meeting, or person, even
      // those chosen before it was ticked.
      const whole = value.whole_organization;
      const sending = {
        ...value,
        case_ids: whole ? [] : value.case_ids,
        meeting_ids: whole ? [] : value.meeting_ids,
        custodian_actor_ids: whole ? [] : value.custodian_actor_ids,
      };
      // Holding everything is asked first, naming what it holds (DECISIONS.md, whole-Organization
      // hold), once what is sent passes the API's own rule (`holdScopeProblems`); else the send's
      // own check says what to fix, at each field, as every form's does.
      if (whole && !wholeConfirmed.current && holdScopeProblems(sending).length === 0) {
        setAskingWhole(true);
        return;
      }
      const placed = await place.mutateAsync({
        ...sending,
        search_terms: value.search_terms.trim() || undefined,
        starts_on: value.starts_on || null,
        ends_on: value.ends_on || null,
      });
      discard();
      onPlaced(placed.id);
    },
  });
  // Placed or cancelled, the form starts afresh; Escape keeps what was typed.
  const discard = () => {
    form.reset();
    place.reset();
    setAskingWhole(false);
    wholeConfirmed.current = false;
  };
  const [askingWhole, setAskingWhole] = useState(false);
  const { problems, unshown } = useProblems(place.error, [
    ["name", `${id}-name`],
    ["reason", `${id}-reason`],
    ["whole_organization", `${id}-whole`],
    ["case_ids", `${id}-cases`],
    ["meeting_ids", `${id}-meetings`],
    ["custodian_actor_ids", `${id}-people`],
    ["search_terms", `${id}-words`],
    ["starts_on", `${id}-from`],
    ["ends_on", `${id}-to`],
  ]);
  const problem = (path: string) => problems[path];
  return (
    <DialogForm
      form={{ handleSubmit: form.handleSubmit, reset: discard }}
      label="Place hold"
      act="Place hold"
      pending={place.isPending}
      error={unshown}
      actProps={{ "aria-describedby": offline }}
    >
      <form.Field name="name">
        {(field) => (
          <TextField
            id={`${id}-name`}
            label="Name"
            aria-required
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
                  <ChipPicker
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
                  <ChipPicker
                    id={`${id}-meetings`}
                    label="Meetings"
                    options={meetingOptions}
                    value={field.state.value}
                    onChange={field.handleChange}
                    problem={problem("meeting_ids")}
                  />
                )}
              </form.Field>
              <form.Field name="custodian_actor_ids">
                {(field) => (
                  <ChipPicker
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
      <form.Field name="search_terms">
        {(field) => (
          <TextField
            id={`${id}-words`}
            label="Words"
            description="Hold what holds these words, written now or later, within what is chosen above or across the organization."
            placeholder="zebra crossing -draft"
            value={field.state.value}
            onChange={(e) => field.handleChange(e.target.value)}
            problem={problem("search_terms")}
          />
        )}
      </form.Field>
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
      {/* Over the Place hold dialog: Escape closes this question alone. */}
      <ConfirmDialog
        open={askingWhole}
        title="Hold everything in the organization?"
        text="This holds every case, meeting, transcript, page, and linked item, and every person's private notes and what they have typed but not sent."
        action="Hold everything"
        pending={place.isPending}
        error={place.error}
        describedBy={offline}
        onConfirm={() => {
          wholeConfirmed.current = true;
          void form.handleSubmit().catch(() => {});
        }}
        onCancel={() => setAskingWhole(false)}
      />
    </DialogForm>
  );
}
