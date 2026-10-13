# ADR 0011: Public registries and the System's own changes

**Status:** Accepted 2026-10-10. Restructured 2026-10-13: absorbs ADR 0015 (accepted 2026-10-11), the System's yearly start on its own channel; "the System never decides" is scoped to the registry job.

## Context

The subrecipient monitoring templates ([subrecipient monitoring](../subrecipient-monitoring.md)) rest on facts that live in public registries: the Federal Audit Clearinghouse (FAC) holds when a subrecipient's single audit was accepted, what it expended, and whether it carries findings; SAM.gov holds exclusions. [ADR 0006](0006-ports-and-adapters-deployment-profiles.md) already gives a new dependency a port and adapters the profile selects, and gives the API an allowed-service list for the hosts it may call. What that leaves open is how a registry's answer reaches a Case, what the System may do with it, and whether the System may start a Case at all. The single audit watch is the first use ([API and MCP surface](../api-surface.md), Organization).

## Decision

### 1. A registry is read through a port the profile selects

Each registry is read through a port of its own, whose adapters the deployment profile selects, as [ADR 0006](0006-ports-and-adapters-deployment-profiles.md) has every environment-varying dependency do (sections 1 and 2). The audit filings port and its adapters are in [deployment profiles](../deployment-profiles.md), Ports and adapters and Profile file. A registry's hosts join the profile's allowed-service list (ADR 0006, section 5).

A boundary shape reads a registry from a file or not at all: it selects a file adapter or none, and calls nothing outside the boundary ([ADR 0005](0005-agency-boundary-delivery.md), section 4).

### 2. A server job polls each watched Party

A server job polls the registry for each watched Party, a lookup per Party. Its schedule, its job kinds, and which Parties are watched are [DECISIONS.md](../../DECISIONS.md)'s, the entries on the public records plan's choices and on P2's and P3's choices it left open, and the [API and MCP surface](../api-surface.md)'s, Organization. One bulk read per deployment, in place of a lookup per Party, is on the [backlog](../backlog.md).

### 3. The job writes the difference through a person's operations, as the System

The job compares the registry's answer with the Record's Facts and writes only the difference, so a value equal to the Record's writes nothing. It writes through the operations a person uses, `update-record` for Facts and `start-case` for a new Case, as the System Actor, with no private write path. This applies [ADR 0004](0004-modular-monolith-on-postgres.md)'s rule (section 6) to the registry job: a non-person makes a write a person could make through the same operation.

No copy of the registry's answer is stored. The job keeps no history table of its own: the Record's Attribute values, temporal rows ([ADR 0001](0001-dual-sources-of-truth.md), section 2), are the history.

### 4. Evaluation never reads a registry

Evaluation never reads a registry. The engine reads only what is stored ([ADR 0002](0002-pure-engine-verification-on-save.md), sections 1 and 3), so a registry's answer bears on a Case once the job has written it as a Fact.

### 5. Each write says where it came from

The Facts a registry reports are written on the registry's own channel, so the channel on each Attribute value says where it came from. The System's own act, such as the yearly start (section 8), is written on the System's own channel, since a start on the registry's channel would credit the registry with a Case it never named. That every write records its channel is [ADR 0017](0017-people-and-agents-decide.md)'s (section 6). The channel names are values ([glossary](../glossary.md), Channel; [DECISIONS.md](../../DECISIONS.md), the entry on P3's choices the public records plan left open).

### 6. A registry never overrules a person

A registry's value never overrules a person's: the job writes a Fact only when it was never set or was last written on the registry's channel.

### 7. The registry job sets raw Facts and decides nothing

The registry job sets raw Facts only, never a judgement, and never decides a Requirement. The Facts it sets, and the judgements it leaves to a person, are named in the [API and MCP surface](../api-surface.md), Organization.

This is the registry job's limit, not the System's everywhere: where a Process says so, the System records the satisfying Decision of a fixed rule a person wrote, judging nothing itself ([ADR 0002](0002-pure-engine-verification-on-save.md), section 7; [tenancy and authorization](../tenancy-and-authorization.md), Actors).

### 8. The System may start a Case on a timer

The System may start a Case on a timer: a subrecipient's next Audit year, when its fiscal year ends, behind a Project setting that is off by default. The timer, not the adapter, starts it, so a non-filer's clock runs ([product principle 2](../product-principles.md), nothing is silently overdue) and the start works where no registry is read.

The setting and the operation that sets it are the [API and MCP surface](../api-surface.md)'s, Organization. What the start sets, and which year it starts, are [DECISIONS.md](../../DECISIONS.md)'s, the entries on the public records plan's choices and on P3's choices it left open.

## Alternatives considered

- **Automations**, the product's home for "start a Case on an event" ([roadmap](../roadmap.md), Phase 3), rejected for now: one event and one effect need no rule language, so a setting comes first and becomes the first Automation when Automations come.
- **A webhook from the registry**, rejected: the registries offer none, and a push would still need the same compare-and-write.
- **Polling in the web client**, rejected: principle 2's duty, nothing silently overdue, is the server's; the client may contact no other origin; a boundary could not run it.
- **Read-through external objects**, as Salesforce Connect and SAP remote tables read another system at query time, rejected: evaluation would depend on a service outside the process, against [ADR 0002](0002-pure-engine-verification-on-save.md) and the stored results the Audit package prints.

## Consequences

- Evidence from a registry waits for `reference` Evidence, since a rendering of an API answer stored as a Document would be a File OfRecord made, presented as the registry's record. Until then the channel on each Attribute value says where it came from (section 5).
- The System's row in [tenancy and authorization](../tenancy-and-authorization.md), Actors, lists what this record lets the System do.
