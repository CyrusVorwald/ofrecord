# Tenancy and authorization

Organizations isolate; Projects authorize; Roles grant; Shares open narrow windows across those lines. Row-level security (RLS) decides which rows every surface sees, so the web app, REST, MCP, and `query-sql` cannot disagree; operation permissions are checked in the service and eligibility in the engine.

## Organization tree

| | Ownership edge | Monitoring edge |
|---|---|---|
| Relationship | one legal family: parent to subsidiary to office | different legal entities: pass-through to sub-recipient |
| Parent sees | the child, per an explicit Role grant naming the child | only Cases shared to it, within each Share's scope, plus Filings received |
| Child sees | its own data | its own data, and exactly what it has shared to whom |
| Created by | parent, accepted by child | proposed by parent, accepted by child; either may revoke |
| Crosses a deployment | never | only via Filings |

An Organization has at most one ownership parent and any number of monitoring parents. The UI labels the two as "owns" and "monitors". Roll-ups over ownership edges aggregate everything the grant permits; over monitoring edges only shared Cases and Filings, and the two are never mixed in one number without a label.

## Organization level versus Project level

| Organization-owned, readable in every Project | Project-owned |
|---|---|
| Parties, Policies, Members, Roles, Organization-level Objects and Forms, Report templates | Processes, Cases, Records of Project-level Objects, Views, Reports, Automations, Agents, Shares |

A Project may add its own Policies, Objects, and Forms. Writing to Organization-level things requires an Organization-wide grant. A Party's name reaches the titles of the Cases whose Record references it, in every Project ([Data model](data-model.md), Projections): renaming it retitles them as the System, so the person renaming need not read them.

## Actors

| Kind | Authenticates by | Acts within | Reviews and approvals |
|---|---|---|---|
| Member | OIDC session; OAuth as the user for MCP; magic link for one emailed Assignment. An invited Member has an email and no claims; the first sign-in whose provider vouches for that email takes the invitation and records the claims, and a decision from an emailed link does not | Projects granted, per Role | yes, if eligible; for an office or under delegation (2) |
| External Participant (2) | magic link for one Assignment; a portal session (later) | the Requirements their Assignments name | no; submissions and acknowledgements they are asked on, where `identity_external` is `magic-link` |
| API token (2) | bearer token | the Projects and permissions on the token, intersected with the owner's current grants | never |
| App Actor (2, built in wave 5) | its Installation's bearer token, got by the client credentials grant with its client secret or an assertion signed by its own key | the Projects chosen at install, through actor grants, and the operations granted ([ADR 0014](adr/0014-integrations-and-the-extension-platform.md), section 1) | never; submissions and acknowledgements only where the Requirement's assignment names its App (`{ app }`) |
| Agent, Automation (3) | internal | the Project that defines them | never; submissions and acknowledgements only |
| Check Actor (A) | internal; one per Organization, with a session of its own and one actor grant | Requirements that carry a Check whose setting in force is `decide` | never; submissions and acknowledgements only, and only the satisfying Outcome |
| System | internal | its Organization | never; it records re-evaluations and deadline events, adds an acknowledgement Requirement when a job fails, sends notices, and, for a Project that watches single audits, sets the facts the FAC reports, never over a person's value, and starts a subrecipient's next Audit year Case when its fiscal year ends where the Project allows it ([Public records plan](public-records-plan.md)) |

An MCP session acts as the Member; the client is recorded as the channel, never as the Actor. Every history entry records its subject, the Actor whose grants the command ran under, apart from its actor, the Actor that issued it (A). A magic link authorizes deciding one named Assignment; attaching Evidence from the emailed page runs the same command under that link. An External Participant's link is resolved, its page read, and its commands run under the owning Organization's System session with the participant recorded as actor; a session bound to the participant reads nothing.

## Permissions and Roles

Permissions are flat strings and answer what an Actor may do to a Case. A Role is a named set of permissions and also an eligibility group: `{ role: "Legal" }` in an assignment policy means any Member holding a Role named Legal in the Project who can read the Case. The [Case model](case-model.md) names the kinds of authority a command can rest on.

