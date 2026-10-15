import { type SQL, sql } from "drizzle-orm";
import { one, type Tx } from "../session/index.ts";

/**
 * What a held write acts on, named in its confirmation (wave 5 static review A10): a Draft that
 * would revoke a role reads "Revoke the role Reviewer of Riley Requester.", never "Revoke this
 * role.", so the person knows what they send. Each input field that names a target has the words
 * the registry's template uses for it and how to read its name, as the caller reads it.
 */

interface Target {
  /** The words of the confirmation template that stand for the target. */
  words: RegExp;
  /** Its name, read as the caller; `name` is the phrase that replaces the words. */
  query(id: string, input: Record<string, unknown>): SQL;
}

const memberName = (memberId: SQL) =>
  sql`(SELECT a.display_name FROM members m JOIN actors a ON a.id = m.actor_id WHERE m.id = ${memberId})`;

const targets: Readonly<Record<string, Target>> = {
  role_grant_id: {
    words: /\bthis role\b/,
    query: (id) =>
      sql`SELECT 'the role ' || r.name || ' of ' || ${memberName(sql`rg.member_id`)} AS name
            FROM role_grants rg JOIN roles r ON r.id = rg.role_id WHERE rg.id = ${id}::uuid`,
  },
  role_id: {
    words: /\bthis role\b/,
    query: (id, input) =>
      sql`SELECT 'the role ' || r.name || COALESCE(' to ' || ${
        typeof input.member_id === "string" ? memberName(sql`${input.member_id}::uuid`) : sql`NULL`
      }, '') AS name FROM roles r WHERE r.id = ${id}::uuid`,
  },
  member_id: {
    words: /\bthis member\b/,
    query: (id) => sql`SELECT ${memberName(sql`${id}::uuid`)} AS name`,
  },
  delegation_id: {
    words: /\bthis delegation\b/,
    query: (id) =>
      sql`SELECT 'the delegation from ' || f.display_name || ' to ' || t.display_name AS name
            FROM delegations d JOIN actors f ON f.id = d.from_actor_id JOIN actors t ON t.id = d.to_actor_id
           WHERE d.id = ${id}::uuid`,
  },
  actor_id: {
    words: /\bthis person\b/,
    query: (id) => sql`SELECT display_name AS name FROM actors WHERE id = ${id}::uuid`,
  },
  oauth_client_id: {
    words: /\bthis client\b/,
    query: (id) => sql`SELECT name FROM oauth_clients WHERE id = ${id}::uuid`,
  },
  installation_id: {
    words: /\bthis app\b/,
    query: (id) => sql`SELECT name FROM installations WHERE id = ${id}::uuid`,
  },
  rule_id: {
    words: /\bthis rule\b/,
    query: (id) =>
      sql`SELECT 'the rule ' || name AS name FROM permission_rules WHERE rule_id = ${id}::uuid
           ORDER BY version DESC LIMIT 1`,
  },
  webhook_id: {
    words: /\bthis webhook\b/,
    query: (id) =>
      sql`SELECT 'the webhook to ' || url AS name FROM webhooks WHERE id = ${id}::uuid`,
  },
  view_id: {
    words: /\bthe view\b/,
    query: (id) => sql`SELECT 'the view ' || name AS name FROM views WHERE id = ${id}::uuid`,
  },
  document_id: {
    words: /\bthe document\b/,
    query: (id) =>
      sql`SELECT 'the document ' || name AS name FROM documents WHERE id = ${id}::uuid`,
  },
  attribute_id: {
    words: /\bthe attribute\b/,
    query: (id) =>
      sql`SELECT 'the attribute ' || name AS name FROM attributes WHERE id = ${id}::uuid`,
  },
};

/**
 * The confirmation with its target named: the template's words for the first field of the input
 * that names one and resolves, replaced by its name. Unchanged when nothing resolves.
 */
export async function namedConfirmation(
  tx: Tx,
  confirmation: string,
  input: Record<string, unknown>,
): Promise<string> {
  for (const [field, target] of Object.entries(targets)) {
    const id = input[field];
    if (typeof id !== "string" || !target.words.test(confirmation)) continue;
    const found = await one<{ name: string | null }>(tx, target.query(id, input));
    if (found?.name) return confirmation.replace(target.words, found.name);
  }
  return confirmation;
}
