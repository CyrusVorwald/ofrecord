# Glossary

**Purpose.** The single list of nouns the product uses. UI strings, API fields, MCP tool names, documentation, and code identifiers that users can see all draw from this list. Every other document in `docs/` uses these terms without redefining them. The final section lists words that must never appear on a user-facing surface.

## Data layer

| Term | Definition |
|---|---|
| **Organization** | The tenant. A legal entity, the isolation boundary, the thing that signs a contract. Organizations form a tree. |
| **Project** | The container inside an Organization and the authorization boundary. Holds Processes, Cases, Records, Reports, and its own membership. |
| **Object** | A user-definable type of thing, such as "Subaward" or "Purchase Request". Defined at Organization or Project level. |
| **Party** | The one built-in Object: a person or organization, internal or external, that a Case can be about or that a Step can be assigned to. |
| **Record** | One instance of an Object. |
| **Attribute** | A typed field on an Object or a Process. Fourteen types; properties: required, unique, multi-value, default value, archived. |
| **Attribute value** | One value of one Attribute on one Record or Case, with `active_from`, `active_until`, and the Actor who set it. Values are never overwritten; a new value closes the old one. |
| **Actor** | Whoever did something. One of: Member, External Participant, Agent, Automation, API token, System. Every write names an Actor. |
| **Member** | A licensed user of an Organization, signed in through the Organization's identity provider. |
| **External Participant** | An Actor who is not a Member: a sub-recipient, vendor, applicant. Sees and acts only on Cases they are a party to, via magic link or the portal. Not a licensed seat. |
| **Role** | A named bundle of permissions granted to Members within an Organization or Project. |
| **File** | An uploaded document or attachment, stored in object storage and referenced by hash. |
| **Comment** | A threaded remark on a Case or Record. The only user-visible thing its author may delete. |
| **View** | A saved filter, sort, grouping, and column set over Cases or Records, per Project, shareable. |
| **Webhook** | A subscription that delivers events to an external URL. |

## Process layer

| Term | Definition |
|---|---|
| **Process** | A versioned definition of a review-and-approval workflow, together with all Cases running under it. Has its own Attributes. |
| **Process version** | One saved, verified snapshot of a Process definition. Cases always know which version they run under. |
| **Case** | One Record going through one Process under one Process version. |
| **Step** | Something that must happen in a Process: a review, approval, signature, form, evidence upload, or decision. Steps connect in order, in parallel, conditionally, or in loops. |
| **Step rules** | What a Step declares: who may complete it, what it requires, its constraints, and its outcomes. |
| **Mandatory Step** | A Step that no path may bypass on the way to an approved final state. |
| **Separation of duties** | A Step rule that the completer must differ from the completer of another named Step, or that a Step needs N distinct completers. |
| **Outcome** | A named result of completing a Step, such as Approve, Return, Reject, Escalate. Each leads to a next Step or to a final state. |
| **Final state** | Where a Case ends: approved, rejected, or closed. |
| **Stage** | What a user sees as a Case's current status. A Case can be in several Stages at once. Display only. |
| **Assignment** | A Step waiting on a specific Actor, with a deadline. The user's to-do item. Completing it advances the Case. |
| **Form** | A versioned schema for structured input, used for intake and Step questionnaires. |
| **Form response** | One submitted instance of a Form version. |
| **Evidence** | A File or Form response bound to the completion of one Step on one Case. |
| **Policy** | A versioned governing text: a regulation section, directive, or internal clause. Steps cite Policies. |
| **Policy version** | One immutable text of a Policy. A completed Step records which version it satisfied. |
| **Decision** | The immutable record of a Step completion: the Outcome chosen, by whom, when, with what Evidence, citing which Policy versions. |
| **Case history** | The ordered list of everything that happened to a Case, drawn from the firing log. User-facing name for the firing log. |
| **Migration** | Moving an in-flight Case to a newer Process version by explicit action, using a migration map. Appears in Case history. |
| **Verification report** | The plain-language findings produced when a Process version is checked or saved. |
| **Audit package** | A generated bundle for one Case or a set of Cases: every Decision, Evidence item, Attribute change, Actor, and Policy version, as PDF and as JSON/CSV. |

## Tenancy

