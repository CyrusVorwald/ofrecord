# ADR 0016: The workspace: references pinned to versions, replayable questions, working text

## Context

The question is what writing, linking, finding, and structuring become inside a Case that people and Agents share under the rules of [ADR 0013](0013-assistant-and-outside-clients-draft-what-is-sensitive.md) and [ADR 0017](0017-agents-decide-under-two-keys-and-a-judge.md).

ADR 0013 names three layers that make the product: the record, the rules, and the workspace, where people and Agents think, write, find, and link. The workspace has little today: a Comment, a Policy version pasted whole ([client architecture](../client-architecture.md), Policies), and files edited in other tools ([Documents](../documents.md), the opening paragraph). Yet writing is where decisions get made, and references are what make writing provable.

This record is a decided direction, not a schedule. Nothing of it is built, and it is built later, after the integrations and the app platform of [ADR 0014](0014-integrations-and-the-extension-platform.md); the [roadmap](../roadmap.md) lists it under Later. Its tables, its pages, and a frozen page's source join the [data model](../data-model.md), [client architecture](../client-architecture.md), and [Documents](../documents.md) with the plan of its first slice.

## Decision

### 1. The workspace stays inside a Case

The workspace brings writing, linking, finding, and structuring into the Case, bound to its Requirements. It reaches nothing outside a Case, Record, or Policy.

### 2. References pinned to versions, and Cited by

A reason, a Comment, or a page cites a Policy version span, an Evidence Version span, or a Decision by its id and version. The citation is an id, never matched text, as every citation is ([ADR 0013](0013-assistant-and-outside-clients-draft-what-is-sensitive.md), section 8, which names the other things a citation may point to). The link stays pinned to the version cited. A quoted passage must equal the cited span, and code checks it.

The cited item lists everything that cites it ("Cited by"), counted over what the reader may read.

### 3. Questions that replay

Cases can be filtered by Attribute value. Every question asked toward a Decision is stored with its filter, its instant, and the rows it returned, so it can be asked again as of then ([ADR 0001](0001-dual-sources-of-truth.md), section 5).

### 4. Working text

Memoranda, determinations, analyses, and minutes are authored pages, kept as Documents with every revision, not as Forms with rich-text fields; Forms keep intake answers.

A page is written on the server, revision by revision. Each revision is kept with its author spans, a person's or an Agent's, stored and never worked out from the text, as a Draft's provenance is ([ADR 0013](0013-assistant-and-outside-clients-draft-what-is-sensitive.md), section 6).

Working text is soft data until frozen ([ADR 0003](0003-two-class-write-model.md), section 2), so it needs no Case lock, and it never becomes a Decision by itself.

### 5. A frozen page becomes Evidence

Freezing a page makes a Version only when every reference in it resolves and every quotation equals what it cites (section 2). The Version's source is OfRecord itself, and the Version is then Evidence like any other.

### 6. Files for outside agents, later

Later, a Case's material may be exposed to an outside agent as resources, and later still as a folder it pulls. Every change the agent makes comes back as Drafts ([ADR 0013](0013-assistant-and-outside-clients-draft-what-is-sensitive.md), section 4). Files never become the record's source of truth, nothing merges silently, and an embed never shows a later version than the one cited.

## Alternatives considered

- **Memoranda as Forms with rich-text fields, rejected** in favour of Documents with kept revisions, which reuse Versions, hashing, staleness, and the Audit package.

## Consequences

- The workspace needs no model of OfRecord's, so a boundary install, which may have none, keeps it ([ADR 0005](0005-agency-boundary-delivery.md), section 7).
- The product does not try to out-build editors; it competes where a page is bound to a Requirement ([ADR 0013](0013-assistant-and-outside-clients-draft-what-is-sensitive.md), Consequences).
