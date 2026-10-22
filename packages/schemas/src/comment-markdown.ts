import MarkdownIt, { type Token } from "markdown-it";
import { MENTION_SCHEME } from "./comment-text.ts";
import { citationsIn, isAllowedLink, parseCiteLink, type WrittenCitation } from "./page-text.ts";
import { UUID } from "./uuid.ts";

/**
 * The one markdown configuration a comment is read by (docs/api-surface.md, Collaboration): the
 * editor's parser and serializer, the web app's rows, the emailed page, and the Audit package's PDF
 * all read its tokens, so what any markdown means is decided once. From markdown-it's `zero`
 * preset it enables paragraphs and line breaks, emphasis, strikethrough, code, fenced and indented
 * code, quotes, lists, links, and autolinks. Raw HTML prints as text, entities stay as typed, a link
 * is kept only to `http`, `https`, `mailto`, or an Actor, and a bare `https://` address links.
 */
export const commentMarkdown = new MarkdownIt("zero", { linkify: true }).enable([
  "newline",
  "emphasis",
  "strikethrough",
  "backticks",
  "fence",
  "code",
  "blockquote",
  "list",
  "link",
  "autolink",
  "escape",
  "linkify",
]);
commentMarkdown.linkify.set({ fuzzyLink: false, fuzzyEmail: false });

const MENTION = new RegExp(`^${MENTION_SCHEME}:(${UUID})$`, "i");
/** `isAllowedLink`, under the name the web's comment editor reads. */
export const isCommentLink = isAllowedLink;
commentMarkdown.validateLink = (url) =>
  isAllowedLink(url) || MENTION.test(url) || parseCiteLink(url) !== null;

/** The Actor a `mention` token names. */
export const mentionId = (t: Token): string => (t.meta as { id: string }).id;

/**
 * A link to an Actor with the "@" typed before it becomes one `mention` token naming the Actor; a
 * link to an Actor without it stays a link, and a mention inside code is code.
 */
commentMarkdown.core.ruler.push("mention", (state) => {
  for (const block of state.tokens) {
    const children = block.children ?? [];
    for (let i = 1; i < children.length; i++) {
      const before = children[i - 1];
      if (before?.type !== "text" || !before.content.endsWith("@")) continue;
      const mention = mentionAt(children, i);
      if (!mention) continue;
      before.content = before.content.slice(0, -1);
      const token = new state.Token("mention", "", 0);
      token.meta = { id: mention.id };
      token.content = mention.label;
      children.splice(i, mention.length, token);
    }
  }
});

/**
 * A link to something cited (ADR 0016, section 2), `[label](cite:<kind>/<id>...)`, becomes one
 * `citation` token holding its link and label, so every reader draws it as a citation, not a link.
 */
commentMarkdown.core.ruler.push("citation", (state) => {
  for (const block of state.tokens) {
    const children = block.children ?? [];
    for (let i = 0; i < children.length; i++) {
      const open = children[i];
      const href = open?.type === "link_open" ? (open.attrGet("href") ?? "") : "";
      if (parseCiteLink(href) === null) continue;
      const { label, length } = linkSpan(children, i);
      const token = new state.Token("citation", "", 0);
      token.meta = { href };
      token.content = label;
      children.splice(i, length, token);
    }
  }
});

/** The link a `citation` token cites. */
export const citationHref = (t: Token): string => (t.meta as { href: string }).href;

/** The mention a link to an Actor opening at `i` makes: whom, and its link's span. */
function mentionAt(children: Token[], i: number) {
  const open = children[i];
  const id = open?.type === "link_open" ? MENTION.exec(open.attrGet("href") ?? "")?.[1] : undefined;
  if (!id) return undefined;
  return { id: id.toLowerCase(), ...linkSpan(children, i) };
}

/** A link opening at `i`: its label, the text it holds, and how many tokens it spans. */
function linkSpan(children: Token[], i: number): { label: string; length: number } {
  let close = i + 1;
  while (close < children.length && children[close]?.type !== "link_close") close++;
  const label = children
    .slice(i + 1, close)
    .map((t) => t.content)
    .join("");
  return { label, length: close - i + 1 };
}

export type CommentTag =
  | "p"
  | "ul"
  | "ol"
  | "li"
  | "blockquote"
  | "pre"
  | "code"
  | "strong"
  | "em"
  | "s"
  | "a"
  | "br";

/**
 * A comment as a tree, which each renderer draws as it must (React, escaped HTML, plain text):
 * text, a mention by its Actor's id, or an element with its children.
 */
export type CommentNode =
  | string
  | { mention: string }
  | { citation: string; label: string }
  | { tag: CommentTag; href?: string; start?: number; children: CommentNode[] };

function tree(tokens: Token[]): CommentNode[] {
  const root: CommentNode[] = [];
  const stack: CommentNode[][] = [];
  for (const t of tokens) {
    const top = stack.at(-1) ?? root;
    if (t.nesting === -1) stack.pop();
    // A tight list's paragraphs are hidden: their text sits in the item itself.
    else if (t.nesting === 1) stack.push(t.hidden ? top : opened(top, t));
    else top.push(...leaf(t));
  }
  return root;
}