| Term | Definition |
|---|---|
| **Ownership edge** | A parent–child link between Organizations in one legal family. The parent sees children by default, governed by Role. |
| **Monitoring edge** | A link between different legal entities, such as pass-through to sub-recipient. The monitoring Organization sees only what has been shared. |
| **Share** | A scoped grant of access to one Case for another Organization or an External Participant, listing which Steps, Attributes, Evidence, and Comments are visible and actable. |
| **Roll-up** | A parent Organization's aggregate view over its children. Complete over ownership edges; shared data only over monitoring edges. |
| **Deployment** | One installed instance of the product: multi-tenant SaaS, or a single Organization tree inside a customer's cloud boundary. |

## Automation layer

| Term | Definition |
|---|---|
| **Automation** | A deterministic rule: Trigger, Conditions, Actions. Acts as an Actor. |
| **Agent** | An AI Actor with a goal, a bounded tool set, a Policy set it must cite, and a budget. Agents propose; humans decide. |
| **Review gate** | A Step where Agent output lands as Evidence and a human still completes the Step. Default and undisableable for every decision Step. |
| **Run** | One execution of an Automation or Agent on one Case: inputs, outputs, tool calls, cost, status, errors. |
| **Knowledge base** | Policies plus Organization documents, indexed so users and Agents can ask what a Step requires and why, with citations. |
| **Case mailbox** | A system-owned email address bound to a Case. The only way inbound email enters the product. |

## Reporting

| Term | Definition |
|---|---|
| **Report** | A saved definition: metrics, dimensions, filters, `as_of`, owner, sharing. |
| **Report template** | A versioned schema plus a mapping from Case and Record data to fields, with the Policy it satisfies. |
| **Submission** | A produced report sent up a monitoring or ownership edge. Itself a Case in a Process. |
| **Schedule** | When a Report or Submission is produced, for which period, delivered to whom. |
| **Export** | A CSV, XLSX, or PDF output of a Report, stamped with `as_of`, Actor, filters, and Report version. |
| **`as_of`** | A timestamp parameter accepted by every Report, Submission, and SQL query. Results reflect exactly what was true then. Default: now. |

## Configuration

| Term | Definition |
|---|---|
| **Process editor** | The table-based editor of Steps and rules, with the verification report always visible. |
| **Draft** | An AI-assisted proposal of a Process, Form, Report, or import plan. Nothing is saved until the user saves it. |
| **Tracker import** | The onboarding path: upload a spreadsheet, get proposed Objects, a Process, Parties, a Report, and closed Cases with history. |
| **Portal** | The minimal, server-rendered surface where External Participants see and act on Cases shared with them. |
| **Deployment profile** | Configuration that selects adapters for identity, email, storage, keys, and models at startup. |

## Surface and access

| Term | Definition |
|---|---|
| **Channel** | The surface through which an Actor acted: web app, email, portal, API, or a named MCP client. Recorded on every Decision. |
| **Safety tier** | One of four levels governing how an API or MCP operation is confirmed: reads, data writes, non-decision Step completion, decision Step completion. |
| **Magic link** | A single-use, expiring URL emailed to an External Participant or an approver that authenticates one action or one session. |

## Words that never appear on a user-facing surface

These are engine terms. They may appear only in code, internal storage, and documentation sections explicitly marked **internal**. A lint rule will check UI strings, API schemas, MCP tool descriptions, and non-internal documentation against this list.

| Banned word | Use instead |
|---|---|
| Petri | nothing; describe the property in plain language |
| place | Stage |
| transition | Step, or "completing a Step" |
| token | nothing; say "the Case is in Stage X" |
| marking | Case status, or "the Stages a Case is in" |

Also avoid on user-facing surfaces: "workflow net", "guard", "firing". Say "Process", "rule", and "completion" or "Case history" respectively.

Two compounds are exempt because the brief itself names them: **"API token"** (an Actor kind) and **"OAuth token"** or **"access token"** in authentication text. The lint matches "token" as a standalone word and skips these compounds. Bare "token" is never used for anything else, including magic links, which are called "links".

## Related

- [Data model](data-model.md), [Process definition](process-definition.md), [Tenancy and authorization](tenancy-and-authorization.md), [API surface](api-surface.md)
