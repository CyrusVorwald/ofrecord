# Tenancy and authorization

**Purpose.** Who can see and do what. Organizations isolate; Projects authorize; Roles grant; Shares open narrow windows across those lines. Row-level security (RLS) enforces all of it in the database so that the UI, the REST API, the MCP endpoint, `query-sql`, and the sync stream cannot disagree. Terms are in the [glossary](glossary.md); tables are in the [data model](data-model.md).

## The Organization tree

Organizations form a tree with two edge kinds. The kind lives on the edge (`organization_edges.kind`) and drives everything below.

| | Ownership edge | Monitoring edge |
|---|---|---|
| Relationship | One legal family: parent corporation to subsidiary to office | Different legal entities: pass-through to sub-recipient, funder to grantee |
| Parent sees by default | Everything in the child, filtered by the parent Member's Role | Nothing |
| Parent sees via Share | Not needed | Only Cases shared to it, within the Share's scope |
| Parent sees via Submission | Roll-ups include all child data | Roll-ups include Submissions sent up and shared Cases only |
| Child sees | Its own data; not the parent's | Its own data; exactly what it has shared and to whom |
| Who creates the edge | The parent, with the child's acceptance | The parent proposes, the child accepts; either may revoke |
| Crosses a deployment | Never | Only via Submissions, never via live Shares |

A UI that draws both as parent/child labels them differently: "owns" and "monitors". An Organization may have at most one ownership parent and any number of monitoring parents.

**Roll-up semantics.** `get-rollup` for a parent walks its children along edges of both kinds. Over ownership edges it aggregates every Case and Record the parent Member's Role permits. Over monitoring edges it aggregates only Cases with an active Share to the parent and Submissions received. The two are never mixed in one number without labeling the source.

## Organization level versus Project level

