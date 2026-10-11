# ADR 0011: Public registries are read by polled ports and written as the System's own changes

**Status:** Accepted. Amended by ADR 0015 on the start's channel.

## Context

The subrecipient monitoring templates rest on facts that live in public registries: the Federal Audit Clearinghouse holds when a subrecipient's single audit was accepted, what it expended, and whether it carries findings; SAM.gov holds exclusions. ADR 0006 already gives a new dependency a port and profile-selected adapters, and ADR 0009 gives the API an allowed-service list for the hosts it may call. What those leave open is how a registry's answer reaches a Case, what the System may do with it, and whether the System may start a Case at all. [Public records plan](../public-records-plan.md) is the first use.

## Decision

- A registry is read through a port whose adapters the profile selects; its hosts join the profile's allowed-service list, which now covers adapters other than models, matched on host. Boundary shapes select a file adapter or none and call nothing outside the boundary.
- A server job polls each watched Party and writes the difference between the registry's answer and the Record's facts through the paths a person uses, `update-record` and `start-case`, as the System on the registry's own channel. Evaluation never reads a registry. No copy of the answer is stored.
- A registry's value never overrules a person's: the job writes a fact only when it is empty or was last written on the registry's channel.
- The System sets raw facts only, never a judgement, and never decides a Requirement.
- The System may start a Case on a timer, a subrecipient's next Audit year when its fiscal year ends, behind a Project setting that is off by default. The timer, not the adapter, starts it, so a non-filer's clock runs and the start works where no registry is read.

## Alternatives

- Automations (Phase 3), the product's home for "start a Case on an event": one event and one effect need no rule language, so a setting comes first and becomes the first Automation when they come.
- A webhook: the registries offer none, and a push would still need the same compare-and-write.
- Polling in the web client: Principle 2's duty, nothing silently overdue, is the server's; the client may contact no other origin; a boundary could not run it.
- One bulk read per deployment instead of a lookup per Party: comes when per-Party calls near a key's limit.
- Read-through external objects, as Salesforce Connect and SAP remote tables read another system at query time: evaluation would depend on a service outside the process, against ADR 0002 and the stored results the Audit package prints.

## Consequences

The System's row in [Tenancy and authorization](../tenancy-and-authorization.md) grows by what it may now do, and `start-case` admits the System for a Project that watches single audits. Evidence from a registry waits for `reference` Evidence; until then the channel on each Attribute value says where it came from.
