# Tenancy and authorization

Organizations isolate; Projects authorize; Roles grant; Shares open narrow windows across those lines. Row-level security (RLS) decides which rows every surface sees, so the web app, REST, MCP, and `query-sql` cannot disagree; operation permissions are checked in the service and eligibility in the engine.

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

| Kind | Authenticates by | Acts within | Reviews and approvals |
|---|---|---|---|
| Member | OIDC session; OAuth as the user for MCP; magic link for one emailed Assignment | Projects granted, per Role | yes, if eligible or acting for an office or under delegation |
| External Participant | magic link for one Assignment or a portal session | Cases shared with them | yes, if eligible and the Share makes the Requirement actable |
| API token | bearer token | the Projects and permissions on the token | never |
| Agent, Automation | internal | the Project that defines them | never; submissions and acknowledgements only |
| System | internal | its Organization | never; it applies start, applicability, and deadline commands |

An MCP session acts as the Member; the client is recorded as the channel, never as the Actor. A magic link authorizes attaching Evidence to and completing one named Assignment.

## Permissions and Roles

Permissions are flat strings. A Role is a named set plus, for eligibility, a group: `{ role: "Legal" }` in a Requirement's assignment policy means any Member holding a Role named Legal in the Project. Permissions answer what an Actor may do to a Case; the assignment policy answers whether they may work toward a given Requirement; the [Case model](case-model.md) names the six kinds of authority a Decision or command can rest on.

| Permission | Grants |
|---|---|
| `org.manage` | Organization settings, edges, branding, Roles |
| `org.members.manage` | invite and remove Members, grant Roles |
| `org.policies.manage` | Organization-level Policies, Objects, Forms, Documents, document types |
| `org.audit.read` | read and export the audit log |
| `project.manage` | Project settings and membership |
| `project.definitions.manage` | Processes and versions, Project-level Objects, Forms, Policies |
| `project.read` | Cases, Records, Documents, history, Evidence, Comments, Views |
| `project.write` | start Cases, set facts, create Documents and Versions, add Evidence, comment, save own Views |
| `project.assignments.complete` | complete Assignments one is eligible for |
| `project.assignments.manage` | reassign any Assignment |
| `project.route` | add, remove, or reopen Requirements; close, reopen, or migrate a Case |
| `project.waive` | waive a `mandatory` or `standard` Requirement |
| `project.override` | supersede a veto (Phase 2) |
| `project.audit_package.generate` | generate Audit packages |
| `project.shares.manage` | grant and revoke Shares (Phase 2) |
| `api.tokens.manage` | create API tokens carrying a subset of one's own permissions (Phase 2) |

Built-in Roles, created with each Organization:

| Role | Permissions |
|---|---|
| Admin | all |
| Member | `project.read`, `project.write`, `project.assignments.complete` |
| Viewer | `project.read`, `project.audit_package.generate` |

Templates create the Roles they name (Legal, Security, Contracts, Approver) with Member permissions; they exist as eligibility groups. Holding `project.assignments.complete` does not make anyone eligible for a Requirement; its assignment policy does. `route`, `waive`, and `override` are held by Admin only until granted. Office authority (Phase 2) comes from `member_offices`: a Member of the office Party holding the Role the assignment policy names.

A Role grant with `project_id` null applies to every Project in the Organization. A grant may name a child Organization across an ownership edge; the Member then acts in the child with that Role, and the parent context is recorded on every write.

## Shares (Phase 2)

A Share opens one Case to one recipient. Ownership never transfers.

| Field | |
|---|---|
| `recipient_kind` | `organization` or `external_participant` |
| `scope.visible_requirement_ids` | Requirements whose Assignments, Decisions, and Evidence the recipient sees |
| `scope.actable_requirement_ids` | subset the recipient may decide, if also eligible |
| `scope.visible_attribute_ids` | Attributes the recipient reads; others are absent, not redacted |
| `scope.comments` | `all` or `none` |

A Share to an Organization requires an edge between the two. A Share to an External Participant requires none; creating an Assignment for an External Participant creates a Share scoped to that Requirement if none exists. Revoking cancels the recipient's open Assignments on the Case. The owner lists every Share on every Case at any time. Shares never cross a deployment.

## Row-level security

