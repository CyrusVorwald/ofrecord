Responses Microsoft Graph gives for Teams meetings, their transcripts, Copilot's insights, change
notifications, and calendar views, in the shapes Microsoft's reference pages record (graph-rest-1.0:
onlinemeeting-list, onlinemeeting-list-transcripts, calltranscript-get, callaiinsight-get,
subscription-post-subscriptions, user-list-calendarview, and the change notification payloads).
Ids, names, and words are invented for OfRecord's demo; no tenant was signed in to and no meeting was
recorded. `recording.json` names each meeting's tenant, organizer, join link, and what Graph answers
for it; the `.vtt` files are transcript bodies as `/content?$format=text/vtt` and the unattributed
format return them. The fake Graph (`../fake-graph.ts`) serves them to the adapter's contract test
and to the dev profile's fake Teams.