**Eligibility.** A Role pool asks only the holders of its Role who can read the Case: those who hold `project.cases.read_all` through a grant covering the Project, or who started it. So the purchase request's documents Requirement, a pool on the Requester Role, asks the requester who started the Case and no other requester. A Case an administrator or an integration starts for someone else asks no requester, and says no one is able to act on it, until an inline Requirement names one; a requested-for field is not in Phase 1. A `members` policy names its people, and being asked lets them read the Case.

**Delegation** (Phase 2). A Member delegates in one Project, for some Requirement kinds and a period, to a Member who holds `project.cases.read_all` and `project.assignments.complete` there, so row-level security needs no change. One requester cannot cover for another, since the purchase request's Requester Role reads only its own Cases. A delegation holds only while its delegate holds both, read at the Case, so a delegate who loses either stops deciding for others at once. Reviews, approvals, and submissions are delegable; an acknowledgement is a personal attestation and stays personal. A Member delegates their own decisions, and a holder of `project.assignments.manage` may delegate for another Member, as for an absence, but never to themselves. The delegator or a holder of `project.assignments.manage` revokes a delegation; the delegate declines by asking them.

| Permission | Grants |
|---|---|
| `org.manage` | Organization settings, edges, branding, Roles; create Projects |
| `org.members.manage` | organization administration: invite and remove Members, grant and revoke any Role anywhere in the Organization |
| `org.definitions.manage` | Organization-level Policies, Objects, Forms, Documents, document types |
| `org.audit.read` | read and export the audit log |
| `org.records.manage` (wave 6) | records officer: place and release legal holds, and export what a hold covers, each act audited ([ADR 0018](adr/0018-meetings.md), section 8) |
| `project.manage` | rename and archive the Project; invite Members into it; grant and revoke Roles in it that carry no `org.*` permission; delete anyone's comment in it |
| `project.definitions.manage` | Processes and versions, Project-level Objects, Forms, Policies |
| `project.read` | own Cases (those one started or is or was asked on) and what belongs to them, with the Records and Documents they name; the Records and Documents one created; Views; save own private Views |
| `project.cases.read_all` | every Case of the Project, not only one's own, and what belongs to them |
| `project.write` | start Cases, set facts, create Documents and Versions, add Evidence, comment and delete own comments, share own Views and change or delete own shared ones |
| `project.assignments.complete` | decide Assignments one is eligible for |
| `project.assignments.manage` | reassign any Assignment |
| `project.route` | add, remove, or reopen Requirements; close, reopen, or migrate a Case |
| `project.waive` | waive a `mandatory` or `standard` Requirement |
| `project.audit_package.generate` | generate Audit packages |
| `project.override` (2) | supersede a veto |
| `project.shares.manage` (2) | grant and revoke Shares |
| `api.tokens.manage` (2) | create API tokens carrying a subset of one's own permissions |

Built-in Roles, created with each Organization:

| Role | Permissions |
|---|---|
| Admin | `org.manage`, `org.members.manage`, `org.definitions.manage`, `org.audit.read`, `org.records.manage` (wave 6), `project.manage`, `project.definitions.manage`, `project.read`, `project.cases.read_all`, `project.write`, `project.assignments.complete`, `project.assignments.manage`, `project.route`, `project.waive`, `project.audit_package.generate`, `project.override` (2), `project.shares.manage` (2), `api.tokens.manage` (2) |
| Contributor | `project.read`, `project.cases.read_all`, `project.write`, `project.assignments.complete` |
| Project admin | Contributor's, and `project.manage` |
| Viewer | `project.read`, `project.cases.read_all`, `project.audit_package.generate` |

A built-in Role's permissions are written once, when its Organization is created; a permission added to Admin's list later reaches existing Organizations by a data migration.

Templates create the Roles they name with the permissions the template gives each. A template never changes a Role the Organization already has: a Role of that name keeps its own permissions. The purchase request's Finance, Legal, and Approver Roles take Contributor's permissions; its Requester Role takes them without `project.cases.read_all`, so a requester reads their own Cases and the reviewers, approvers, and administrators read them all. `route` and `waive` are held by Admin only until granted.