Every query runs as `ofrecord_app` with two session settings set by the service per request or job: `app.actor_id` and `app.organization_id` (the Actor's home Organization; null for External Participants). Settings are read with `current_setting(name, true)`, so a request that forgot to set them sees nothing rather than failing open.

Three SQL functions derive id sets from the settings and the grant tables in the same snapshot as the data:

| Function | Returns |
|---|---|
| `visible_organization_ids()` | the home Organization plus every Organization named by one of the Actor's unrevoked Role grants across ownership edges |
| `visible_project_ids()` | Projects covered by the Actor's unrevoked grants: Project grants, and every Project of an Organization where the Actor holds an Organization-wide grant |
| `visible_shared_case_ids()` | Cases with a Share whose `revoked_at` is null and whose recipient is this Actor or the home Organization |

They are single-statement SQL so the planner inlines them, and policies wrap them in a scalar subquery so each is evaluated once per statement. The schema suite asserts from `EXPLAIN` that policies plan as an initial subplan or index condition, never per row. Share scope is stored normalized in `share_requirements(share_id, requirement_id, actable)` and `share_attributes(share_id, attribute_id)` beside the authored JSON; both carry the policy `share_id IN (SELECT id FROM shares)` and so inherit the Share policy.

| Table class | Read | Write |
|---|---|---|
| Organization-scoped (`members`, `roles`, `policies`, `document_types`, Organization-level `objects`, `records` and `documents` with null `project_id`) | `organization_id = ANY(visible_organization_ids())` | home Organization; permission check in the service |
| Project-scoped | `project_id = ANY(visible_project_ids())`, or `case_id = ANY(visible_shared_case_ids())` | `project_id = ANY(visible_project_ids())` |
| `records`, and `attribute_values` keyed by `record_id` | as Project-scoped, with the Share branch through `cases.record_id` | |
| `documents`, `document_versions`, `renditions`, `files` | Project-scoped through the Document, with the Share branch through `evidence` rows on visible Requirements; Files are visible through their Versions | |
| Requirement-scoped under a Share (`case_requirements`, `assignments`, `evidence`, `decisions`) | as Project-scoped, with the Share branch further joined to `share_requirements` on `requirement_id` | Share branch joined to `share_requirements` where `actable`; the recipient writes under its own session |
| Attribute values under a Share | as Project-scoped, with the Share branch further joined to `share_attributes` | |
| `case_history`, `case_milestones` | Project-scoped only; no Share branch. Recipients read history through `decisions`. | INSERT only, by grant |
| `shares` | owner's Project, or `recipient_organization_id = app.organization_id`, or `recipient_actor_id = app.actor_id` | owner's Project |

Project ids imply their Organization, so Project-scoped policies carry no `organization_id` conjunct and a parent Admin with grants over several children reads them in one statement. An External Participant has no home Organization and no grants, so only the Share branch applies. A recipient's completion is written under the recipient's own session through the actable-Requirement write branch, and the history entry's `actor_id` then references an Actor of another Organization; `decisions` carries the display-name snapshot for that reason.

RLS decides rows, not columns. History entries name every open Requirement; the API filters them to visible Requirements for Share recipients. User-supplied filters on text columns cannot be pushed below a policy unless their operators are leakproof, so `query-sql` filters apply after visibility, over the visible rows.

A monitoring parent holds no grant in the child, so the Share branch is its only path to any child row. There is no monitoring predicate to widen.

### `query-sql`

Runs as `ofrecord_sql` against views (`v_cases`, `v_records`, `v_attribute_values`, `v_decisions`, `v_evidence`, `v_policies`) that carry the same policies and expose no internal columns. `ofrecord_sql` has `EXECUTE` revoked on `set_config` and `SET` statements are rejected by a parse gate, so a query cannot change its own session settings. Single statement, statement timeout, row limit. On a deployment with a read replica it connects there.

## Monitoring isolation test

Fixture: Organizations P, owned child C1, monitored child C2, each with one Project, two Cases, three Records, ten Attribute values. C2 shares Case A to P with two visible Attributes. The same rules are expressed as a SpiceDB schema and assertions in `docs/research/authz/`; the two suites must agree.

1. As a P Admin with a grant over C1: every C1 row is returned through SQL, REST, MCP, and `query-sql`, and counts match the fixture.
2. Against C2: exactly Case A, its Record, the two Attributes and their history, Evidence on visible Requirements, no Comments. Everything else is not-found, never forbidden.
3. Revoke the Share: zero C2 rows.
4. As a C2 Member: the Share to P, its scope, and its revocation are listed.
5. A P Viewer with no grant over C1 sees no C1 rows.
