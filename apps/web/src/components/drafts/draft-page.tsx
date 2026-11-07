import type { CaseCommandName, PageDoc } from "@ofrecord/schemas";
import { respan } from "@ofrecord/schemas/provenance";
import { UNDO_DEADLINE_MS } from "@ofrecord/schemas/undo";
import { Button } from "@ofrecord/ui/components/button";
import { Checkbox } from "@ofrecord/ui/components/checkbox";
import { Textarea } from "@ofrecord/ui/components/textarea";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { Link, linkOptions, useNavigate } from "@tanstack/react-router";
import { SparklesIcon } from "lucide-react";
import { type ReactNode, useEffect, useId, useState } from "react";
import { CommandButton } from "@/components/command-button";
import { ErrorMessage } from "@/components/error-message";
import { PageEditor } from "@/components/pages/page-editor";
import { Section } from "@/components/section";
import { PageHeader, PageHeading } from "@/components/shell/page-header";
import { textLink } from "@/components/tab-link";
import { useStickyBar } from "@/hooks/use-sticky-bar";
import {
  audienceWords,
  type DraftDetail,
  draftLabel,
  draftTitle,
  editedInput,
  isCaseCommand,
  type Provenance,
  whyLines as reasonLines,
  STALE_LINE,
  sendLabel,
  shown,
  useDiscardDraft,
  useShownDraft,
} from "@/lib/act-drafts";
import type { Input } from "@/lib/api";
import { casePreviewOptions } from "@/lib/case";
import { focusShown } from "@/lib/focus";
import { keys } from "@/lib/keys";
import { onSendKey, SEND_KEY, SendKeyHint } from "@/lib/send-keys";
import { scopes, useWrite } from "@/lib/writes";

const HEADING = "draft-heading";
/** Discard, where focus comes back after Undo. */
const DISCARD = "discard-draft";
type Field = DraftDetail["fields"][number];

/**
 * A Draft as the act's own page, prefilled (ADR 0013, sections 4 and 5; docs/client-architecture.md,
 * Drafts): what it acts on, the act in its confirmation's words, who drafted it in words until it is
 * sent, each field labelled with what the record holds now and what the Draft sets, which the reader
 * may untick or edit, what sending does, and why it waits for them. Send runs the act as the reader
 * from this page alone; Discard keeps it, marked, done at once with Undo. A Draft whose case moved
 * on says so first and sends only once the reader reviews it again.
 */
export function DraftPage({ draftId }: { draftId: string }) {
  // Discarded under its toast's Undo, it reads discarded at once, from the discard sent (eow-c C8).
  const draft = useShownDraft(draftId);
  const home = subjectHome(draft);
  const crumbs = [
    { label: "My work", link: <Link to="/work" /> },
    ...(draft.subject && home
      ? [{ label: subjectCrumb(draft.subject), link: <Link {...home} /> }]
      : []),
    { label: "Draft" },
  ];
  return (
    <>
      <PageHeader crumbs={crumbs} />
      {/* The column scrolls from 768 px, its foot held by Send and Discard: focus stops above them (S6). */}
      <div className="flex max-w-3xl min-w-0 flex-col gap-6 px-4 py-6 md:scroll-pb-32 md:overflow-y-auto md:px-8">
        <div className="flex flex-col gap-1">
          {draft.subject && (
            <p className="text-sm text-muted-foreground">
              {draft.subject.label}
              {draft.subject.requirement_name && ` · ${draft.subject.requirement_name}`}
            </p>
          )}
          <PageHeading id={HEADING}>{draftTitle(draft)}</PageHeading>
          <p className="text-pretty">{draft.confirmation}</p>
          <DraftedLabel draft={draft} />
        </div>
        {sendable(draft) ? (
          <OpenDraft key={draft.amended_input ? "edited" : "proposed"} draft={draft} />
        ) : unsendable(draft) ? (
          <Unsendable draft={draft} />
        ) : (
          <Resolved draft={draft} />
        )}
      </div>
    </>
  );
}

/** A Draft the reader may still send: open, or stale until they review it again. */
const sendable = (draft: DraftDetail) => draft.status === "open" || draft.status === "stale";
/**
 * A Draft its case moved past for good, its requirement no longer waiting or the case ended, which
 * the server sets aside on read and never sends: discarded only (GitHub's stale review, Linear's
 * conflict).
 */