A Role grant names the Organization it is granted in: the Member's own, or an owned descendant reached by accepted, unrevoked ownership edges. With `project_id` null it applies to every Project in that Organization. Office authority (2) comes from `member_offices`: a Member of the office Party holding the Role the assignment policy names.

The Check Actor (A), the one Actor that is not a Member and holds permissions, holds them through actor grants, `actor_grants`: one Actor, one permission, the Organization it is granted in, and one Project, revocable like a Role grant. The table's insert policy and a trigger refuse a grant to any other Actor, and the visibility functions and the service read actor grants of the Check Actor only, beside Role grants. It holds `project.assignments.complete` in each Project where a Process version sets a Check to `decide`, granted once per Project with the first such version, so it sees those Projects and no other. Its jobs run under a session bound to it, never the System Actor's: the transaction's settings name it, with no `sessions` row, since it signs in nowhere.

## Administration

Organization administration is `org.members.manage` held Organization-wide. Project administration is `project.manage` in a Project: its holder invites Members into that Project and grants and revokes Project grants there, but never of a Role that carries an `org.*` permission. A Role with an organization permission is granted Organization-wide only, so `grant-role` and `invite-member` answer 400 to a Project grant of Admin, whoever asks: "Admin is granted across the organization." The built-in Project admin Role is the project administrator: Contributor's permissions and `project.manage`. A grant, a revocation, and a removal each enqueue a repair of the open Cases they touch, run as the System once the change commits; only an active Member's change does. So a project administrator who reads none of the Project's Cases still changes who they ask.

- **Members.** `invite-member` creates an invited Member with its grants; the Member becomes active on the first sign-in that vouches for the email. An email that is already an active Member answers 409 naming them; one still invited is invited again, with the grants asked for added. A removed Member's email brings back the same Member and Actor, invited again with the placeholder claims and the grants asked for, so their history stays with one Actor; their display name is kept. Bringing a removed Member back takes `org.members.manage`. `remove-member` sets the status to removed, revokes every grant and every session, and ends their emailed links, which check the status when used. A revocation or removal that would leave no active Member holding `org.members.manage` Organization-wide is refused (`last-administrator`), removing oneself included.
- **External Participants** (2). `invite-external-participant` takes an email and a display name for one Party's Record and creates an Actor of kind `external_participant` in the Organization with its `external_participants` row; it sends nothing, since the participant's first ask is their first email. The same address on the same Party brings back the same Actor, enabled again, with its display name kept; an address invited for another Party, a Member's, an archived Party, and a deployment whose `identity_external` is `none` are refused as [API and MCP surface](api-surface.md), Organization, says, and `invite-member` refuses a participant's address. `disable-external-participant` disables the Actor, revokes their open links, and the repair it enqueues closes their Assignments. A Party's Record lists its people (`get-records-by-ids`, `people`). Both take `org.members.manage`, both are audited, and each enqueues the repair of the open Cases whose Party fact names the Record.
- **Projects.** `create-project` takes a name and a slug, derived from the name when absent; an operator's new Organization starts with none unless one is named, and its administrator, invited, is emailed the invitation. `update-project` renames a Project; its slug never changes. `archive-project` archives it, refused with `project-has-open-cases` while any of its Cases is open, and `restore-project` brings it back. An archived Project is left out of `list-projects` unless asked for; its Cases are read as before and nothing in it changes (`project-archived`): every write that names a Project is refused in an archived one at the registry, and a write that reaches its Project through a row refuses after the read. What is not a record of the Project declares so (`archived: "allowed"`) and runs as before: administering the Project, its Members, and their grants, read markers, Views, which are preferences, and Audit packages, which read its Cases; a definition, Record, or Document of the Organization, which belongs to no Project, is never refused for one.

## Shares (Phase 2)

A Share opens one Case to one recipient. Ownership never transfers.

| Field | |
|---|---|
| `recipient_kind` | `organization` or `external_participant` |
| `scope.visible_requirement_ids` | Requirements whose Assignments, Decisions, and Evidence the recipient sees |
| `scope.actable_requirement_ids` | subset the recipient may decide, if also eligible |
| `scope.visible_attribute_ids` | Attributes the recipient reads; others are absent, not redacted |
| `scope.comments` | `all` or `none` |

