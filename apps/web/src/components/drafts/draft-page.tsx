import { Button } from "@ofrecord/ui/components/button";
import { Checkbox } from "@ofrecord/ui/components/checkbox";
import { Textarea } from "@ofrecord/ui/components/textarea";
import { useQueryClient, useSuspenseQuery } from "@tanstack/react-query";
import { Link, useNavigate } from "@tanstack/react-router";
import { SparklesIcon } from "lucide-react";
import { useId, useState } from "react";
import { CommandButton } from "@/components/command-button";
import { ErrorMessage } from "@/components/error-message";
import { Section } from "@/components/section";
import { PageHeader, PageHeading } from "@/components/shell/page-header";
import { textLink } from "@/components/tab-link";
import {
  type DraftDetail,
  draftLabel,
  draftOptions,
  editedInput,
  type Provenance,
  respan,
  STALE_LINE,
  sendLabel,
  shown,
  whyLines,
} from "@/lib/act-drafts";
import { keys } from "@/lib/keys";
import { useWrite } from "@/lib/writes";

const HEADING = "draft-heading";
type Field = DraftDetail["fields"][number];

/**
 * A Draft as the act's own page, prefilled (ADR 0013, sections 4 and 5; docs/client-architecture.md,
 * Drafts): what it acts on, the act in its confirmation's words, who drafted it in words until it is
 * sent, each field labelled with what the record holds now and what the Draft sets, which the reader
 * may untick or edit, what sending does, and why it waits for them. Send runs the act as the reader
 * from this page alone; Discard keeps it, marked, with an optional reason. A Draft whose case moved
 * on says so first and sends only once the reader reviews it again.
 */
export function DraftPage({ draftId }: { draftId: string }) {
  const draft = useSuspenseQuery(draftOptions(draftId)).data;
  const crumbs = [
    { label: "My work", link: <Link to="/work" /> },
    ...(draft.subject
      ? [
          {
            label: `Case ${draft.subject.case_number}`,
            link: (
              <Link
                to="/projects/$projectSlug/cases/$caseId"
                params={{ projectSlug: draft.subject.project_slug, caseId: draft.case_id ?? "" }}
              />
            ),
          },
        ]
      : []),
    { label: "Draft" },
  ];
  return (
    <>
      <PageHeader crumbs={crumbs} />
      <div className="flex max-w-3xl min-w-0 flex-col gap-6 px-4 py-6 md:overflow-y-auto md:px-8">
        <div className="flex flex-col gap-1">
          {draft.subject && (
            <p className="text-sm text-muted-foreground">
              {draft.subject.case_title}
              {draft.subject.requirement_name && ` · ${draft.subject.requirement_name}`}
            </p>
          )}
          <PageHeading id={HEADING}>{draft.confirmation}</PageHeading>
          <DraftedLabel draft={draft} />
        </div>
        {draft.status === "open" || draft.status === "stale" ? (
          <OpenDraft key={draft.amended_input ? "edited" : "proposed"} draft={draft} />
        ) : (
          <Resolved draft={draft} />
        )}
      </div>
    </>
  );
}

/** Who drafted it, in words beside a mark, never by colour alone; gone once sent, as the act is the reader's. */
function DraftedLabel({ draft }: { draft: DraftDetail }) {
  if (draft.status === "sent") return null;
  return (
    <p className="flex items-center gap-1.5 text-sm text-muted-foreground">
      <SparklesIcon aria-hidden className="size-4 shrink-0" />
      {draftLabel(draft)}
    </p>
  );
}

/** A Draft already sent or discarded: what became of it. */
function Resolved({ draft }: { draft: DraftDetail }) {
  const said =
    draft.status === "sent"
      ? "You sent this draft."
      : draft.status === "superseded"
        ? "You decided on the case yourself, so this draft was set aside."
        : draft.discard_reason
          ? `You discarded this draft: ${draft.discard_reason}`
          : "You discarded this draft.";
  return (
    <p role="status" className="text-sm">
      {said}
    </p>
  );
}

