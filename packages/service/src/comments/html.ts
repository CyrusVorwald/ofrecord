import { type CommentNode, type CommentTag, commentTree } from "@ofrecord/schemas/comment-markdown";
import { citationText, parseCiteLink } from "@ofrecord/schemas/page-text";
import { escapeHtml as e } from "../text.ts";

/** On paper a citation is its label and then what it cites, as a printed link is. */
const printedCitation = (href: string, printed: boolean | undefined) => {
  const target = printed ? parseCiteLink(href) : null;
  return target ? ` (${e(citationText(target))})` : "";
};

// Its own function to keep `commentHtml` under the complexity limit.
const attributes = (node: { href?: string; start?: number }) =>
  `${node.href ? ` href="${e(node.href)}"` : ""}${node.start ? ` start="${node.start}"` : ""}`;

/**
 * A comment's markdown as HTML, through the one configuration every reader uses
 * (`@ofrecord/schemas/comment-markdown`): text is escaped at the leaf, as the notices escape, and a
 * mention prints "@" and the Actor's name as it is now. A page whose stylesheet is built from the
 * class names it holds passes `classes` for each element (the emailed page); code inside a code
 * block takes none. On paper (`printed`) a link is its text and then its address, since a printed
 * link cannot be followed. A pure function, so a package rendered twice is the same.
 */
export function commentHtml(
  body: string,
  options: {
    names: (actorId: string) => string;
    classes?: Partial<Record<CommentTag | "mention", string>>;
    printed?: boolean;
  },
): string {
  const classOf = (key: CommentTag | "mention", inPre = false) => {
    const value = inPre ? undefined : options.classes?.[key];
    return value ? ` class="${e(value)}"` : "";
  };
  const html = (node: CommentNode, inPre = false): string => {
    if (typeof node === "string") return e(node);
    if ("mention" in node)
      return `<span${classOf("mention")}>@${e(options.names(node.mention))}</span>`;
    if ("citation" in node)
      return `<span${classOf("mention")}>${e(node.label)}</span>${printedCitation(node.citation, options.printed)}`;
    if (node.tag === "br") return "<br>";
    const inner = node.children.map((c) => html(c, node.tag === "pre")).join("");
    if (node.tag === "a" && options.printed)
      return node.href === node.children.join("") ? inner : `${inner} (${e(node.href ?? "")})`;
    return `<${node.tag}${attributes(node)}${classOf(node.tag, inPre)}>${inner}</${node.tag}>`;
  };
  return commentTree(body)
    .map((node) => html(node))
    .join("");
}