const unsendable = (draft: DraftDetail) =>
  draft.status === "superseded" && draft.resolved_at === null;

/** The crumb that names the subject: "Case 4" for a case, the record's name for a record. */
const subjectCrumb = (subject: NonNullable<DraftDetail["subject"]>) =>
  subject.case_number === null ? subject.label : `Case ${subject.case_number}`;

/** The subject's own page, which the crumb and "Open the case" or "Open the record" go to. */
function subjectHome(draft: DraftDetail) {
  const s = draft.subject;
  if (!s?.project_slug) return undefined;
  if (s.kind === "case" && draft.case_id)
    return linkOptions({
      to: "/projects/$projectSlug/cases/$caseId",
      params: { projectSlug: s.project_slug, caseId: draft.case_id },
    });
  if (s.kind === "record" && s.object_slug)
    return linkOptions({
      to: "/projects/$projectSlug/objects/$objectSlug/records/$recordId",
      params: { projectSlug: s.project_slug, objectSlug: s.object_slug, recordId: s.id },
    });
  return undefined;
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
    <div className="flex flex-wrap items-center gap-x-3 gap-y-2">
      <p role="status" className="text-sm">
        {said}
      </p>
      {draft.status === "discarded" && <RestoreDiscarded draft={draft} />}
    </div>
  );
}

/**
 * Restore, the opposite of Discard, while the server holds the discard (`UNDO_HOLD_MS`; eow-c C8),
 * so a toast dismissed or pushed out is never the only way back (interaction standard FB-1). Shown
 * with the discard as it is painted, which carries its instant, so it never arrives late beside the
 * status line; offered for `UNDO_DEADLINE_MS` of it, inside the hold by a margin for the device's
 * clock against the server's. A refusal stays said until the reader moves on; once restored, focus
 * goes to Discard, shown again (eow-c review 6).
 */
function RestoreDiscarded({ draft }: { draft: DraftDetail }) {
  const until = draft.resolved_at ? Date.parse(draft.resolved_at) + UNDO_DEADLINE_MS : 0;
  const [, passed] = useState(0);
  useEffect(() => {
    const left = until - Date.now();
    if (left <= 0) return;
    const timer = setTimeout(() => passed((n) => n + 1), left);
    return () => clearTimeout(timer);
  }, [until]);
  const restore = useWrite("restore-draft", {
    invalidates: [keys.lists("drafts"), keys.draft(draft.id)],
    scope: scopes.draft(draft.id),
  });
  if (until <= Date.now() && !restore.error) return null;
  return (
    <>
      {until > Date.now() && (
        <CommandButton
          size="sm"
          variant="outline"
          touch
          write={restore}
          showError={false}
          onClick={() =>
            restore.mutate(
              { draft_id: draft.id },
              {
                onSuccess: () =>
                  requestAnimationFrame(() => focusShown(document.getElementById(DISCARD))),
              },
            )
          }
        >
          Restore
        </CommandButton>
      )}
      {restore.error && <ErrorMessage error={restore.error} />}
    </>
  );
}

/** A Draft that can no longer be sent: what changed, and Discard alone. */
function Unsendable({ draft }: { draft: DraftDetail }) {
  return (
    <>
      <Changed
        line="This draft can no longer be sent. The case moved on since it was made."
        changes={draft.stale_changes}
      />
      <Actions draft={draft} discardOnly />
    </>
  );
}

/** What changed since the draft was made, in the case's own sentences, above everything. */
function Changed({
  line,
  changes,
  children,
}: {
  line: string;
  changes: readonly string[] | null;
  children?: ReactNode;
}) {
  return (
    <div role="status" className="flex flex-col gap-2 rounded-md bg-muted px-3 py-2 text-sm">
      <p className="font-medium">{line}</p>
      {(changes ?? []).length > 0 && (
        <ul className="list-disc pl-5 text-muted-foreground">
          {(changes ?? []).map((sentence) => (
            <li key={sentence}>{sentence}</li>
          ))}
        </ul>
      )}
      {children}
    </div>
  );
}

/**
 * Reviewing a stale Draft again (X-S7): the Draft is read again, and a command on a case rehearsed
 * again on the case as it now stands, so the page shows the confirmation and what sending does
 * now, not when it was drafted; one the case refuses now can only be discarded. Once reviewed, a
 * send names the case's version now.
 */
