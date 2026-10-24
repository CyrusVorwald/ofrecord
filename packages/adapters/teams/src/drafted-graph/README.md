Drafted, not recorded. Responses Microsoft Graph gives for Teams meetings, their transcripts, Copilot's insights, change
notifications, and calendar views, in the shapes Microsoft's reference pages record (graph-rest-1.0:
onlinemeeting-list, onlinemeeting-list-transcripts, calltranscript-get, callaiinsight-get,
subscription-post-subscriptions, user-list-calendarview, and the change notification payloads).
Ids, names, and words are invented for OfRecord's demo; no tenant was signed in to and no meeting was
recorded. `recording.json` names each meeting's tenant, organizer, join link, and what Graph answers
for it; the `.vtt` files are transcript bodies as `/content?$format=text/vtt` and the unattributed
format return them. The fake Graph (`../fake-graph.ts`) serves them to the adapter's contract test
and to the dev profile's fake Teams.

`mail.json` holds two mailboxes as Graph's `message` and `fileAttachment` resources record them
(graph-rest-1.0: user-list-messages, message-get, message-list-attachments, attachment-get,
whose example 6 is the raw bytes at `$value`, message-delta): a person's own (`reviewer@example.com`, read with their delegated token as `me`)
and the Case mailbox (`cases@example.com`, read with the app's token as `users/{mailbox}`). The
thread from Cedar & Pike is in both, its reply copied to `cases+purchasing-3@example.com`, so the
two reads find one item; its first message carries a planted instruction, to show it reaches the
assistant only as outside text. `teams-messages.json` holds a channel post with replies (one by a
guest of another tenant) and a chat message as chatmessage-get and chatmessage-list-replies
record them, and a team that never consented, which Graph answers 403. Bodies are `uniqueBody` as
text, the way `Prefer: outlook.body-content-type="text"` returns them.

What Graph really answers is kept apart, in `../exchanges/`. That is `graph-meetings.documentation.json`, Microsoft's published examples, until the live check (`pnpm --filter @ofrecord/adapter-teams test:live`) writes `graph-meetings.recorded.json` from a real tenant. A recorded answer that disagrees with a drafted one here is a bug in the draft.
