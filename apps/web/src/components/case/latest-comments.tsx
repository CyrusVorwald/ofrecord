import type { ReactNode } from "react";
import { ActorName } from "@/components/actor-name";
import { formatAge, formatDateTime } from "@/lib/format";
import { useSession } from "@/lib/session";
import type { Comment } from "@/lib/tables";
import { CommentBody } from "./comment-body";

/**
 * The case's newest comments, each by its author and how long ago, its body cut to three lines,
 * then `more`, the way to the rest.
 */
export function LatestComments({ comments, more }: { comments: Comment[]; more: ReactNode }) {
  const reader = useSession().actor.id;
  return (
    <section aria-label="Latest comments" className="flex flex-col gap-2">
      <ul className="flex flex-col gap-2">
        {comments.map((comment) => (
          <li key={comment.id} className="flex flex-col gap-0.5 border-l-2 pl-3">
            <p className="flex gap-1.5 text-xs text-muted-foreground">
              <span className="font-medium text-foreground">
                <ActorName id={comment.author_actor_id} />
              </span>
              <time dateTime={comment.created_at} title={formatDateTime(comment.created_at)}>
                {formatAge(comment.created_at)}
              </time>
            </p>
            <div className="line-clamp-3">
              <CommentBody body={comment.body ?? ""} readerId={reader} />
            </div>
          </li>
        ))}
      </ul>
      {more && <p className="text-sm">{more}</p>}
    </section>
  );
}
