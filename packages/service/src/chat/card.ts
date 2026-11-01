import { approvalCard, noticeAction, noticeLead } from "@ofrecord/engine";
import type { ChatAction, ChatBlock, ChatCard, ChatPlatform } from "@ofrecord/ports";
import type { RequirementKind } from "@ofrecord/schemas";
import { type CaseHeading, startedSentence } from "../cases/summary.ts";
import type { LandingView } from "../email/landing.ts";

/**
 * The approval card (ADR 0014, section 4, core 1): the emailed page's content, built from the same
 * view, so the two cannot drift. Pure: the view and the sentences come in, OfRecord's platform-
 * neutral card goes out, and the adapter draws it. No card carries text a model wrote.
 */

/** The emailed page's view as the card reads it. */
export type CardView = Omit<LandingView, "link">;

type Outcome = CardView["outcomes"][number];

/** What a press names: the Organization and the card's own copy, and on a button its Outcome. */
export interface CardData {
  organizationId: string;
  cardId: string;
}

/**
 * What one drawing of a copy showed: the Case version and the Evidence it listed. Each decision
 * button carries them (`v`, and `e` comma-separated), so a press decides on what that drawing
 * showed, never on what another device's refresh drew since, as GitHub's merge button sends the
 * head it showed.
 */
interface CardShown {
  version: number;
  evidenceIds: string[];
}

/** The verb a card's decision buttons send back; its refresh sends `refresh`. */
export const DECIDE_VERB = "decide";

/**
 * Which Outcomes the card may decide, and otherwise why it sends the person to OfRecord (ADR 0014,
 * What a card decides, and what links out): an Outcome that satisfies and needs no reason or
 * condition, while nothing else stands in the way. Return, Reject, a reason, a condition, a file
 * still needed, a held Check, a sign-in the chat identity does not meet, or the engine's own
 * refusal all open OfRecord.
 */
function offerOf(view: CardView): { outcomes: Outcome[]; line?: string } {
  if (view.case.ended) return { outcomes: [], line: view.case.ended };
  if (view.cannotDecide || view.outcomes.length === 0)
    return { outcomes: [], line: view.cannotDecide ?? approvalCard.openToDecide };
  if (view.signIn.required && !view.signIn.satisfied)
    return { outcomes: [], line: approvalCard.signIn };
  if (view.requirement.missing.length) return { outcomes: [], line: approvalCard.needsFile };
  if (view.checks?.items.some((i) => i.held)) return { outcomes: [], line: approvalCard.held };
  // Concerns the checks found are read beside the decision, in OfRecord, never past in one press.
  const concerns = concernsOf(view);
  if (concerns.length) return { outcomes: [], line: approvalCard.concerns(concerns.length) };
  const outcomes = view.outcomes.filter(
    (o) => o.effect === "satisfies" && !o.rationaleRequired && !o.conditionHint,
  );
  if (outcomes.length === 0) return { outcomes, line: approvalCard.openToDecide };
  const elsewhere = view.outcomes.filter((o) => !outcomes.includes(o)).map((o) => o.name);
  return elsewhere.length ? { outcomes, line: approvalCard.elsewhere(elsewhere) } : { outcomes };
}

/** The Outcomes a card offers as buttons, by name: what a press may decide (static review C-5). */
export const offeredOutcomes = (view: CardView): string[] =>
  offerOf(view).outcomes.map((o) => o.name);

/** The card's top, the same in every state: whose it is, the Case, and what it asks. */
export interface CardFrame {
  organization: string;
  heading: CaseHeading;
  requirement: string;
  /** The Case's page in OfRecord, at the Requirement. */
  caseUrl: string;
}

/** What a phone notification and a screen reader read: the ask, then the Case. */
const summaryOf = (f: CardFrame) =>
  `${noticeLead("assigned", { requirement: f.requirement, caseNumber: f.heading.number })[0]} ${f.heading.title}.`;

const top = (f: CardFrame) => ({
  summary: summaryOf(f),
  eyebrow: f.organization,
  title: f.heading.title,
  subtitle: startedSentence(f.heading),
});

const open = (url: string, label = "Open in OfRecord"): ChatAction => ({
  kind: "open",
  label,
  url,
});

/** The concerns a decision is made beside, on a step other than a submission (`concernsFrom`). */
const concernsOf = (view: CardView) =>
  view.requirement.kind === "submission" ? [] : (view.requirement.concerns ?? []);

/** How many concerns a card says; the rest are in OfRecord. */
const CARD_CONCERNS = 3;

/** The concerns, each as the emailed page says it, up to three, then how many more are in OfRecord. */
function concernBlocks(view: CardView): ChatBlock[] {
  const concerns = concernsOf(view);
  const rest = concerns.length - CARD_CONCERNS;
  return [
    ...concerns
      .slice(0, CARD_CONCERNS)
      .map((c) => ({ kind: "text" as const, text: `⚠ ${c.sentence}` })),
    ...(rest > 0
      ? [{ kind: "text" as const, text: approvalCard.moreConcerns(rest), muted: true }]
      : []),
  ];
}

/** The Evidence the decision cites, each a link to it in OfRecord, the intake left to the facts. */
function evidenceBlock(view: CardView, caseUrl: string): ChatBlock[] {
  const shown = view.evidence.filter((e) => !e.inFacts);
  if (shown.length === 0)
    return [{ kind: "text", text: "Nothing has been added to this case yet.", muted: true }];
  const url = new URL(caseUrl);
  return [
    {
      kind: "links",
      title: "Evidence",
      items: shown.map((e) => {
        url.searchParams.set("file", e.id);
        const detail = [e.towardName, e.file, e.version].filter(Boolean).join(" · ");
        return { label: e.label, url: url.toString(), ...(detail ? { detail } : {}) };
      }),
    },
  ];
}

