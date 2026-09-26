import type { TableName } from "../grants.ts";
import type { PolicyClass } from "../policies.ts";
import type { SeededRow } from "./fixture.ts";

/**
 * What a session bound to an Actor should see, derived from the recorded rows by the same rules
 * the class policies in policies.ts state. The branches `policyExtras` adds serve unbound sessions
 * and the worker, which these sessions are not; rls.test.ts and immutability.test.ts test those
 * on their own.
 */
export function expectedVisible(
  rows: SeededRow[],
  table: TableName,
  session: {
    actorId: string;
    organizationId: string;
    visibleProjectIds: string[];
  },
  policy: PolicyClass,
): SeededRow[] {
  const home = (r: SeededRow) => r.organizationId === session.organizationId;
  const inProject = (r: SeededRow) =>
    r.projectId !== null && session.visibleProjectIds.includes(r.projectId);
  return rows.filter((r) => {
    if (r.table !== table) return false;
    switch (policy) {
      case "self":
      case "actors":
      case "settings":
      case "organization":
      case "jobs":
        return home(r);
      case "nullable_project":
        return (r.projectId === null && home(r)) || inProject(r);
      case "project":
        return inProject(r);
      case "views":
        return inProject(r) && (r.isShared === true || r.ownerActorId === session.actorId);
      case "files":
        return (
          home(r) &&
          (r.createdByActorId === session.actorId ||
            (r.referencingProjectIds ?? []).some((p) => session.visibleProjectIds.includes(p)))
        );
      case "creator_or_worker":
        return home(r) && r.createdByActorId === session.actorId;
      default:
        throw new Error(`unknown policy class ${policy satisfies never}`);
    }
  });
}
