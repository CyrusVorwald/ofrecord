import type { ChatAction, ChatBlock, ChatCard } from "@ofrecord/ports";
import type {
  ActionsBlock,
  Button,
  ContextBlock,
  KnownBlock,
  PlainTextElement,
  RichTextBlock,
  RichTextElement,
  RichTextSection,
  RichTextText,
} from "@slack/types";

/**
 * OfRecord's card drawn in Block Kit (https://docs.slack.dev/block-kit/), typed by Slack's own
 * `@slack/types`, so the compiler refuses a block shape Slack does not take (ADR 0014, section 4). The message's top-level `text` is the card's summary, which is what a phone
 * notification and a screen reader read. Text is drawn in `rich_text` elements, which Slack shows
 * literally, so a name with `*` or `<` reads as typed and a link is a link only where OfRecord drew
 * one. Each decision button is a `button` whose `value` carries the card's data (the Case version
 * and Evidence the drawing shows, and the Outcome), with the engine's tier 4 confirmation sentence
 * right above the buttons and a spoken name that says what it decides. Slack's limits are kept:
 * a header of 150 characters, a button label of 75, a value of 2000, 50 blocks.
 */
export const DECIDE_ACTION = "decide";
/** A button that answers a question OfRecord asked, and decides nothing (wave 7). */
export const CHOOSE_ACTION = "choose";
const OPEN_ACTION = "open";

const HEADER_MAX = 150;
const LABEL_MAX = 75;
const VALUE_MAX = 2000;
const TEXT_MAX = 3000;
const BLOCKS_MAX = 50;
/** Said where a button cannot carry its data in Slack's 2000 characters, so OfRecord decides instead. */
const OPEN_TO_DECIDE = "Open it in OfRecord to decide.";

/** Cut to `max` characters, ending in an ellipsis when cut. */
const cut = (s: string, max: number) => (s.length > max ? `${s.slice(0, max - 1)}…` : s);

const plain = (s: string, max = TEXT_MAX): PlainTextElement => ({
  type: "plain_text",
  text: cut(s, max),
  emoji: false,
});

/** A run of literal text, bold where asked. */
const run = (s: string, bold = false): RichTextText => ({
  type: "text",
  text: cut(s, TEXT_MAX),
  ...(bold ? { style: { bold: true } } : {}),
});

const section = (...elements: RichTextElement[]): RichTextSection => ({
  type: "rich_text_section",
  elements,
});

const richText = (...elements: RichTextElement[]): RichTextBlock => ({
  type: "rich_text",
  elements: [section(...elements)],
});

const context = (s: string): ContextBlock => ({ type: "context", elements: [plain(s)] });

function blockOf(block: ChatBlock): RichTextBlock | ContextBlock {
  switch (block.kind) {
    case "heading":
      return richText(run(block.text, true));
    case "text":
      return block.muted ? context(block.text) : richText(run(block.text));
    case "facts":
      return richText(
        ...block.items.flatMap((f, i) => [run(`${i ? "\n" : ""}${f.label}: `, true), run(f.value)]),
      );
    case "links":
      return {
        type: "rich_text",
        elements: [
          ...(block.title ? [section(run(block.title, true))] : []),
          {
            type: "rich_text_list",
            style: "bullet",
            elements: block.items.map((l) =>
              section(
                { type: "link", url: l.url, text: cut(l.label, TEXT_MAX) },
                ...(l.detail ? [run(`  ${l.detail}`)] : []),
              ),
            ),
          },
        ],
      };
  }
}

/** A decision button's value: the card's data, or undefined past Slack's limit. */
function carriedValue(action: Extract<ChatAction, { kind: "decide" }>): string | undefined {
  const value = JSON.stringify(action.data);
  return value.length <= VALUE_MAX ? value : undefined;
}

function buttonOf(action: ChatAction, index: number, title: string): Button | undefined {
  if (action.kind === "open")
    return {
      type: "button",
      action_id: OPEN_ACTION,
      text: plain(action.label, LABEL_MAX),
      url: action.url,
    };
  if (action.kind === "choose")
    return {
      type: "button",
      action_id: `${CHOOSE_ACTION}:${index}`,
      text: plain(action.label, LABEL_MAX),
      value: JSON.stringify(action.data).slice(0, VALUE_MAX),
      ...(action.primary ? { style: "primary" } : {}),
    };
  const value = carriedValue(action);
  if (!value) return undefined;
  return {
    type: "button",
    action_id: `${DECIDE_ACTION}:${index}`,
    text: plain(action.label, LABEL_MAX),
    value,
    // The first Outcome the card offers leads, as Slack's own approval footer leads with Approve.
    ...(index === 0 ? { style: "primary" } : {}),
    accessibility_label: cut(`${action.label}: ${title}`, LABEL_MAX),
  };
}

/** The decision buttons Slack can carry, with their confirmations, and whether any could not. */
function decisions(card: ChatCard) {
  const decide = card.actions.filter(
    (a): a is Extract<ChatAction, { kind: "decide" }> => a.kind === "decide",
  );
  const carried = decide.filter((a) => carriedValue(a) !== undefined);
  return { carried, dropped: carried.length < decide.length };
}

/** The card's blocks: its top, its body, where it stands, the confirmations, then the buttons. */
export function blocksOf(card: ChatCard): KnownBlock[] {
  const { carried, dropped } = decisions(card);
  const shown = card.actions.filter(
    (a) => a.kind === "open" || a.kind === "choose" || carried.includes(a),
  );
  const buttons = shown
    .map((a, i) => buttonOf(a, a.kind === "decide" ? carried.indexOf(a) : i, card.title))
    .filter((b): b is Button => b !== undefined);
  const top: KnownBlock[] = [
    ...(card.eyebrow ? [context(card.eyebrow)] : []),
    { type: "header", text: plain(card.title, HEADER_MAX) },
    ...(card.subtitle ? [context(card.subtitle)] : []),
  ];
  const tail: KnownBlock[] = [
    ...(card.status ? [richText(run(card.status.text, true))] : []),
    ...(dropped ? [richText(run(OPEN_TO_DECIDE))] : []),
    ...carried.map((d) => richText(run(d.confirmation))),
    ...(buttons.length
      ? [{ type: "actions", block_id: "actions", elements: buttons } satisfies ActionsBlock]
      : []),
  ];
  const room = BLOCKS_MAX - top.length - tail.length;
  const body = card.blocks.map(blockOf);
  return [...top, ...(body.length > room ? body.slice(0, room) : body), ...tail];
}

/** A message carrying the card, as `chat.postMessage`, `chat.update`, and a response URL take it. */
export const messageOf = (card: ChatCard) => ({ text: card.summary, blocks: blocksOf(card) });
