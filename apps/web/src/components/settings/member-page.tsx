import { emailStateText } from "@ofrecord/schemas/email-addresses";
import { Button } from "@ofrecord/ui/components/button";
import { useQuery, useSuspenseQuery } from "@tanstack/react-query";
import { Link, useNavigate } from "@tanstack/react-router";
import { useRef, useState } from "react";
import { NotHere } from "@/components/empty-states";
import { type Fact, Facts } from "@/components/facts";
import { Section } from "@/components/section";
import { PageHeading } from "@/components/shell/page-header";
import { textLink } from "@/components/tab-link";
import { apiFetch } from "@/lib/api";
import { formatAgo, formatDate, formatInstant } from "@/lib/format";
import { keys } from "@/lib/keys";
import { lastSeenText, memberStatusNames, standingOf } from "@/lib/members";
import { mayRun, useSession } from "@/lib/session";
import { grantList, type Member, memberList, projectList, roleList } from "@/lib/tables";
import { REMOVED_HEADING, RemoveMember } from "./members";
import { RoleChips } from "./role-chips";
import { SettingsLayout } from "./settings-layout";

const HEADING = "member-heading";

/**
 * One member's page (admin walkthrough 3.7), opened from their row as Slack and Google Workspace
 * open a person: who they are and where they stand, every role as the same chips the row has, what
 * was done to them lately from the audit log, and Remove, which says first what it changes.
 */
export function MemberPage({ memberId }: { memberId: string }) {
  const member = useSuspenseQuery({
    ...memberList,
    select: (page) => page.items.find((m) => m.id === memberId),
  }).data;
  if (!member)
    return (
      <SettingsLayout section="Members">
        <NotHere title="This member was not found" level={2} />
      </SettingsLayout>
    );
  return <MemberSettings member={member} />;
}

type MemberRow = Member;

function MemberSettings({ member }: { member: MemberRow }) {
  const session = useSession();
  const navigate = useNavigate();
  const roles = [...useSuspenseQuery(roleList).data.items].sort((a, b) =>
    a.name.localeCompare(b.name),
  );
  const grants = useSuspenseQuery(grantList).data.items.filter((g) => g.member_id === member.id);
  const projects = useSuspenseQuery(projectList).data.items;
  const [removing, setRemoving] = useState(false);
  const removeButton = useRef<HTMLButtonElement>(null);
  const you = member.actor_id === session.actor.id;
  const standing = standingOf(member);
  const facts: Fact[] = [
    ["Email", member.email],
    ["Status", standing ?? memberStatusNames[member.status]],
    ["Joined", member.joined_at ? formatDate(member.joined_at) : "Not yet"],
    ...(session.permissions.organization.includes("org.members.manage")
      ? ([["Last seen", lastSeenText(member)]] as Fact[])
      : []),
    ...(member.away_until ? ([["Away until", formatDate(member.away_until)]] as Fact[]) : []),
  ];
  return (
    <SettingsLayout section="Members" page={member.display_name}>
      <div className="flex flex-wrap items-center gap-2">
        <PageHeading id={HEADING}>
          {member.display_name}
          {you && <span className="font-normal text-muted-foreground"> (you)</span>}
        </PageHeading>
        {mayRun(session, "remove-member") && member.status !== "removed" && (
          <Button
            ref={removeButton}
            variant="ghost"
            size="sm"
            touch
            className="ml-auto"
            onClick={() => setRemoving(true)}
          >
            {member.status === "invited" ? "Cancel invitation" : "Remove"}
          </Button>
        )}
      </div>
      {member.email_state && (
        <p className="text-sm text-destructive">{emailStateText[member.email_state]}</p>
      )}
      <Facts facts={facts} />
      <Section title="Roles" className="group/row">
        <RoleChips
          member={member}
          you={you}
          grants={grants}
          roles={roles}
          projects={projects}
          focusRow={() => document.getElementById(HEADING)}
        />
      </Section>
      {mayRun(session, "list-audit-events") && <History member={member} />}
      <RemoveMember
        member={member}
        open={removing}
        finalFocus={removeButton}
        onClose={() => setRemoving(false)}
        onRemoved={() => {
          setRemoving(false);
          // Back on Members, focus on the group the member went to, as a removal there does.
          void navigate({ to: "/settings/members" }).then(() =>
            requestAnimationFrame(() => document.getElementById(REMOVED_HEADING)?.focus()),
          );
        }}
      />
    </SettingsLayout>
  );
}

/** What was done to them lately, newest first, from the audit log, with the way to the rest. */
function History({ member }: { member: MemberRow }) {
  const events = useQuery({
    queryKey: keys.memberHistory(member.actor_id),
    // What was done to them, and their own renames, which carry no person acted on since a name
    // is one's own (owner, 22 October), among them the name taken from their sign-in (R2-N4).
    queryFn: async ({ signal }) => {
      const [about, renamed] = await Promise.all([
        apiFetch(
          "list-audit-events",
          { affected_actor_id: member.actor_id, direction: "desc", limit: 20 },
          { signal },
        ),
        apiFetch(
          "list-audit-events",
          { actor_id: member.actor_id, kind: "profile.renamed", direction: "desc", limit: 20 },
          { signal },
        ),
      ]);
      const items = [...about.items, ...renamed.items]
        .filter((e, at, all) => all.findIndex((o) => o.id === e.id) === at)
        .sort((a, b) => b.occurred_at.localeCompare(a.occurred_at))
        .slice(0, 20);
      return { items };
    },
  });
  const items = events.data?.items ?? [];
  return (
    <Section title="History">
      {events.isPending ? (
        <p className="text-sm text-muted-foreground">Reading the audit log…</p>
      ) : items.length === 0 ? (
        <p className="text-sm text-muted-foreground">Nothing recorded about them yet.</p>
      ) : (
        <ol aria-label="History" className="flex flex-col gap-1 text-sm">
          {items.map((e) => (
            <li key={e.id} className="flex flex-wrap gap-x-3">
              <time
                dateTime={e.occurred_at}
                title={formatInstant(e.occurred_at)}
                className="w-28 shrink-0 text-muted-foreground tabular-nums"
              >
                {formatAgo(e.occurred_at)}
              </time>
              <span className="min-w-0 flex-1">{e.text}</span>
            </li>
          ))}
        </ol>
      )}
      <Link
        to="/settings/audit-log"
        search={{ q: member.display_name }}
        className={`${textLink} self-start text-sm`}
      >
        Open in the audit log
      </Link>
    </Section>
  );
}
