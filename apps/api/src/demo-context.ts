import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { drain, type InProject, type Person, run } from "./demo-common.ts";
import { repoRoot } from "./env.ts";

/**
 * What the Cedar & Pike case has connected from other apps (ADR 0016, section 1; ADR 0014, section
 * 7): the Teams threads, the vendor's mail, and the Slack thread in `dev/context-items.json`, each
 * linked by the reviewer pasting its link, as a person does. The dev profile's fixture connectors
 * answer the links (`context.ofrecord.test`), so nothing calls out.
 */
interface FixtureItem {
  source: string;
  id: string;
}

const fixtureUrl = (i: FixtureItem) =>
  `https://context.ofrecord.test/${i.source}/${encodeURIComponent(i.id)}`;

export async function seedContext(d: InProject, caseId: string, by: Person = "reviewer") {
  const { items } = JSON.parse(
    readFileSync(resolve(repoRoot, "dev/context-items.json"), "utf8"),
  ) as { items: FixtureItem[] };
  for (const item of items)
    await run(d, by, "link-context", {
      project_id: d.projectId,
      case_id: caseId,
      url: fixtureUrl(item),
    });
}

/**
 * The scripted meeting on the Cedar & Pike case (ADR 0018; wave 6, slice E): the reviewer's call
 * with the approver and the vendor, its transcript uploaded as a Teams export would be
 * (`dev/demo-meeting.vtt`), past the 2,500 characters after which the reviewer's case brief is
 * drafted without asking. The meeting started two hours before `now`, the instant the demo is
 * seeded as of. The worker then drafts it, as the reviewer, with the fixture's replies or the
 * deployment's model.
 */
export async function seedMeeting(d: InProject, caseId: string, now: Date) {
  const meeting = await run(d, "reviewer", "create-meeting", {
    project_id: d.projectId,
    case_id: caseId,
    title: "Records retention review with Cedar & Pike",
    starts_at: new Date(now.getTime() - 2 * 3_600_000).toISOString(),
    attendees: [{ actor_id: d.people.approver.actor.id }],
    send_invitation: false,
  });
  await run(d, "reviewer", "upload-transcript", {
    project_id: d.projectId,
    meeting_id: meeting.id as string,
    format: "webvtt",
    body: readFileSync(resolve(repoRoot, "dev/demo-meeting.vtt"), "utf8"),
  });
  await drain(d);
}
