import type { Input } from "./api";
import type { Comment, CommentSubject } from "./tables";

// A comment sent and not yet answered, which the comment field and the assistant's Share both
// draw in the store at once (web-8, f-6). Types only, so Share's chunk takes nothing more.

/** The comment as posted, shown at once, marked as not yet confirmed. */
export const pendingRow = (
  place: { subject: CommentSubject; projectId: string | undefined },
  input: Input<"create-comment">,
  authorId: string,
): Comment => ({
  id: input.id as string,
  project_id: place.projectId ?? null,
  case_id: null,
  record_id: null,
  ...place.subject,
  parent_comment_id: input.parent_comment_id ?? null,
  body: input.body,
  author_actor_id: authorId,
  channel: "web",
  deleted_at: null,
  deleted_by_actor_id: null,
  edited_at: null,
  created_at: new Date().toISOString(),
  pending: true,
});
