import type { CaseDetail } from "@ofrecord/schemas";
import { Button } from "@ofrecord/ui/components/button";
import { cn } from "@ofrecord/ui/lib/utils";
import { BellIcon, BellOffIcon } from "lucide-react";
import { useState } from "react";
import { KeyTip } from "@/components/key-tip";
import { type Action, bind } from "@/lib/actions";
import { FOLLOWING_VIEW } from "@/lib/case-list";
import { keys } from "@/lib/keys";
import { announce } from "@/lib/title";
import { say } from "@/lib/toasts";
import { refusedSentence, scopes, useShown, useUndoableWrite } from "@/lib/writes";

/** Follow or unfollow the case shown: Linear's ⇧S subscribes to an issue. */
export const FOLLOW_KEY = bind("S", { shift: true });

/** What following does, said where the act is offered. */
const FOLLOWING = "Its decisions and comments reach your Inbox.";

/**
 * Whether the reader follows the case, and the act that changes it (wave 7, daily walkthrough
 * D-7): a soft write of the reader's own, shown at once while it is sent, the change the server
 * answers then read again with the case. From a key or the palette, where the reader may not see
 * the control, a toast says it with Undo, which does the other; a press on the control itself is
 * seen where it is made and says nothing (interaction standard FB-1). Refused or offline, the bell
 * flips back and the server's sentence is said in a toast, since a bell alone has no line beside it
 * (FB-3's exception for a toggle drawn as an icon alone).
 */
export function useFollow(detail: CaseDetail) {
  const caseId = detail.case.id;
  const body = { project_id: detail.case.project_id, case_id: caseId };
  const number = detail.case.number;
  const followingView = { project_id: detail.case.project_id, view: FOLLOWING_VIEW };
  // What the reader asked for while it is sent; the case read again then holds it.
  const [asked, setAsked] = useState<{ want: boolean; was: boolean }>();
  // Follow and Unfollow share the case's scope, so they reach the server in the order pressed.
  // Written inline, so a key the write does not read fails to compile.
  // Each also reads again whether the Project's Following View shows (lib/shown-views.ts).
  const follow = useUndoableWrite("follow-case", {
    invalidates: [keys.caseDetail(caseId), keys.lists("view-shown", followingView)],
    scope: scopes.follow(caseId),
  });
  const unfollow = useUndoableWrite("unfollow-case", {
    invalidates: [keys.caseDetail(caseId), keys.lists("view-shown", followingView)],
    scope: scopes.follow(caseId),
  });
  const shown = useShown();
  // Once the case is left, `useWrite` itself says the refusal, so it is never said twice.
  const refused = (error: unknown) => {
    setAsked(undefined);
    if (shown.current) say(refusedSentence(error));
  };
  // Held only until the case read again agrees, or the server refused.
  const stale = asked !== undefined && asked.was !== detail.following;
  const following = asked && !stale ? asked.want : detail.following;
  const toggle = (saying: boolean) => {
    const want = !following;
    setAsked({ want, was: detail.following });
    const write = want ? follow : unfollow;
    if (!saying) {
      // The button's name flips silently, so its new state is said politely (review N3).
      announce(want ? `Following Case ${number}` : `Unfollowed Case ${number}`);
      return write.mutate(body, { onError: refused });
    }
    write
      .sendSaying(body, {
        title: want ? `Following Case ${number}` : `Unfollowed Case ${number}`,
        revert: (send) => {
          setAsked({ want: !want, was: want });
          return send(want ? "unfollow-case" : "follow-case", body);
        },
      })
      .catch(refused);
  };
  const label = following ? "Unfollow case" : "Follow case";
  const action: Action = {
    id: "follow-case",
    label,
    key: FOLLOW_KEY,
    scope: "page",
    kind: "soft",
    keywords: ["follow", "unfollow", "subscribe", "unsubscribe", "notifications", "bell"],
    run: () => toggle(true),
  };
  return { following, toggle, label, action };
}

/**
 * Follow or Unfollow as a plain button named by its act, a bell that shows the state: a bell while
 * the reader follows, struck through while they do not, as Linear's subscribe. No pressed state:
 * the name already says what a press does (sweep web f-10, the APG button pattern). `text` shows
 * the act's word beside the bell, as Linear's Activity heading shows Unsubscribe.
 */
export function FollowButton({
  follow,
  text = false,
  className,
}: {
  follow: ReturnType<typeof useFollow>;
  text?: boolean;
  className?: string;
}) {
  const Icon = follow.following ? BellIcon : BellOffIcon;
  const act = follow.following ? "Unfollow" : "Follow";
  const tip = follow.following ? `You follow this case. ${FOLLOWING}` : `Follow: ${FOLLOWING}`;
  return (
    <KeyTip label={tip} bound={FOLLOW_KEY}>
      <Button
        type="button"
        variant="ghost"
        size={text ? "sm" : "icon-sm"}
        touch
        aria-label={text ? undefined : act}
        onClick={() => follow.toggle(false)}
        className={cn("text-muted-foreground", !text && "rounded-full", className)}
      >
        <Icon aria-hidden />
        {text && act}
      </Button>
    </KeyTip>
  );
}