/** The fields the reader edits, the staleness line, and Send and Discard. */
function OpenDraft({ draft }: { draft: DraftDetail }) {
  const id = useId();
  const queryClient = useQueryClient();
  const navigate = useNavigate();
  const [values, setValues] = useState<Record<string, unknown>>({});
  const [ticked, setTicked] = useState(
    () => new Set(draft.fields.filter((f) => f.included).map((f) => f.field)),
  );
  const [provenance, setProvenance] = useState<Provenance[]>(draft.provenance);
  const [base, setBase] = useState(draft.base_version);
  const stale = draft.status === "stale" && base === draft.base_version;
  const invalidates = [keys.lists("drafts"), keys.draft(draft.id)];
  const update = useWrite("update-draft", { invalidates: [] });
  const send = useWrite("send-draft", { invalidates: [...invalidates, keys.everyCase()] });
  const input = editedInput(draft, values, ticked);
  const dirty =
    Object.keys(values).length > 0 || draft.fields.some((f) => f.included !== ticked.has(f.field));
  const edit = (field: Field, text: string) => {
    const before = String(values[field.field] ?? field.value ?? "");
    const spans = provenance.find((p) => p.field === field.field)?.spans ?? [];
    setValues((v) => ({ ...v, [field.field]: text }));
    setProvenance((all) => [
      ...all.filter((p) => p.field !== field.field),
      { field: field.field, spans: respan(before, text, spans) },
    ]);
  };
  const submit = async () => {
    // The edits are kept first, so the Draft sent is the one this page shows.
    if (dirty) await update.mutateAsync({ draft_id: draft.id, input, provenance });
    await send.mutateAsync({ draft_id: draft.id, input, base_version: base });
    await queryClient.invalidateQueries({ queryKey: keys.draft(draft.id) });
    if (draft.subject && draft.case_id)
      void navigate({
        to: "/projects/$projectSlug/cases/$caseId",
        params: { projectSlug: draft.subject.project_slug, caseId: draft.case_id },
      });
  };
  const ticks = draft.fields.filter((f) => ticked.has(f.field)).length;
  return (
    <>
      {stale && (
        <div role="status" className="flex flex-col gap-2 rounded-md bg-muted px-3 py-2 text-sm">
          <p className="font-medium">{STALE_LINE}</p>
          {(draft.stale_changes ?? []).length > 0 && (
            <ul className="list-disc pl-5 text-muted-foreground">
              {(draft.stale_changes ?? []).map((sentence) => (
                <li key={sentence}>{sentence}</li>
              ))}
            </ul>
          )}
          <div>
            <Button variant="outline" size="sm" touch onClick={() => setBase(draft.case_version)}>
              Review again
            </Button>
          </div>
        </div>
      )}
      {draft.fields.length > 0 && (
        <Section title="What it sets">
          <ul className="flex flex-col divide-y rounded-lg border">
            {draft.fields.map((f) => (
              <FieldRow
                key={f.field}
                id={`${id}-${f.field}`}
                field={f}
                value={values[f.field] ?? f.value ?? f.proposed}
                ticked={ticked.has(f.field)}
                onTick={(on) =>
                  setTicked((all) => {
                    const next = new Set(all);
                    if (on) next.add(f.field);
                    else next.delete(f.field);
                    return next;
                  })
                }
                onEdit={(text) => edit(f, text)}
              />
            ))}
          </ul>
        </Section>
      )}
      {draft.changes.length > 0 && (
        <Section title="What sending does">
          <ul className="flex flex-col gap-1 text-sm">
            {draft.changes.map((sentence) => (
              <li key={sentence}>{sentence}</li>
            ))}
          </ul>
        </Section>
      )}
      <Section title="Why it waits for you">
        <ul className="flex flex-col gap-1 text-sm">
          {draft.why.map((why) => (
            <li key={why}>{whyLines[why]}</li>
          ))}
        </ul>
      </Section>
      <Actions
        draft={draft}
        sendLabel={sendLabel(draft, ticks)}
        stale={stale}
        pending={update.isPending || send.isPending}
        error={update.error ?? send.error}
        onSend={() => void submit().catch(() => {})}
      />
    </>
  );
}

/**
 * One field: its label and, when the reader may leave it out, a tick; a text the drafter wrote,
 * editable; a value, what the record holds now and what the Draft sets, read aloud as "from … to …".
 */
