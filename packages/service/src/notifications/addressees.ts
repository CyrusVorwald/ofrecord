import { sql } from "drizzle-orm";
import type { LoadedCase } from "../cases/load-state.ts";
import { holdersOf } from "../permissions.ts";
import type { OperationContext } from "../registry/definition.ts";
import { rows } from "../session/index.ts";
import { uuidArray } from "../sql.ts";

/**
 * Who a deadline's notice goes to, for the Actors an Assignment asks (ADR 0017, section 8): each
 * person it asks; and where it asks an Actor that is not a person, an Agent, which reads no notice,
 * the people that Actor's Draft would be addressed to (ADR 0013, section 4): the Requirement's
 * escalation, else the Organization's administrators. The Sponsor joins between them when Agents
 * are built. Each once, in the order given.
 */
export function deadlineRecipients(
  asked: readonly string[],
  persons: ReadonlySet<string>,
  addressees: { escalation: readonly string[]; administrators: readonly string[] },
): string[] {
  const people = asked.filter((id) => persons.has(id));
  if (people.length === asked.length) return people;
  const escalation = addressees.escalation.filter((id) => persons.has(id));
  return [...new Set([...people, ...(escalation.length ? escalation : addressees.administrators)])];
}

/** `deadlineRecipients` read from the database: who of `asked` is a person, and the addressees. */
export async function deadlineRecipientsOf(
  ctx: OperationContext,
  loaded: LoadedCase,
  requirementId: string,
  asked: readonly string[],
): Promise<string[]> {
  if (asked.length === 0) return [];
  const escalation = loaded.state.escalationEligibility[requirementId] ?? [];
  const found = await rows<{ id: string }>(
    ctx.tx,
    sql`SELECT id FROM actors WHERE id = ANY(${uuidArray([...asked, ...escalation])}) AND kind IN ('member', 'external_participant')`,
  );
  const persons = new Set(found.map((a) => a.id));
  if (asked.every((id) => persons.has(id))) return [...asked];
  return deadlineRecipients(asked, persons, {
    escalation,
    administrators: await holdersOf(ctx.tx, "org.manage"),
  });
}
