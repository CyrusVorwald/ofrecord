# ADR 0015: The System starts a Case on its own channel

**Status:** Accepted. Supersedes ADR 0011's clause that `start-case` runs on the registry's channel.

## Context

ADR 0011 has the server job write through `update-record` and `start-case` as the System on the registry's own channel. Its last bullet already says the timer, not the adapter, starts a subrecipient's next Audit year: the year starts when its fiscal year ends, on a deployment that reads no registry as on one that reads the FAC, and nothing the FAC answered goes into it. A start on channel `fac` would credit the FAC with a Case it never named, and its history would read "System started the case from the FAC." where no filing exists.

## Decision

The start is the System's own act, on channel `system`: the `start-case` handler runs as the System on that channel, with the values the timer knows (the Party, the Entity type copied from the latest Audit year, the Fiscal year end, the Assistance listings from the Party's overlapping Subawards). The Facts the FAC reports stay on the registry's channel, `fac`, through `update-record`, so a person's value is still never overruled and a fact's channel still says where it came from.

## Consequences

The history reads "System started the case." and the timeline "Started by System on 1 July 2027."; the values the start set read as set by System on channel `system`, and the FAC's later values beside them as set from the FAC. Everything else in ADR 0011 stands.