A Share to an Organization requires an accepted, unrevoked edge between the two; revoking the edge revokes its Shares. A Share to an External Participant requires none; until Shares are built, an External Participant's scope is the Requirements their Assignments name, and disabling the participant is the revocation; when Shares are built, each such Assignment backfills a Share scoped to its Requirement. Revoking a Share cancels the recipient's open Assignments on the Case. The owner lists every Share on every Case at any time.

## Row-level security

Every query runs as `ofrecord_app` with two session settings set by the service per request or job: `app.actor_id` and `app.organization_id` (the Actor's home Organization; for an External Participant, the inviting Organization, which binds no home: `session_organization_id()` is null for them). Settings are read with `NULLIF(current_setting(name, true), '')`, so a request that forgot to set them, or a pooled connection whose settings were reset, sees nothing. The pair is bound: `app.organization_id` counts only while `app.actor_id` names an enabled Actor of that Organization that is not an External Participant, so a session that pairs one Organization's Actor with another Organization's id sees nothing and writes nothing. Only `organizations` and `actors` read on the raw Organization setting, because the binding is derived from them; they expose the Organization row and Actor display names and nothing more. Settings that serve pages with no session yet: `app.organization_slug`, honored only by the `organizations` read policy and only before a session is bound; `app.idp_issuer` and `app.idp_subject`, which show a sign-in exactly the Member with those claims; `app.session_token_hash`, which shows a request exactly the session its cookie names; and `app.magic_link_hash`, which shows an emailed-link page exactly the link with that hash. A sign-in failure may be recorded in `audit_events` under the Organization's system Actor before a session exists. `app.worker` lets a worker session read `events` and read, claim, and delete completed `jobs` across Organizations, read and delete expired `sessions`, `magic_links`, and `idempotency_keys`, read and delete expired `pending_uploads`, so it can sweep abandoned uploads and drop the rows of confirmed ones, and read every `organizations` row and its `organization_settings`, so it can tell each Organization of a raised profile ceiling (A), which it records under that Organization's System Actor; a job's Organization never changes. A job's work runs under a bound session as its Organization's system Actor, which sees every Project of that Organization and nothing of another. No SQL function runs with definer rights to look rows up for an unauthenticated caller.

Three functions (the third Phase 2, with Shares) return id arrays from the settings and the grant tables in the same snapshot as the data:

| Function | Returns |
|---|---|
| `visible_organization_ids()` | the home Organization plus every Organization in which the Actor holds an unrevoked Role grant; Phase 2 adds, with the edges, that it is reached from the home Organization by accepted, unrevoked ownership edges |
| `visible_project_ids()` | Projects covered by those grants: Project grants, and every Project of an Organization where the Actor holds an Organization-wide grant; every Project of the session Organization when the bound Actor is its system Actor |
| `visible_shared_case_ids()` (2) | Cases with a Share whose `revoked_at` is null, whose recipient is this Actor or the home Organization, and whose Organization recipient still has an accepted, unrevoked edge to the owner |

A fourth, `permitted_project_ids(permission)`, returns the Projects where the bound Actor holds a permission through an active grant covering them (the System Actor holds every one in its Organization). It serves the policies that depend on a permission rather than on visibility, such as `views`, is wrapped in a scalar subquery like the others, and runs with invoker rights, reading the grant tables under their own policies. A fifth, `own_case_ids()`, returns the Cases of the session Organization the bound Actor participates in, in the same way: those it started, was named on by an Assignment, or decided on, and for the Check Actor (A), which is asked on nothing and decides only from runs, those a run of a Check whose setting in force is `decide` joined. It reads them from `case_participants`, not from `cases` or `assignments`, whose read policies call it, so a read would recurse; and since no role may bypass row-level security, a definer-rights function is no way around that. Triggers on `cases`, `assignments`, `decisions`, and `check_runs` write the table, with invoker rights, as each row is inserted, and nothing else may: its insert policy holds only inside a trigger. Each participant takes the id of the row it came from.

The grant tables the functions read (`members`, `role_grants`, `projects`, `case_participants`, and in Phase 2 `organization_edges`, `shares`, `share_requirements`, `share_attributes`) carry policies keyed on the bound session Organization and never call the set functions; `case_participants` shows a session its own rows only. `role_grants` also shows a Member their own grants wherever granted, so Phase 2 grants in owned descendants are visible to their holder without a policy change. Removed Members and disabled Actors hold no visibility, whatever grants remain. Policies wrap every session function, `app_actor_id()`, `app_organization_id()`, and `app_is_worker()` included, in a scalar subquery so it is evaluated once per statement, never once per row; the schema suite asserts from `EXPLAIN` that each one plans as an initial subplan and that none appears in a condition evaluated per row. A plan never prints a WITH CHECK condition, so the suite also refuses any subplan that reads a column of the row, which would run once per row. The session functions are PL/pgSQL, which plans a body once per connection: a SQL function with a `SET` clause is never inlined and is planned again on every call, which cost every policy a millisecond or more per statement. The schema suite holds that no SQL function remains.

Every Share branch in the table below is Phase 2, with Shares; until then a row is read through its Project and Case alone.

| Table class | Read | Write |
|---|---|---|
| Organization-scoped (`roles`, `document_types`, and the `objects`, `records`, `documents`, `forms`, and `policies` with null `project_id`) | `organization_id = ANY(visible_organization_ids())` | home Organization; permission check in the service |
| Project-scoped | `project_id = ANY(visible_project_ids())`, or `case_id = ANY(visible_shared_case_ids())` | `project_id = ANY(visible_project_ids())` |
| `records`, and `attribute_values` keyed by `record_id` | as Project-scoped, with the Share branch through `cases.record_id` | |
| Requirement-scoped under a Share (`case_requirements`, `assignments`, `evidence`, `decisions`) | as Project-scoped, with the Share branch further joined to `share_requirements` on `requirement_id` | Project only |
| Attribute values under a Share | as Project-scoped, with the Share branch further joined to `share_attributes` | |
| `policy_versions` | Organization-scoped, or cited by a Decision the Share makes visible | |
| `documents`, `document_versions`, `renditions` | Project-scoped through the Document, with the Share branch through `evidence` rows on visible Requirements | |
| `pending_uploads` | home Organization, and created by this Actor, or the session is its Organization's System Actor, which uploads for an External Participant; the worker for expired rows | home Organization, created by this Actor or as the System Actor, into a visible Project or none |
| `files` | home Organization, and the row was created by this Actor or is referenced by a visible Version, Rendition, or Audit package; Phase 2 adds the Share branch through Versions | home Organization |
| `views` | Project-scoped, and shared or owned by this Actor | Project-scoped; insert as its owner, shared only with `project.write` or `project.definitions.manage`; update and delete of own private rows, of own shared rows with `project.write`, and of any shared row with `project.definitions.manage`, each checked by `permitted_project_ids`; UPDATE is granted only on the columns the service changes, so no one takes a View's ownership or moves it to another Project |
| `events` | Organization-scoped when `project_id` is null (an Organization-level subject), else Project-scoped; the worker reads across Organizations | home Organization with null `project_id`, or a visible Project; a Case's event carries the Case's Project; INSERT only, by grant |
| `comments` | as its Case or Record | as its Case or Record; `deleted_at` and `deleted_by_actor_id`, naming the session's Actor, by the author or a holder of `project.manage` in its Project |
| `case_history` | Project-scoped only; no Share branch | INSERT only, by grant |
| `check_runs` (A) | Project-scoped where `case_id` is set, with the Share branch (2) joined to `share_requirements` on the run's Requirement; where `case_id` is null, Project-scoped and created by this Actor | Project-scoped, created by this Actor or as the System Actor, which runs an External Participant's upload; INSERT, and `case_id` once from null, by grant and trigger |
| `shares` | owner's Project, or `recipient_organization_id = app.organization_id`, or `recipient_actor_id = app.actor_id` | owner's Project |
| `case_participants` | home Organization, and the row names this Actor, or the session is its Organization's System Actor, which tells a Case's followers | home Organization, inside a trigger only, onto a Case the session reads; INSERT only, by grant |
| `idempotency_keys` | home Organization, and the row is this Actor's; the worker for expired rows | home Organization; update and delete of this Actor's rows only |
| `case_reads` | home Organization, and the row is this Actor's, or the session is its Organization's System Actor, as the job that sends a comment's notice is | home Organization, this Actor's row, in a visible Project, on a Case the session reads (the owner-scope trigger); `read_through` only, by grant |
| `inbox_states` | home Organization, and the row is this Actor's, or the session is its Organization's System Actor, as the job that ends a snooze is | home Organization, this Actor's row, in a visible Project or none, on a Case the session reads (the owner-scope trigger); its marks and snooze only, by grant; the System Actor updates any, to stamp a snooze's end |
| `case_follows` | home Organization, and the row is this Actor's, or the session is its Organization's System Actor, which tells a Case's followers | home Organization, this Actor's row, in a visible Project, on a Case the session reads; `following` only, by grant |
| `notifications` | as its Case, and the row is this Actor's as recipient, or the session is its Organization's System Actor, which records and sends every notice ([ADR 0012](adr/0012-inbox-personal-notification-state.md)) | written by the System Actor alone |
| `assignment_notices` | as its Case: the one exception to a notice being its recipient's alone, holding only an Assignment's notice's id, Assignment, channel (`email` or `teams`), and when it went out, never its recipient, kind, or content, for the Audit package's certificate | only as the exact copy of a notice the session sees sent, or a Teams card it sees posted, written by the triggers on their sending; never changed or deleted |
| `pages`, `page_revisions`, `text_references` (wave 6) | as its Case, a Comment's reference as its Comment; a reference's target is named only to a reader of the target; a frozen page's Document and its Versions with the page | as its Case, for a holder of `project.write` who reads it; a revision and a reference by their writer as themselves |
| `meetings`, `meeting_cases`, `meeting_attendees`, `meeting_consent_events` (wave 6) | Project-scoped, and the session reads every Case `meeting_cases` names | the same |
| `context_items` (wave 6) | Project-scoped, and created by this Actor, or tied by a live `context_links` row to a Case the session reads | Project-scoped; its words and visibility changed by whoever reads it |
| `context_links` (wave 6) | Project-scoped | Project-scoped, onto a Case the session reads; ties are changed, never deleted |
| `transcript_segments`, `speaker_confirmations`, `platform_summaries` (wave 6) | as its Meeting, and the session is a Member among its attendees, not recused from its Case; for a Teams Meeting also the System Actor, which fetches it (slice C) | as its Meeting, by its capture's Actor (the relay writes under that person's session; an uploader becomes the Meeting's capturing person, slice C), or the System Actor on a Teams Meeting (the Graph fetch); a platform summary by the System alone; INSERT only, by grant |
| `personal_notes` (wave 6) | in a visible Project, and the row is this Actor's; no administrator or System branch; a records officer's export reads through the owner's function that records the read under a hold | this Actor's row, on a Meeting the session reads, in a visible Project |
| `conversations`, `conversation_turns`, `calendar_connections` (wave 6) | home Organization, and the row is this Actor's; no System branch for calendars, whose events are read live in the person's own request (slice C) | home Organization, this Actor's row |
| `platform_subscriptions` (wave 6, slice C) | the System Actor, and administrators (`org.manage`) to see why a Teams Meeting heard nothing, in a visible Project | the System Actor inserts; it and administrators update (renew, end) |
| `devices` (wave 6) | this Actor's rows, and every row for `org.members.manage` | this Actor's rows; `revoked_at` and `wiped_at` for `org.members.manage` |
| `legal_holds`, `hold_exports`, `disposals` (wave 6) | home Organization, for `org.records.manage`, `org.audit.read` for the last two, and the System Actor and the worker | home Organization, for `org.records.manage`; `disposals` by the worker alone |
| `notification_preferences` | home Organization, and the row is this Actor's, or the session is its Organization's System Actor, which records each notice and sends the daily summary | home Organization, this Actor's row; `mode` only, by grant |

**Case ownership.** A holder of `project.cases.read_all` in a Project reads every Case there; anyone else reads their own Cases, those `own_case_ids()` returns. A Case and every row that belongs to it (its Requirements, Assignments, Evidence, Decisions, history, Attribute values, Comments, notifications, Audit packages, Check runs (A), and events) are read through the Project branch only with that permission or as an own Case; the starter reads a Case from the statement that inserts it, since the trigger that records them reads the Case before their row exists. What a Case names is read with it: a Record by its creator or with a Case it is the subject of, and its Attribute values and Comments with the Record; a Document by its creator or with the Evidence that cites it, and every Version of a Document the session reads, with its Renditions, so whoever reads a Document reads its newest Version whoever added it; a form response by its submitter, with the Evidence that cites it, or as a Case's intake; an emailed link with its Assignment, so a requester's own command that closes another person's Assignment still revokes that person's link; a File through those, as before. So a Project Record or Document no Case names is read by its creator and the holders of the permission, not by the whole Project. "Named by no Case" cannot be the rule: a policy sees only the Cases the session reads, so it would count a Record named only by another person's Case as named by none, and show it. Organization-level Records and Documents stay Organization-scoped, and events without a Case (a Record's update, a Version's processing, a Process version's save) stay Project-scoped; they carry ids, not content. The Share branch is unchanged, and writes keep their Project predicate, since the service and the engine check who may act; a write toward a Case the session does not read finds no Case and answers not found. The System Actor holds the permission, so jobs see every Case. An Audit package is also read by its requester (2), and one of several Cases (2) only by its requester and holders of the permission.