function useReview(draft: DraftDetail, input: Record<string, unknown>) {
  const queryClient = useQueryClient();
  const [reviewed, setReviewed] = useState(false);
  const stale = draft.status === "stale" && !reviewed;
  const rehearse = reviewed && draft.case_id !== null && isCaseCommand(draft.operation);
  const { expected_version: _version, ...body } = input;
  const fresh = useQuery({
    ...casePreviewOptions(
      draft.operation as CaseCommandName,
      {
        ...body,
        case_id: draft.case_id ?? "",
      } as Input<CaseCommandName> & { case_id: string },
    ),
    enabled: rehearse,
  });
  return {
    stale,
    base: reviewed ? draft.case_version : draft.base_version,
    review: () => {
      setReviewed(true);
      void queryClient.invalidateQueries({ queryKey: keys.draft(draft.id) });
    },
    /** The confirmation and what sending does now, once rehearsed again. */
    now: rehearse ? fresh.data : undefined,
    checking: rehearse && fresh.isPending,
    /** The case's refusal now: the Draft can only be discarded. */
    refused: rehearse ? fresh.error : null,
  };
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
  const input = editedInput(draft, values, ticked);
  const review = useReview(draft, input);
  const invalidates = [keys.lists("drafts"), keys.draft(draft.id)];
  const update = useWrite("update-draft", { invalidates: [] });
  const send = useWrite("send-draft", { invalidates: [...invalidates, keys.everyCase()] });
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
    await send.mutateAsync({ draft_id: draft.id, input, base_version: review.base });
    await queryClient.invalidateQueries({ queryKey: keys.draft(draft.id) });
    const home = subjectHome(draft);
    if (home) void navigate(home);
  };
  const ticks = draft.fields.filter((f) => ticked.has(f.field)).length;
  const changes = review.now?.difference.sentences ?? draft.changes;
  return (
    // biome-ignore lint/a11y/noStaticElementInteractions: Cmd or Ctrl with Enter is heard from the page's own fields and buttons, which take focus.
    <div className="flex flex-col gap-6" onKeyDown={onSendKey(`${id}-send`)}>
      {review.stale && (
        <Changed line={STALE_LINE} changes={draft.stale_changes}>
          <div>
            <Button variant="outline" size="sm" touch onClick={review.review}>
              Review again
            </Button>
          </div>
        </Changed>
      )}
      {review.now && (
        <p role="status" className="text-sm">
          Sending it now: {review.now.confirmation}
        </p>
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
                onEditPage={(doc) => setValues((v) => ({ ...v, [f.field]: doc }))}
                at={
                  draft.project_id && draft.case_id
                    ? { project_id: draft.project_id, case_id: draft.case_id }
                    : null
                }
              />
            ))}
          </ul>
        </Section>
      )}
      {changes.length > 0 && (
        <Section title="What sending does">
          <ul className="flex flex-col gap-1 text-sm">
            {changes.map((sentence) => (
              <li key={sentence}>{sentence}</li>
            ))}
          </ul>
        </Section>
      )}
      <Section title="Why it waits for you">
        <ul className="flex flex-col gap-1 text-sm">
          {whyLines(draft).map((line) => (
            <li key={line}>{line}</li>
          ))}
        </ul>
      </Section>
      <Actions
        draft={draft}
        sendId={`${id}-send`}
        sendLabel={sendLabel(draft, ticks)}
        stale={review.stale || review.checking}
        refused={review.refused}
        pending={update.isPending || send.isPending}
        error={update.error ?? send.error}
        onSend={() => void submit().catch(() => {})}
      />
    </div>
  );
}

/**
 * Why the act waits, one sentence per reason; who outside would see it named, "Visible to Ferncliff
 * Housing Alliance" (DECISIONS.md, the Draft page strings), in place of the generic outside line, as
 * Slack's composer names a shared channel's audience before sending.
 */
const whyLines = (draft: DraftDetail): string[] => {
  const seen = draft.audience.length > 0;
  return [
    ...draft.why.filter((why) => !(seen && why === "outside")).map((why) => reasonLines[why]),
    ...(seen ? [`Visible to ${audienceWords(draft.audience)}, outside the organization.`] : []),
  ];
};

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
  onEditPage,
  at,
}: {
  id: string;
  field: Field;
  value: unknown;
  ticked: boolean;
  onTick: (on: boolean) => void;
  onEdit: (text: string) => void;
  onEditPage: (doc: PageDoc) => void;
  at: { project_id: string; case_id: string } | null;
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
          <label htmlFor={id} className="flex items-center gap-2 pointer-coarse:min-h-11">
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
      <FieldValue
        field={field}
        value={value}
        ticked={ticked}
        onEdit={onEdit}
        onEditPage={onEditPage}
        at={at}
      />
    </li>
  );
}

