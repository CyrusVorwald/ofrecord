/**
 * A comment's limits, the stored form of a mention, and threads (docs/api-surface.md,
 * Collaboration). It imports nothing, so the browser and the server share it, without zod.
 */

/** The longest comment, in characters: a comment is a remark, and a longer text is a document. */
export const COMMENT_MAX = 10_000;

/** The link scheme a mention names its Actor by, so a mention renders the current name. */
export const MENTION_SCHEME = "actor";

/**
 * A mention as it is stored, `@[Ada Approver](actor:<id>)`: any CommonMark reader shows
 * "@Ada Approver", and the label's markdown characters are escaped so a name reads as typed.
 */
export const mentionMarkdown = (name: string, actorId: string) =>
  `@[${name.replace(/[\\[\]*_`~<>&]/g, "\\$&")}](${MENTION_SCHEME}:${actorId})`;

/**
 * Comments in thread order as threads of one level: each reply under the comment that starts its
 * thread, however deep it was posted, and one whose comment is not among them on its own.
 */
export function threads<C extends { id: string; parent_comment_id: string | null }>(
  comments: readonly C[],
): { comment: C; replies: C[] }[] {
  const list: { comment: C; replies: C[] }[] = [];
  const threadOf = new Map<string, { comment: C; replies: C[] }>();
  for (const c of comments) {
    const parent = c.parent_comment_id ? threadOf.get(c.parent_comment_id) : undefined;
    const thread = parent ?? { comment: c, replies: [] };
    if (parent) parent.replies.push(c);
    else list.push(thread);
    threadOf.set(c.id, thread);
  }
  return list;
}
