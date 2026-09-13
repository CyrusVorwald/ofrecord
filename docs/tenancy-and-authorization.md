# Tenancy and authorization

Organizations isolate; Projects authorize; Roles grant; Shares open narrow windows across those lines. Row-level security (RLS) enforces all of it in the database so the web app, REST, MCP, and `query-sql` cannot disagree.

## Organization tree

| | Ownership edge | Monitoring edge |
|---|---|---|
| Relationship | one legal family: parent to subsidiary to office | different legal entities: pass-through to sub-recipient |
| Parent sees | the child, per an explicit Role grant naming the child | only Cases shared to it, within each Share's scope, plus Submissions received |
| Child sees | its own data | its own data, and exactly what it has shared to whom |
| Created by | parent, accepted by child | proposed by parent, accepted by child; either may revoke |
| Crosses a deployment | never | only via Submissions |

An Organization has at most one ownership parent and any number of monitoring parents. The UI labels the two as "owns" and "monitors". Roll-ups over ownership edges aggregate everything the grant permits; over monitoring edges only shared Cases and Submissions, and the two are never mixed in one number without a label.

## Organization level versus Project level

| Organization-owned, readable in every Project | Project-owned |
|---|---|
| Parties, Policies, Members, Roles, Organization-level Objects and Forms, Report templates | Processes, Cases, Records of Project-level Objects, Views, Reports, Automations, Agents, Shares |

A Project may add its own Policies, Objects, and Forms. Writing to Organization-level things requires an Organization-wide grant.

## Actors

| Kind | Authenticates by | Acts within | Decision Steps |
|---|---|---|---|
| Member | OIDC session; OAuth as the user for MCP; magic link for one emailed Assignment | Projects granted, per Role | yes, if eligible |
| External Participant | magic link for one Assignment or a portal session | Cases shared with them | yes, if eligible and the Share makes the Step actable |
| API token | bearer token | the Projects and permissions on the token | never |
| Agent, Automation | internal | the Project that defines them | never |
| System | internal | its Organization | never; it writes start, route, and migration firings |

An MCP session acts as the Member; the client is recorded as the channel, never as the Actor. A magic link authorizes attaching Evidence to and completing one named Assignment.

## Permissions and Roles

Permissions are flat strings. A Role is a named set plus, for eligibility, a group: `{ role: "Legal" }` in a Step means any Member holding a Role named Legal in the Project.

| Permission | Grants |
|---|---|
| `org.manage` | Organization settings, edges, branding, Roles |
| `org.members.manage` | invite and remove Members, grant Roles |
| `org.policies.manage` | Organization-level Policies, Objects, Forms |
| `org.audit.read` | read and export the audit log |
| `project.manage` | Project settings and membership |
| `project.definitions.manage` | Processes and versions, Project-level Objects, Forms, Policies, migration maps |
| `project.read` | Cases, Records, history, Evidence, Comments, Views |
| `project.write` | start Cases, set Attribute values, attach Evidence, comment, save own Views |
| `project.assignments.complete` | complete Assignments one is eligible for |
| `project.assignments.manage` | reassign or cancel any Assignment; migrate or cancel Cases |
| `project.audit_package.generate` | generate Audit packages |
| `project.shares.manage` | grant and revoke Shares (Phase 2) |
| `api.tokens.manage` | create API tokens carrying a subset of one's own permissions (Phase 2) |

Built-in Roles, created with each Organization:

| Role | Permissions |
|---|---|
| Admin | all |
| Member | `project.read`, `project.write`, `project.assignments.complete` |
| Viewer | `project.read`, `project.audit_package.generate` |

Templates create the Roles they name (Legal, Finance, Approver, Manager) with Member permissions; they exist as eligibility groups. Holding `project.assignments.complete` does not make anyone eligible for a Step; the Step's rules do.

A Role grant with `project_id` null applies to every Project in the Organization. A grant may name a child Organization across an ownership edge; the Member then acts in the child with that Role, and the parent context is recorded on every write.

## Shares (Phase 2)

A Share opens one Case to one recipient. Ownership never transfers.

| Field | |
|---|---|
| `recipient_kind` | `organization` or `external_participant` |
| `scope.visible_step_ids` | Steps whose Assignments, Decisions, and Evidence the recipient sees |
| `scope.actable_step_ids` | subset the recipient may complete, if also eligible |
| `scope.visible_attribute_ids` | Attributes the recipient reads; others are absent, not redacted |
| `scope.comments` | `all` or `none` |

A Share to an Organization requires an edge between the two. A Share to an External Participant requires none; creating an Assignment for an External Participant creates a Share scoped to that Step if none exists. Revoking cancels the recipient's open Assignments on the Case. The owner lists every Share on every Case at any time. Shares never cross a deployment.

## Row-level security

Every query runs as `ofrecord_app` with session settings set by the service at the start of each request or job: `app.actor_id`, `app.organization_id`, `app.project_ids`. Policies read only these. A forgotten `WHERE` returns nothing, not everything.

| Table class | Read | Write |
|---|---|---|
| Organization-scoped | `organization_id = app.organization_id` | same, plus permission check in the service |
| Project-scoped | `organization_id = app.organization_id AND (project_id IS NULL OR project_id IN app.project_ids)`, **or** `EXISTS` an active Share to this Actor or Organization covering the row | own Organization and Project only |
| `shares` | owner's Project, or `recipient_organization_id = app.organization_id`, or `recipient_actor_id = app.actor_id` | owner's Project |
| Append-only | as Project-scoped | INSERT only, by grant |

The Share condition lives inside the RLS policy of each shared table, so base-table queries from any surface return shared rows. Share-scoped column filtering (visible Attributes, Steps) is applied by the policy where the table has the key, and by the service otherwise. When a Share recipient completes a Step, the service performs the firing writes under the owning Organization's session context and records the recipient as Actor.

A monitoring parent has no `app.project_ids` entry for the child and no ownership grant, so the Share condition is its only path to any child row. There is no monitoring predicate to widen.

### `query-sql`

Runs as `ofrecord_sql` against views (`v_cases`, `v_records`, `v_attribute_values`, `v_decisions`, `v_evidence`, `v_policies`) that carry the same policies and expose no internal columns. `ofrecord_sql` has `EXECUTE` revoked on `set_config` and `SET` statements are rejected by a parse gate, so a query cannot change its own session settings. Single statement, statement timeout, row limit. On a deployment with a read replica it connects there.

## Monitoring isolation test

Fixture: Organizations P, owned child C1, monitored child C2, each with one Project, two Cases, three Records, ten Attribute values. C2 shares Case A to P with two visible Attributes.

1. As a P Admin with a grant over C1: every C1 row is returned through SQL, REST, MCP, and `query-sql`, and counts match the fixture.
2. Against C2: exactly Case A, its Record, the two Attributes and their history, Evidence on visible Steps, no Comments. Everything else is not-found, never forbidden.
3. Revoke the Share: zero C2 rows.
4. As a C2 Member: the Share to P, its scope, and its revocation are listed.
5. A P Viewer with no grant over C1 sees no C1 rows.
