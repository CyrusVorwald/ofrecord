# Glossary

The nouns the product uses. UI strings, API fields, MCP tool names, and code identifiers users can see draw from this list.

## Data

| Term | Definition |
|---|---|
| **Organization** | The tenant and isolation boundary. A legal entity. Organizations form a tree. |
| **Project** | A container inside an Organization and the authorization boundary. Holds Processes, Cases, Records, and membership. |
| **Object** | A user-defined type, such as "Purchase Request". Defined at Organization or Project level. |
| **Party** | The one built-in Object: a person or organization, internal or external. |
| **Record** | One instance of an Object. |
| **Attribute** | A typed field on an Object or a Process. Properties: required, unique, multi-value, default, archived. |
| **Attribute value** | One value of one Attribute, with the interval it was active and the Actor who set it. Values are never overwritten; a new value closes the old one. |
| **Actor** | Whoever did something: a Member, External Participant, Agent, Automation, API token, or the System. Every write names one. |
| **Member** | A licensed user of an Organization, signed in through its identity provider. |
| **External Participant** | An Actor who is not a Member. Sees and acts only on Cases shared with them. Not a licensed seat. |
| **Role** | A named set of permissions granted to a Member, Organization-wide or per Project. |
| **File** | An uploaded document, stored in object storage and referenced by hash. |
| **Comment** | A threaded remark on a Case or Record. |
| **View** | A saved filter, sort, grouping, and column set over Cases or Records. |
| **Webhook** | A subscription that delivers events to an external URL. |

## Process

| Term | Definition |
|---|---|
| **Process** | A versioned definition of a review-and-approval workflow, with the Cases running under it. |
| **Process version** | One saved, verified snapshot of a definition. A Case always knows which version it runs under. |
| **Case** | One Record going through one Process. |
| **Step** | Something that must happen: a review, approval, form, evidence upload, or decision. Steps connect in sequence, in parallel, conditionally, or in loops. |
| **Step rules** | Who may complete a Step, what it requires, its constraints, and its outcomes. |
| **Mandatory Step** | A Step no path may bypass on the way to approval. |
| **Separation of duties** | A rule that a Step's completer must differ from another Step's completer. |
| **Outcome** | A named result of completing a Step: Approve, Return, Reject. Each leads to a next Step or a final state. |
| **Final state** | Approved, rejected, or closed. |
| **Stage** | A Step a Case is currently waiting on. A Case can be in several Stages at once. |
| **Assignment** | A Step waiting on an Actor, with a deadline. The user's to-do item. |
| **Form** | A versioned schema for structured input. |
| **Form response** | One submission of a Form version. |
| **Evidence** | A File or Form response bound to the completion of one Step on one Case. |
| **Policy** | A versioned governing text: a regulation section, directive, or internal clause. |
| **Policy version** | One immutable text of a Policy, with the dates it was in force. |
| **Decision** | The immutable record of a Step completion: the Outcome, by whom, when, with what Evidence, citing which Policy versions. |
| **Case history** | Everything that happened to a Case, in order. |
| **Migration** | Moving an in-flight Case to a newer Process version by explicit action. |
| **Verification report** | Plain-language findings produced when a Process version is checked or saved. |
| **Audit package** | A generated bundle for one or more Cases: every Decision, Evidence item, Attribute change, Actor, and Policy version, as PDF and JSON/CSV. |

## Tenancy

| Term | Definition |
|---|---|
| **Ownership edge** | A parent–child link between Organizations in one legal family. The parent sees the child per explicit Role grant. |
| **Monitoring edge** | A link between different legal entities. The monitoring Organization sees only what has been shared. |
| **Share** | A scoped grant of access to one Case for another Organization or an External Participant. |
| **Roll-up** | A parent's aggregate over its children. Complete over ownership edges; shared data only over monitoring edges. |
| **Deployment** | One installed instance: multi-tenant SaaS, or one Organization tree inside a customer's cloud boundary. |

## Automation

| Term | Definition |
|---|---|
| **Automation** | A deterministic rule: Trigger, Conditions, Actions. Acts as an Actor. |
| **Agent** | An AI Actor with a goal, a bounded tool set, Policies it must cite, and a budget. Agents propose; humans decide. |
| **Review gate** | A Step where Agent output lands as Evidence and a human completes the Step. |
| **Run** | One execution of an Automation or Agent on one Case. |
| **Knowledge base** | Policies and Organization documents, indexed for cited answers. |
| **Case mailbox** | A system-owned email address bound to a Case. |

## Reporting

| Term | Definition |
|---|---|
| **Report** | A saved definition: metrics, dimensions, filters, `as_of`. |
| **Report template** | A versioned schema plus a mapping from Case data to fields, with the Policy it satisfies. |
| **Submission** | A produced report sent up an edge. Itself a Case. |
| **Schedule** | When a Report or Submission is produced and to whom. |
| **Export** | A CSV, XLSX, or PDF of a Report, stamped with `as_of`, Actor, filters, and version. |
| **`as_of`** | A timestamp parameter on every read of history. Results reflect what was true then. Default now. |

## Access

| Term | Definition |
|---|---|
| **Channel** | How an Actor acted: web, email, portal, API, or a named MCP client. Recorded on every Decision. |
| **Safety tier** | One of four confirmation levels for API and MCP operations: reads, data writes, non-decision Step completion, decision Step completion. |
| **Magic link** | A single-use, expiring URL that authenticates one Assignment or one portal session. |
| **Deployment profile** | Configuration selecting adapters for identity, email, storage, keys, and models. |

## Words that never appear on a user-facing surface

Engine terms. They may appear in code, internal storage, and documentation sections marked **internal**. A lint checks UI strings, API schemas, MCP tool descriptions, and generated PDFs.

| Banned | Use instead |
|---|---|
| Petri, workflow net | describe the property in plain language |
| place | Stage |
| transition, firing | Step, completing a Step |
| token | "the Case is in Stage X" |
| marking | the Stages a Case is in |
| guard | rule |

"API token", "access token", and "bearer token" are exempt compounds. Bare "token" is never used for anything else.