| Owned by the Organization, shared into Projects | Owned by the Project |
|---|---|
| Parties (Records of the built-in Party Object) | Processes and their versions |
| Policies and versions | Cases |
| Members, Roles | Records of Project-scoped Objects |
| Document library (Phase 3) | Reports, Automations, Agents, Views |
| Report templates (Phase 3) | Project-level Objects, Attributes, Forms, Policies |
| Org-level Objects, Attributes, Forms | Shares (owned by the Case's Project) |

A Project may add its own Parties and Policies and may hide Org-level Objects from itself. Org-level things are readable in every Project of the Organization; writing to them requires an Org-scoped Role.

## Actors and how they authenticate

| Actor kind | Authenticates by | Acts within | May complete decision Steps |
|---|---|---|---|
| Member | OIDC through the deployment profile's identity adapter (ADR 0006); session cookie in the web app; OAuth as the user for MCP | Every Project they are a member of, per Role | Yes, if eligible |
| External Participant | Magic link (single action) or magic-link portal session | Only Cases shared with them, within the Share scope | Yes, if eligible and the Share makes the Step actable |
| API token | Bearer token, scoped | The Projects and scopes on the token | **Never** |
| Agent, Automation | Internal identity; runs are started by the service | The Project that defines them | **Never** |
| System | Internal; no credential | Everywhere within its Organization | Never (it fires no decision Steps; it writes start, escalation, and migration firings) |

An MCP session acts as the authenticated Member. The client application is recorded as the channel (`mcp:<client-id>`), never as the Actor. An API token that is used to call a decision-completion endpoint receives a 403 before the engine is reached, and the engine's actor-kind guard would reject it anyway.

## Roles and permissions

Permissions are flat strings. A Role is a named set of them. Roles are defined at Organization level; a Role grant applies either Organization-wide (`project_id` null) or to one Project.

### Permission catalog

| Permission | Meaning |
|---|---|
| `org.manage` | Edit Organization settings, edges, branding; disable tier 4 over MCP |
| `org.members.manage` | Invite, remove, and assign Roles to Members |
| `org.roles.manage` | Create and edit Roles |
| `org.policies.manage` | Create Policies and save versions at Org level |
| `org.objects.manage` | Define Org-level Objects and Attributes |
| `org.parties.manage` | Create and edit Party Records |
| `org.audit.read` | Read the application audit log; export it |
| `project.manage` | Edit Project settings, membership, restrictions |
| `project.processes.manage` | Create Processes, save versions, set migration maps |
| `project.objects.manage` | Define Project-level Objects, Attributes, Forms, Policies |
| `project.records.read` | See Records and Attribute values |
| `project.records.write` | Create Records and set Attribute values |
| `project.cases.read` | See Cases, Stages, history, Evidence, Comments |
| `project.cases.start` | Start a Case |
| `project.cases.migrate` | Migrate a Case to a new version |
| `project.cases.compensate` | Compensate a Decision |
| `project.assignments.complete` | Complete Assignments one is eligible for (task and decision Steps alike; eligibility is the Step rule, this is the floor) |
| `project.assignments.reassign` | Reassign an Assignment where the Step allows it |
| `project.assignments.manage` | Reassign or cancel any Assignment regardless of Step rules; recorded in history |
| `project.evidence.attach` | Attach Evidence to an activation |
| `project.comments.write` | Comment |
| `project.shares.manage` | Grant and revoke Shares |
| `project.audit_package.generate` | Generate Audit packages |
| `project.reports.read`, `project.reports.manage` | Run and save Reports (Phase 2) |
| `project.automations.manage`, `project.agents.manage` | Phase 3 |
| `project.views.manage` | Save shared Views |
| `api.tokens.manage` | Create API tokens with a subset of one's own permissions |

### Built-in Roles

Created with every Organization; editable copies can be made, built-ins cannot be changed.

| Permission | Org Admin | Project Owner | Reviewer | Requester | Viewer |
|---|---|---|---|---|---|
| `org.*` | all | — | — | — | — |
| `project.manage` | yes | yes | — | — | — |
| `project.processes.manage` | yes | yes | — | — | — |
| `project.objects.manage` | yes | yes | — | — | — |
| `project.records.read` | yes | yes | yes | own only | yes |
| `project.records.write` | yes | yes | yes | own only | — |
| `project.cases.read` | yes | yes | yes | own only | yes |
| `project.cases.start` | yes | yes | yes | yes | — |
| `project.cases.migrate` | yes | yes | — | — | — |
| `project.cases.compensate` | yes | yes | — | — | — |
| `project.assignments.complete` | yes | yes | yes | yes | — |
| `project.assignments.reassign` | yes | yes | yes | — | — |
| `project.assignments.manage` | yes | yes | — | — | — |
| `project.evidence.attach` | yes | yes | yes | yes | — |
| `project.comments.write` | yes | yes | yes | yes | — |
| `project.shares.manage` | yes | yes | — | — | — |
| `project.audit_package.generate` | yes | yes | yes | — | yes |
| `project.views.manage` | yes | yes | yes | — | — |
| `api.tokens.manage` | yes | yes | yes | — | — |

"Own only" means Cases the Member started or is a party to, and Records referenced by those Cases. Having `project.assignments.complete` does not make anyone eligible for a Step; the Step's rules do. Org Admin holds every Project permission in every Project by default; a Project can be marked `restricted`, in which case Org Admins see it exists but need an explicit grant to read it.

### Ownership-parent access

A Member of an ownership parent with a Role grant that names a child Organization (or "all owned children") is treated in the child as if they held that Role there, with `channel` and `audit_events` recording the parent context. This is the only way a Member acts in an Organization that is not their own, and it exists only across ownership edges.

## Shares

A Share opens one Case to one recipient. The Case has exactly one owner, the Project it started in; the Share never transfers ownership.

| Field | Meaning |
|---|---|
| `recipient_kind` | `organization` (a tenant on this deployment) or `external_participant` |
| `scope.visible_step_ids` | Steps whose Assignments, Decisions, and Evidence the recipient can see |
| `scope.actable_step_ids` | Subset of visible Steps the recipient may complete, if also eligible under the Step's rules |
| `scope.visible_attribute_ids` | Record and Case Attributes the recipient can read; unlisted Attributes are absent, not redacted |
| `scope.evidence` | `all`, `visible_steps` (Evidence bound to visible Steps only), or `none` |
| `scope.comments` | `all` or `none`; the recipient's own Comments are always visible to them |
| `granted_by`, `granted_at`, `revoked_by`, `revoked_at` | Lifecycle; revocation is immediate and is written to `audit_events` |

To a tenant recipient, the Case appears in their workspace as an inbound Case with a banner naming the owning Organization. To an External Participant it appears on the portal and in emails. Same mechanism, two audiences.

Rules:

- A Share may be created only by an Actor with `project.shares.manage` in the owning Project.
- A Share to an Organization requires an edge between the two Organizations, of either kind. A Share to an External Participant requires none.
- The owning Organization can list every Share on every Case at any time; this list is what "the monitored Organization can see exactly what has been shared" means.
- Revoking a Share cancels the recipient's open Assignments on the Case with reason `share_revoked`, recorded in Case history. Completed Decisions by the recipient remain.
- Shares never cross a deployment boundary. A Share to an Organization on another deployment is refused; the alternative is a Submission (Phase 3).

## Row-level security

Every query runs as `ofrecord_app` with three session settings set by the service layer at the start of each request or job: `app.actor_id`, `app.organization_id`, and `app.project_ids` (the Projects the Actor may read, as a comma-separated list, or `*` for Org-wide readers). RLS policies read these. Nothing else is trusted: an application bug that forgets a `WHERE` clause returns nothing, not everything.

### Policy shapes by table class

| Table class | Read predicate | Write predicate |
|---|---|---|
| Organization-scoped (`organizations`, `members`, `roles`, `policies`, Org-level `objects`) | `organization_id = app.organization_id`, or `organization_id` is an ownership descendant of it and the Actor holds a parent grant | Same, plus the permission check done in the service |
| Project-scoped (`records`, `cases`, `assignments`, `evidence`, `comments`, `firing_log`, `attribute_values`, ...) | `organization_id = app.organization_id AND project_id IN app.project_ids`, **or** the row is reachable through an active Share to this Actor or Organization within the Share's scope | Own Organization and Project only; Share-based writes are limited to Assignments, Evidence, Form responses, and Comments on actable or visible Steps |
| Share-scoped columns | Attribute values are filtered by `attribute_id IN scope.visible_attribute_ids` when access is via Share; Evidence by Step; Comments by `scope.comments` | |
| Append-only (`firing_log`, `decisions`, `audit_events`) | As Project-scoped | INSERT only, by grant (ADR 0001) |
| Cross-Organization (`organization_edges`) | Either side of the edge | Parent side proposes; child side accepts |

The Share predicate is implemented as a security-barrier view per shared table class, joined to `shares` on `case_id` and filtered by `revoked_at IS NULL`. It is the only path by which cross-Organization reads are permitted, and it is tested against every table it covers.

### Monitoring parents

There is no monitoring predicate. A monitoring parent has no row in `app.project_ids` for the child and no ownership grant, so the only path to any child row is the Share view. This is deliberate: "monitoring parent sees only shared data" is the absence of a rule, not the presence of one, so it cannot be widened by accident.

### `query-sql`

Read-only SQL runs as a further-restricted role, `ofrecord_sql`, against a schema of views (`v_cases`, `v_records`, `v_attribute_values`, `v_decisions`, `v_evidence`, `v_policies`, ...) that carry the same session settings and the same RLS predicates. The views expose no internal columns (`state`, `state_before`, `state_after`). Statement timeout and row limits are set per tier. On a deployment with a read replica, `ofrecord_sql` connects there (ADR 0004).

### Sync stream

The delta endpoint and any replication proxy (ADR 0003) filter with the same session settings against the same views. A parity test suite runs every RLS test twice, once through SQL and once through the sync path, and fails if the two return different row sets.

## Acceptance criterion: monitoring isolation

The brief's ninth criterion: a monitoring-edge parent cannot see any Case, Record, or Attribute of a child that has not been shared with it, via UI, API, MCP, or SQL; an ownership-edge parent can, subject to Role. Tests, all in the RLS suite:

1. Fixture: Organizations P (parent), C1 (owned child), C2 (monitored child). Each child has one Project, two Cases, three Records, ten Attribute values. C2 shares Case A to P with two visible Attributes and Evidence `visible_steps`.
2. As a P Org Admin with an ownership grant over C1: every C1 row is readable through SQL, REST `list-cases`, `list-records`, `get-record-history`, MCP tool calls, and `query-sql`. Row counts match the fixture exactly.
3. As the same Member against C2: exactly one Case (A), its Record, the two visible Attribute values and their history, Evidence bound to visible Steps, and no Comments. Every other C2 row returns not-found (never forbidden, which would confirm existence).
4. Revoke the Share: the same queries return zero C2 rows.
5. As a C2 Member: `list-shares` on Case A shows the Share to P with its scope and its revocation.
6. The sync-path parity test replays 2 through 4 against the delta endpoint.
7. A Viewer in P with no grant over C1 sees no C1 rows (Role applies over ownership edges).

## Related

- [Glossary](glossary.md), [Data model](data-model.md), [Security](security.md), [API surface](api-surface.md)
- ADR 0001 (grants), ADR 0003 (sync parity), ADR 0006 (identity adapters)
