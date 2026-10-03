import { createFileRoute } from "@tanstack/react-router";
import { MembersError, MembersPage, MembersSkeleton } from "@/components/settings/members";
import { administers } from "@/lib/session";
import { grantList, memberList, roleList } from "@/lib/tables";

/** Who is in the organization, inviting someone, and granting and revoking roles. */
export const Route = createFileRoute("/_app/settings/members")({
  loader: async ({ context: { queryClient, session } }) => {
    if (!administers(session)) return;
    await Promise.all([
      queryClient.ensureQueryData(memberList),
      queryClient.ensureQueryData(roleList),
      queryClient.ensureQueryData(grantList),
    ]);
  },
  pendingComponent: MembersSkeleton,
  errorComponent: MembersError,
  component: MembersPage,
});