function FieldRow({
  id,
  field,
  value,
  ticked,
  onTick,
  onEdit,
}: {
  id: string;
  field: Field;
  value: unknown;
  ticked: boolean;
  onTick: (on: boolean) => void;
  onEdit: (text: string) => void;
}) {
  const label = (
    <span className={ticked ? "font-medium" : "font-medium text-muted-foreground line-through"}>
      {field.label}
    </span>
  );
  return (
    <li className="flex flex-col gap-2 px-3 py-2.5 text-sm">
      <div className="flex items-center gap-2">
        {field.optional ? (
          <label htmlFor={id} className="flex min-h-11 items-center gap-2 md:min-h-0">
            <Checkbox id={id} checked={ticked} onCheckedChange={onTick} />
            {label}
            {!ticked && <span className="text-muted-foreground">Left out</span>}
          </label>
        ) : (
          label
        )}
      </div>
      {field.kind === "text" && field.old !== null && (
        <p className="text-muted-foreground">Now {field.old}</p>
      )}
      {field.kind === "text" ? (
        <Textarea
          aria-label={field.label}
          value={String(value ?? "")}
          disabled={!ticked}
          onChange={(event) => onEdit(event.target.value)}
          className="text-foreground"
        />
      ) : (
        <p className={ticked ? "" : "text-muted-foreground"}>
          <span aria-hidden>
            {field.old !== null && <>{field.old} → </>}
            {shown(value)}
          </span>
          <span className="sr-only">
            {field.old !== null ? `from ${field.old} to ${shown(value)}` : shown(value)}
          </span>
        </p>
      )}
    </li>
  );
}

/** Send, and Discard with an optional reason, confirmed in place. */
function Actions({
  draft,
  sendLabel: label,
  stale,
  pending,
  error,
  onSend,
}: {
  draft: DraftDetail;
  sendLabel: string;
  stale: boolean;
  pending: boolean;
  error: Error | null;
  onSend: () => void;
}) {
  const id = useId();
  const [discarding, setDiscarding] = useState(false);
  const [reason, setReason] = useState("");
  const discard = useWrite("discard-draft", {
    invalidates: [keys.lists("drafts"), keys.draft(draft.id)],
  });
  if (discarding)
    return (
      <form
        aria-label="Discard draft"
        className="flex flex-col gap-2 text-sm"
        onSubmit={(event) => {
          event.preventDefault();
          discard.mutate({
            draft_id: draft.id,
            ...(reason.trim() ? { reason: reason.trim() } : {}),
          });
        }}
        onKeyDown={(event) => event.key === "Escape" && setDiscarding(false)}
      >
        <label htmlFor={`${id}-reason`} className="font-medium">
          Why, if you want to say{" "}
          <span className="font-normal text-muted-foreground">(optional)</span>
        </label>
        <Textarea
          id={`${id}-reason`}
          value={reason}
          onChange={(event) => setReason(event.target.value)}
          className="text-foreground"
        />
        <p className="text-muted-foreground">
          {draft.drafted_by === "the assistant" ? "The assistant" : draft.drafted_by} is told, so it
          can do better next time.
        </p>
        <div className="flex flex-wrap items-center gap-2">
          <CommandButton
            type="submit"
            variant="destructive"
            size="sm"
            pending={discard.isPending}
            touch
          >
            Discard
          </CommandButton>
          <Button variant="ghost" size="sm" autoFocus touch onClick={() => setDiscarding(false)}>
            Cancel
          </Button>
        </div>
        {discard.error && <ErrorMessage error={discard.error} />}
      </form>
    );
  return (
    <div className="flex flex-col gap-2">
      <div className="flex flex-wrap items-center gap-2">
        <CommandButton
          pending={pending}
          disabled={stale}
          aria-describedby={stale ? `${id}-stale` : undefined}
          onClick={onSend}
          touch
        >
          {label}
        </CommandButton>
        <Button variant="ghost" touch onClick={() => setDiscarding(true)}>
          Discard
        </Button>
        {draft.subject && draft.case_id && (
          <Link
            to="/projects/$projectSlug/cases/$caseId"
            params={{ projectSlug: draft.subject.project_slug, caseId: draft.case_id }}
            className={`${textLink} ml-auto text-sm`}
          >
            Open the case
          </Link>
        )}
      </div>
      {stale && (
        <p id={`${id}-stale`} className="text-sm text-muted-foreground">
          Review it again to send.
        </p>
      )}
      {error && <ErrorMessage error={error} />}
    </div>
  );
}