/** How many of the decision's conditions a card shows; the rest are in OfRecord. */
const CARD_CONDITIONS = 3;

/**
 * The decision's conditions, short, as Adaptive Card text: the engine's line above them, then its
 * lines the web app and the emailed page show, those not yet met first when there are more than
 * fit, each after a mark, the met muted; then how many more are in OfRecord, which Open in
 * OfRecord shows. Only beside a decision the person may make, as on the page.
 */
function conditionBlocks(view: CardView): ChatBlock[] {
  const lines = view.requirement.checklist;
  if (!lines.length || view.cannotDecide || view.outcomes.length === 0) return [];
  const unmet = lines.filter((l) => !l.met);
  const shown = new Set([...unmet, ...lines.filter((l) => l.met)].slice(0, CARD_CONDITIONS));
  const rest = lines.length - shown.size;
  const summary = view.requirement.checklistSummary;
  return [
    ...(summary ? [{ kind: "text" as const, text: summary }] : []),
    ...lines
      .filter((l) => shown.has(l))
      .map((l) => ({
        kind: "text" as const,
        text: `${l.met ? "✓" : "○"} ${l.sentence}`,
        ...(l.met ? { muted: true } : {}),
      })),
    ...(rest > 0
      ? [{ kind: "text" as const, text: approvalCard.moreConditions(rest), muted: true }]
      : []),
  ];
}

/** What the Requirement asks of this person, as the emailed page says it. */
function askedBlocks(view: CardView): ChatBlock[] {
  const r = view.requirement;
  const why = [view.recipient.whyYouMayAct, r.whyRequired].filter(Boolean).join(" ");
  return [
    { kind: "heading", text: r.name },
    ...(r.explanation ? [{ kind: "text" as const, text: r.explanation }] : []),
    ...(r.due
      ? [{ kind: "text" as const, text: r.overdue ? `${r.due} It is overdue.` : r.due }]
      : []),
    ...(why ? [{ kind: "text" as const, text: why, muted: true }] : []),
  ];
}

/**
 * An open copy: the ask, the facts, the Evidence, and a button for each Outcome the card may
 * decide, each with the engine's tier 4 confirmation sentence, then Open in OfRecord. `line` says
 * why something is left to OfRecord, or that the Case changed since the copy was sent.
 */
export function openCard(
  frame: CardFrame,
  view: CardView,
  input: {
    data: CardData;
    shown: CardShown;
    confirmations: Record<string, string>;
    note?: string;
  },
): ChatCard {
  const offer = offerOf(view);
  const lines = [input.note, offer.line].filter((l): l is string => Boolean(l));
  const data = { o: input.data.organizationId, c: input.data.cardId };
  const shown = { v: String(input.shown.version), e: input.shown.evidenceIds.join(",") };
  const decide: ChatAction[] = offer.outcomes.flatMap((o) => {
    const confirmation = input.confirmations[o.name];
    return confirmation
      ? [
          {
            kind: "decide",
            label: o.name,
            confirmation,
            data: { ...data, ...shown, outcome: o.name },
          },
        ]
      : [];
  });
  return {
    ...top(frame),
    blocks: [
      ...askedBlocks(view),
      ...conditionBlocks(view),
      ...concernBlocks(view),
      ...(view.case.facts.length ? [{ kind: "facts" as const, items: view.case.facts }] : []),
      ...evidenceBlock(view, frame.caseUrl),
      ...lines.map((text) => ({ kind: "text" as const, text })),
    ],
    actions: [
      ...decide,
      concernsOf(view).length
        ? open(frame.caseUrl, noticeAction(view.requirement.kind as RequirementKind, 2))
        : open(frame.caseUrl),
    ],
    refresh: data,
  };
}

/**
 * A copy that says where the decision stands, with no button that decides: "Recording your
 * decision…" with none at all, never an outcome the server has not recorded; otherwise the
 * recorded outcome or why nothing was, and Open in OfRecord.
 */
export function statusCard(
  frame: CardFrame,
  status: { text: string; tone: "default" | "good" | "attention"; recording?: boolean },
  data?: CardData,
): ChatCard {
  return {
    ...top(frame),
    blocks: [{ kind: "heading", text: frame.requirement }],
    status: { text: status.text, tone: status.tone },
    actions: status.recording ? [] : [open(frame.caseUrl)],
    // A copy still being recorded asks to be fetched again, so it never stays "Recording".
    ...(status.recording && data ? { refresh: { o: data.organizationId, c: data.cardId } } : {}),
  };
}

/**
 * The card for an account no Member has connected: what it is for, and the Connect button. Shown
 * beside the card pressed where the platform can, never in its place.
 */
export function connectCard(platform: ChatPlatform, connectUrl: string, line?: string): ChatCard {
  return {
    summary: "Connect your OfRecord account.",
    aside: true,
    title: approvalCard.connectTitle(platform),
    blocks: [
      ...(line ? [{ kind: "text" as const, text: line }] : []),
      { kind: "text", text: approvalCard.connect },
      { kind: "text", text: approvalCard.connectLink, muted: true },
    ],
    actions: [{ kind: "open", label: "Connect", url: connectUrl }],
  };
}