/** An element its opening token starts, added to `parent`; answers where its children go. */
function opened(parent: CommentNode[], t: Token): CommentNode[] {
  const href = t.attrGet("href");
  const start = Number(t.attrGet("start") ?? 1);
  const children: CommentNode[] = [];
  parent.push({
    tag: t.tag as CommentTag,
    ...(href ? { href } : {}),
    ...(start !== 1 ? { start } : {}),
    children,
  });
  return children;
}

function leaf(t: Token): CommentNode[] {
  switch (t.type) {
    case "inline":
      return tree(t.children ?? []);
    case "text":
      return t.content ? [t.content] : [];
    case "code_inline":
      return [{ tag: "code", children: [t.content] }];
    case "fence":
    case "code_block":
      return [{ tag: "pre", children: [{ tag: "code", children: [t.content] }] }];
    case "softbreak":
    case "hardbreak":
      return [{ tag: "br", children: [] }];
    case "mention":
      return [{ mention: mentionId(t) }];
    case "citation":
      return [{ citation: citationHref(t), label: t.content }];
    default:
      return [];
  }
}

export const commentTree = (body: string): CommentNode[] => tree(commentMarkdown.parse(body, {}));

/** The Actors a comment mentions, each once, in the order first mentioned. */
export const mentionIds = (body: string): string[] => [
  ...new Set(
    commentMarkdown
      .parse(body, {})
      .flatMap((block) => block.children ?? [])
      .flatMap((t) => (t.type === "mention" ? [mentionId(t)] : [])),
  ),
];

/** How many citations the comment reader draws in a body. */
const drawnCitations = (body: string) =>
  commentMarkdown
    .parse(body, {})
    .flatMap((block) => block.children ?? [])
    .filter((t) => t.type === "citation").length;

/**
 * The citations a Comment's reader draws, each with its place and label in the body: the cite links
 * the text holds (`citationsIn`) that the Markdown draws as citations, not as code or text. The
 * reader keeps no place for an inline token, so each link is tried by breaking its address alone
 * and seeing whether one citation fewer is drawn. Null when the reader draws a citation the text form does not
 * hold (a label over two lines or over 500 characters, a title, an address in angle brackets), which
 * would otherwise be drawn with no reference and no read check; the editor never writes one.
 */
export function commentCitations(body: string): WrittenCitation[] | null {
  const all = drawnCitations(body);
  const written = citationsIn(body);
  const drawn = written.filter((c) => {
    // Its own link: a cite link's address holds no `](`, so the last one in the match is its own,
    // whatever its label holds.
    const at = body.lastIndexOf("](", c.end - 1) + 2;
    return drawnCitations(`${body.slice(0, at)}x${body.slice(at)}`) === all - 1;
  });
  return drawn.length === all ? drawn : null;
}

const blockTags = new Set<CommentTag>(["p", "ul", "ol", "blockquote", "pre"]);

/** One inline node as plain text: a mention by its name as now, a citation by its label. */
function inlineText(
  n: CommentNode,
  inline: (nodes: CommentNode[]) => string,
  nameOf: (actorId: string) => string,
): string {
  if (typeof n === "string") return n;
  if ("mention" in n) return `@${nameOf(n.mention)}`;
  if ("citation" in n) return n.label;
  if (n.tag === "br") return "\n";
  const text = inline(n.children);
  return n.tag === "a" && n.href && n.href !== text ? `${text} (${n.href})` : text;
}

/**
 * A comment as plain text, a line each, for a notice's quote: a list item after "- " or its number,
 * a quote after "> ", code as typed, a mention as "@" and the name, and a link as its text and then
 * its address in parentheses when they differ.
 */
export function commentPlainText(body: string, nameOf: (actorId: string) => string): string[] {
  const inline = (nodes: CommentNode[]): string =>
    nodes.map((n) => inlineText(n, inline, nameOf)).join("");
  const item = (child: CommentNode[], marker: string) =>
    lines(child).map((l, i) => (i === 0 ? marker : " ".repeat(marker.length)) + l);
  const block = (n: { tag: CommentTag; start?: number; children: CommentNode[] }): string[] => {
    if (n.tag === "blockquote") return lines(n.children).map((l) => `> ${l}`);
    if (n.tag === "pre") return inline(n.children).replace(/\n$/, "").split("\n");
    if (n.tag === "p") return inline(n.children).split("\n");
    const start = n.start ?? 1;
    return n.children.flatMap((li, i) =>
      typeof li === "object" && "tag" in li
        ? item(li.children, n.tag === "ol" ? `${start + i}. ` : "- ")
        : [],
    );
  };
  // A tight list item holds its text itself, beside any list nested in it.
  function lines(nodes: CommentNode[]): string[] {
    const out: string[] = [];
    let run: CommentNode[] = [];
    const flush = () => {
      if (run.length) out.push(...inline(run).split("\n"));
      run = [];
    };
    for (const n of nodes) {
      if (typeof n === "object" && "tag" in n && blockTags.has(n.tag)) {
        flush();
        out.push(...block(n));
      } else run.push(n);
    }
    flush();
    return out;
  }
  return lines(commentTree(body));
}
