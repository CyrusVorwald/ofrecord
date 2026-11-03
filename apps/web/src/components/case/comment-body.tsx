import { type CommentNode, commentTree } from "@ofrecord/schemas/comment-markdown";
import { parseCiteLink } from "@ofrecord/schemas/page-text";
import { commentClasses } from "@ofrecord/ui/classes/comment";
import { cn } from "@ofrecord/ui/lib/utils";
import { createElement, type ReactNode, useMemo } from "react";
import { ActorName } from "@/components/actor-name";
import { WrittenCitation } from "@/components/citation-link";
import { referenceClasses } from "@/components/pages/reference-classes";

/**
 * A comment's markdown drawn as React elements from the one configuration every reader uses, so
 * nothing is set as HTML. A mention is "@" and the Actor's name as it is now, marked when it names
 * the reader; a link opens in a new tab.
 */
export function CommentBody({ body, readerId }: { body: string; readerId: string }) {
  const tree = useMemo(() => commentTree(body), [body]);
  return createElement("div", { className: commentClasses.body }, ...draw(tree, readerId));
}

/** A citation by its label, opening what it cites (`WrittenCitation`). */
function citation(link: string, label: string): ReactNode {
  const target = parseCiteLink(link);
  return target ? (
    <WrittenCitation target={target} className={referenceClasses}>
      {label}
    </WrittenCitation>
  ) : (
    <span className={referenceClasses}>{label}</span>
  );
}

function draw(nodes: CommentNode[], readerId: string, inCode = false): ReactNode[] {
  return nodes.map((node) => {
    if (typeof node === "string") return node;
    if ("mention" in node)
      return createElement(
        "span",
        {
          className: cn(
            commentClasses.mention,
            node.mention === readerId && commentClasses.mentionOfReader,
          ),
        },
        "@",
        createElement(ActorName, { id: node.mention }),
      );
    if ("citation" in node) return citation(node.citation, node.label);
    if (node.tag === "br") return createElement("br");
    const children = draw(node.children, readerId, node.tag === "pre");
    if (node.tag === "a")
      return createElement(
        "a",
        {
          href: node.href,
          target: "_blank",
          rel: "noopener noreferrer",
          className: commentClasses.a,
        },
        ...children,
      );
    const className =
      node.tag === "code" && inCode
        ? undefined
        : commentClasses[node.tag as keyof typeof commentClasses];
    return createElement(node.tag, { className, start: node.start }, ...children);
  });
}