/** What a field sets: a page in the page editor, a text in a field, or a value from what it was. */
function FieldValue({
  field,
  value,
  ticked,
  onEdit,
  onEditPage,
  at,
}: {
  field: Field;
  value: unknown;
  ticked: boolean;
  onEdit: (text: string) => void;
  onEditPage: (doc: PageDoc) => void;
  at: { project_id: string; case_id: string } | null;
}) {
  return field.kind === "page" && at ? (
    // A page's content is read and edited as the page it makes, prefilled in the page editor, as
    // a suggestion on a page is reviewed as the page, never as its stored form.
    <div className="rounded-md border px-3 py-2">
      <PageEditor
        at={at}
        initial={value as PageDoc}
        label={field.label}
        editable={ticked}
        onChange={onEditPage}
      />
    </div>
  ) : field.kind === "text" ? (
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
  );
}

/**
 * Send, and Discard with an optional reason, confirmed in place; Cmd or Ctrl with Enter sends, and
 * Escape leaves the reason (Claude's approval card keys). A Draft the case refuses now, or one that
 * can no longer be sent, offers Discard alone.
 */
function Actions({
  draft,
  sendId,
  sendLabel: label,
  stale = false,
  refused = null,
  discardOnly = false,
  pending = false,
  error = null,
  onSend,
}: {
  draft: DraftDetail;
  sendId?: string;
  sendLabel?: string;
  stale?: boolean;
  refused?: Error | null;
  discardOnly?: boolean;
  pending?: boolean;
  error?: Error | null;
  onSend?: () => void;
}) {
  const id = useId();
  const held = useStickyBar<HTMLDivElement>();
  const home = subjectHome(draft);
  const sends = !discardOnly && !refused;
  return (
    // Held at the foot of the column while a long draft scrolls, as the act stays at hand (CP-10).
    <div
      ref={held}
      data-sticky-bar
      className="sticky bottom-0 z-10 -mx-4 flex flex-col gap-2 border-t bg-background px-4 pt-3 pb-safe md:-mx-8 md:px-8 md:pb-3"
    >
      {refused && <ErrorMessage error={refused}>This draft can no longer be sent.</ErrorMessage>}
      <div className="flex flex-wrap items-center gap-2">
        {sends && (
          <CommandButton
            id={sendId}
            write={{ isPending: pending }}
            disabled={stale}
            aria-describedby={stale ? `${id}-stale` : undefined}
            aria-keyshortcuts={SEND_KEY.aria}
            onClick={onSend}
            touch
          >
            {label}
          </CommandButton>
        )}
        {sends && <SendKeyHint className="max-md:hidden" />}
        <DiscardDraft draft={draft} primary={sends} />
        {home && (
          <Link {...home} className={`${textLink} ml-auto text-sm`}>
            {draft.subject?.kind === "record" ? "Open the record" : "Open the case"}
          </Link>
        )}
      </div>
      {sends && stale && (
        <p id={`${id}-stale`} className="text-sm text-muted-foreground">
          Review it again to send.
        </p>
      )}
      {error && <ErrorMessage error={error} />}
    </div>
  );
}

/**
 * Discard, done at once with Undo in a toast (`useDiscardDraft`): the page reads as discarded at
 * once, and focus goes to its heading; a discard refused, the Draft sent first in another tab,
 * says so here, the page showing the Draft as it now stands.
 */
function DiscardDraft({ draft, primary }: { draft: DraftDetail; primary: boolean }) {
  const discard = useDiscardDraft(draft.id);
  return (
    <>
      <Button
        variant={primary ? "ghost" : "outline"}
        touch
        id={DISCARD}
        onClick={() => {
          // Undo gives focus back to Discard, shown again (review R2-N2).
          discard.hold(() =>
            requestAnimationFrame(() => focusShown(document.getElementById(DISCARD))),
          );
          focusShown(document.getElementById(HEADING));
        }}
      >
        Discard
      </Button>
      {discard.error && <ErrorMessage error={discard.error} />}
    </>
  );
}