Project ids imply their Organization, so Project-scoped policies carry no `organization_id` conjunct and a parent Admin with grants over several children reads them in one statement. An External Participant has no home Organization and no grants, so no Project branch applies to their own session, and until Shares are built it reads only the Organization row and the Actors' display names (Monitoring isolation test, below). Share recipients never write under their own session: the service checks the Share scope and eligibility, then executes the command under the owning Organization's session with the recipient recorded as Actor, and the Audit package shows exactly that. An External Participant acting from a link is the first such recipient: their link is resolved, their page read, and their commands run under the Organization's System session, so each history entry records the System as its subject and the participant as its actor, and the service skips the rows that are a Member's own (inbox marks), while `pending_uploads` and `check_runs` admit the System as their writer. Recipients read history through `decisions` on visible Requirements.

RLS decides rows, not columns. User-supplied filters on text columns cannot be pushed below a policy unless their operators are leakproof, so `query-sql` filters apply after visibility. A monitoring parent holds no grant in the child and no ownership path to it, so the Share branch is its only path to any child row.

### `query-sql` (Phase 2)

The `ofrecord_sql` role exists with no grant on any table; the views and the operation come with Phase 2. It runs as `ofrecord_sql` against views (`v_cases`, `v_records`, `v_attribute_values`, `v_decisions`, `v_evidence`, `v_policies`) that carry the same policies and expose no internal columns. `ofrecord_sql` has `EXECUTE` revoked on `set_config` and `SET` statements are rejected by a parse gate, so a query cannot change its own session settings. Single statement, statement timeout, row limit. On a deployment with a read replica it connects there.

## Monitoring isolation test

The numbered test below is Phase 2, with edges and Shares; today the oracle in `docs/research/authz/` asserts the rules over its smaller fixture in CI. Fixture: Organizations P, owned child C1, monitored child C2, each with one Project, two Cases, three Records, ten Attribute values. C2 shares Case A to P with two visible Attributes. The isolation rules are also expressed as a SpiceDB schema and assertions in `docs/research/authz/` over a smaller fixture; every rule asserted there must hold in SQL.

1. As a P Admin with a grant over C1: every C1 row is returned through SQL, REST, MCP, and `query-sql`, and counts match the fixture.
2. Against C2: only Case A, its Record, the two Attributes and their history, Evidence on visible Requirements, no Comments. Everything else is not-found.
3. Revoke the Share: zero C2 rows.
4. As a C2 Member: the Share to P, its scope, and its revocation are listed.
5. A P Viewer with no grant over C1 sees no C1 rows.

An External Participant's own session is isolated as well (2). The schema suite binds a session to an enabled participant's Actor, who owns an Assignment, its link, its notice, and a check run on a Case, and reads every table: it sees the Organization row and the Actors' display names and nothing else, since `session_organization_id()` is null for a participant and every other policy keys on it.
