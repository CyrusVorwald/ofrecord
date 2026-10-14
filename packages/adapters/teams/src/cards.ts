import {
  ActionSet,
  AdaptiveCard,
  Container,
  ExecuteAction,
  Fact,
  FactSet,
  type IAdaptiveCard,
  OpenUrlAction,
  TextBlock,
} from "@microsoft/teams.cards";
import type { ChatAction, ChatBlock, ChatCard } from "@ofrecord/ports";

/**
 * OfRecord's card drawn as an Adaptive Card with Microsoft's Teams SDK card builders (ADR 0014,
 * section 4). Version 1.5, the one Teams supports Universal Actions at
 * (https://learn.microsoft.com/en-us/microsoftteams/platform/task-modules-and-cards/cards/universal-actions-for-adaptive-cards/work-with-universal-actions-for-adaptive-cards):
 * each decision button is an `Action.Execute`, whose press Teams posts as an `adaptiveCard/action`
 * invoke answered with the replacement card, and a card with `refresh` is fetched again when it is
 * shown, so each person sees the current version. The tier 4 confirmation sentence of each button
 * sits right above it. A client too old for `Action.Execute` shows Open in OfRecord in its place,
 * never a button that does nothing. Text a person wrote is escaped, so it reads as written.
 */
const CARD_VERSION = "1.5";
export const CARD_TYPE = "application/vnd.microsoft.card.adaptive";

/** The markdown a TextBlock reads (emphasis, links, code), escaped so a name reads as typed. */
const plain = (s: string) => s.replace(/([\\*_[\]`])/g, "\\$1");

function blockOf(block: ChatBlock) {
  switch (block.kind) {
    case "heading":
      return new TextBlock(plain(block.text), {
        weight: "Bolder",
        size: "Medium",
        wrap: true,
        style: "heading",
      });
    case "text":
      return new TextBlock(plain(block.text), {
        wrap: true,
        ...(block.muted ? { isSubtle: true, size: "Small" as const } : {}),
      });
    case "facts":
      return new FactSet(...block.items.map((f) => new Fact(plain(f.label), plain(f.value))));
    case "links":
      return new Container(
        ...(block.title
          ? [new TextBlock(plain(block.title), { weight: "Bolder", wrap: true })]
          : []),
        ...block.items.map(
          (l) =>
            new TextBlock(
              `[${plain(l.label)}](${l.url})${l.detail ? `  \n${plain(l.detail)}` : ""}`,
              { wrap: true },
            ),
        ),
      );
  }
}

const openAction = (label: string, url: string) => new OpenUrlAction(url, { title: label });

function actionOf(action: ChatAction, fallbackUrl: string | undefined) {
  if (action.kind === "open") return openAction(action.label, action.url);
  const execute = new ExecuteAction({ title: action.label, verb: "decide", data: action.data });
  return fallbackUrl ? execute.withFallback(openAction("Open in OfRecord", fallbackUrl)) : execute;
}

const tones = { default: "Default", good: "Good", attention: "Attention" } as const;

/** The card as Teams draws it, plain JSON. */
export function adaptiveCard(card: ChatCard): IAdaptiveCard {
  const fallbackUrl = card.actions.find((a) => a.kind === "open")?.url;
  const decides = card.actions.filter((a) => a.kind === "decide");
  const body = [
    ...(card.eyebrow
      ? [new TextBlock(plain(card.eyebrow), { size: "Small", isSubtle: true, wrap: true })]
      : []),
    new TextBlock(plain(card.title), {
      size: "Large",
      weight: "Bolder",
      wrap: true,
      style: "heading",
      spacing: "None",
    }),
    ...(card.subtitle
      ? [
          new TextBlock(plain(card.subtitle), {
            size: "Small",
            isSubtle: true,
            wrap: true,
            spacing: "None",
          }),
        ]
      : []),
    ...card.blocks.map(blockOf),
    ...(card.status
      ? [
          new TextBlock(plain(card.status.text), {
            wrap: true,
            weight: "Bolder",
            color: tones[card.status.tone],
          }),
        ]
      : []),
    ...decides.map((d) => new TextBlock(plain(d.confirmation), { wrap: true })),
    ...(card.actions.length
      ? [new ActionSet(...card.actions.map((a) => actionOf(a, fallbackUrl)))]
      : []),
  ];
  const drawn = new AdaptiveCard(...body)
    .withVersion(CARD_VERSION)
    .withFallbackText(card.summary)
    .withMsteams({ width: "full" });
  if (card.refresh)
    drawn.withRefresh({ action: new ExecuteAction({ verb: "refresh", data: card.refresh }) });
  return JSON.parse(JSON.stringify(drawn)) as IAdaptiveCard;
}

/** A message carrying the card, as the Bot Connector takes it. */
export const messageOf = (card: ChatCard) => ({
  type: "message",
  summary: card.summary,
  attachments: [{ contentType: CARD_TYPE, content: adaptiveCard(card) }],
});
