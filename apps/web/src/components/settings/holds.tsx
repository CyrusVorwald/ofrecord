import type { LegalHold } from "@ofrecord/schemas";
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
import { useQueries, useSuspenseQuery } from "@tanstack/react-query";
import { useId, useRef, useState } from "react";
import { CommandButton } from "@/components/command-button";
import { ErrorMessage } from "@/components/error-message";
import { problemAt, TextareaField, TextField } from "@/components/fields";
import { InlineConfirm } from "@/components/inline-confirm";
import { ListGroup, ListRow } from "@/components/list-rows";
import { ReferencePicker } from "@/components/process/reference-picker";
import { RadioChoice } from "@/components/radio-choice";
import { useListNavigation } from "@/hooks/use-list-navigation";
import { useFocusOn } from "@/lib/focus";
import { formatDate } from "@/lib/format";
import { keys } from "@/lib/keys";
import { holdDays, holdKindLabels, holdScope, holdStanding } from "@/lib/legal-holds";
import {
  holdCaseChoices,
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

/**
 * One hold: its name and kind, what it covers and its days, where it stands, and its last export.
 * Export and Release show while it is in force; Release asks first, naming the 30 days.
 */
function HoldItem({
  hold,
  item,
}: {
  hold: LegalHold;
  item: ReturnType<ReturnType<typeof useListNavigation>["itemProps"]>;
}) {
  const offline = useOfflineReason();
  const nameOf = useActorNames();
  const focusOn = useFocusOn();
  const release = useWrite("release-legal-hold", { invalidates });
  const exporting = useWrite("export-held-material", { invalidates });
  const [confirming, setConfirming] = useState(false);
  const [download, setDownload] = useState<Download | null>(null);
  const inForce = hold.state === "in_force";
  const days = holdDays(hold);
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
        {inForce && (
          <>
            <CommandButton
              variant="ghost"
              size="xs"
              touch
              className="text-muted-foreground"
              aria-label={`Export what ${hold.name} covers`}
              aria-describedby={offline}
              pending={exporting.isPending}
              onClick={() =>
                exporting
                  .mutateAsync({ legal_hold_id: hold.id })
                  .then((e) =>
                    setDownload({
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
              variant="ghost"
              size="xs"
              touch
              className="text-muted-foreground"
              aria-label={`Release ${hold.name}`}
              aria-expanded={confirming}
              onClick={() => setConfirming(true)}
            >
              Release
            </Button>
          </>
        )}
      </div>
      <p className="text-sm text-muted-foreground">
        {[holdScope(hold), days, holdStanding(hold)].filter(Boolean).join(" · ")}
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
      {exporting.error && <ErrorMessage error={exporting.error} />}
      {confirming && (
        <InlineConfirm
          text="Release this hold? What it covers can be deleted again 30 days from now."
          action="Release"
          pending={release.isPending}
          error={release.error}
          describedBy={offline}
          onConfirm={() =>
            release
              .mutateAsync({ legal_hold_id: hold.id })
              .then(() => {
                setConfirming(false);
                focusOn(rowId(hold.id));
              })
              .catch(() => {})
          }
          onCancel={() => setConfirming(false)}
        />
      )}
    </ListRow>
  );
}

const kinds = Object.keys(holdKindLabels) as LegalHold["kind"][];

/** Each Project's newest cases, grouped by Project, to choose what a hold covers. */
function useCaseOptions() {
  const projects = useSuspenseQuery(projectList).data.items;
  const read = useQueries({ queries: projects.map((p) => holdCaseChoices(p.id)) });
  return projects.flatMap((p, i) =>
    (read[i]?.data?.items ?? []).map((c) => ({
      value: c.id,
      label: `Case ${c.number}${c.title ? `: ${c.title}` : ""}`,
      group: p.name,
    })),
  );
}

/**
 * Places a hold: its name, whether it is for litigation or a records request, why, and what it
 * covers: cases, people (custodians), and the days of their material, either end open. The server
 * checks everything; a problem it names shows at its field.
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
      <DialogContent className="sm:max-w-lg">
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
  const caseOptions = useCaseOptions();
  const people = useSuspenseQuery(memberList)
    .data.items.map((m) => ({ value: m.actor_id, label: m.display_name }))
    .sort((a, b) => a.label.localeCompare(b.label));
  const place = useWrite("place-legal-hold", { invalidates });
  const form = useForm({
    defaultValues: {
      name: "",
      kind: "litigation" as LegalHold["kind"],
      reason: "",
      case_ids: [] as string[],
      custodian_actor_ids: [] as string[],
      starts_on: "",
      ends_on: "",
    },
    onSubmit: async ({ value }) => {
      const placed = await place.mutateAsync({
        ...value,
        starts_on: value.starts_on || null,
        ends_on: value.ends_on || null,
      });
      onPlaced(placed.id);
    },
  });
  const problem = (path: string) => problemAt(place.error, path);
  const shown = ["name", "reason", "case_ids", "custodian_actor_ids", "starts_on", "ends_on"];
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
