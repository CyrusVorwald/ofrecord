# ADR 0009: Models and Checks: provider adapters in process, egress by the profile, the blind sample as the gate, and refusals stored as such

**Status:** Accepted. Consolidates ADRs 0009 and 0010 on 2026-10-13; each part keeps the date it was first accepted, given in its section; the records it replaces are in the repository's history. [ADR 0005](0005-agency-boundary-delivery.md), section 3, sends a boundary's inference through the model port of section 4 to the endpoints the customer authorized; whether a gateway serves that port is section 9's decision. [ADR 0002](0002-architecture.md) gives the ports, profiles, and reasons to import that this record applies, and leaves where the API may call to section 2. [ADR 0017](0017-people-and-agents-decide.md) holds the rule on model-written text that section 6 applies to Checks, has the assistant and hosted Agents call text completion through this port, and proves an Agent as section 7 proves a `decide` Check. [ADR 0011](0011-integrations-and-the-api.md) puts public registries and a boundary's Webhook destinations on section 2's list.

## Context

Checks need typed answers: in SaaS from Jev, TypeSafe AI's decision model, and from Claude, and inside a boundary from whatever endpoint the agency authorizes. Phase 3 adds text completion. SaaS requires zero retention and no training in a stated region. A boundary makes no call outside its profile and allows no vendor-controlled endpoint ([ADR 0005](0005-agency-boundary-delivery.md)). The profile selects adapters, the core imports none, and every import cites a reason ([ADR 0002](0002-architecture.md), sections 5 and 7). Each call has the profile's time limit (`checks_timeout_ms`). The roadmap named "one internal gateway, provider and region per profile, zero retention".

The first draft of this record built a gateway service, `apps/gateway`, so that the API would hold no provider key and make no egress to a provider, and a calibration map so that Claude's stated probabilities could gate `decide`. An adversarial review (2026-10-08) found that keyless identity and a network egress rule give the gateway's reason without a gateway, that the map measured agreement with reviewers who were not blind, and that the draft's `rationale` put model-written and submitted text before people. The M2 review later found that a refusal stored as `unsupported` made the record say a Check was mis-authored, and kept the evaluation set from counting refusals apart.

Evidence: `docs/research/model-gateway.md` (hosted gateways, self-hosted gateways, and the two providers, read 2026-10-08) and `docs/research/model-gateway-review.md`.

## Decision

### 1. Adapters in the API process

First accepted 2026-10-09.

`jev` and `claude` are ordinary port adapters in `packages/adapters/*`, run in the API process and selected by the profile loader. Each calls its provider over `fetch` and runs the typed-decision contract suite that `pnpm adapter-contracts` enforces. `fixture` serves dev and tests, `endpoint` a service an agency authorizes, and `none` leaves Checks unavailable. As `endpoint` already does in a boundary, every shape calls its model from the API under one egress rule.

### 2. Egress by the profile, on one list

First accepted 2026-10-09.

The profile's allowed-service list is the one source of truth for where the API may call. The profile's shape says which adapters it may select, and the list says which hosts, models, and regions they may use. It covers every service the API calls, WorkOS and Postmark among them. Two things enforce it:

- The loader refuses to start an adapter whose host, pinned model, or region is not on the list.
- The network refuses every other destination: in SaaS, egress rules built from the same list; in a boundary, the boundary's own controls, which Phase 4's outbound-call assertion in CI checks.

A claim about egress means nothing in code alone, so this is a network control the deployment kit carries, with its control statement. The one list replaces the first draft's three (the shape's adapters, the gateway's providers, and each adapter's pinned model), which a model change touched at once with nothing checking that they agreed.

### 3. Credentials, over `fetch` alone

First accepted 2026-10-09.

- **Anthropic:** workload identity federation where the platform issues identity tokens, in SaaS on Google Cloud the metadata server. The adapter exchanges that token at `POST /v1/oauth/token` (RFC 7523) for a short-lived one held in memory, so no static secret exists. Elsewhere, an API key read through the KMS port.
- **Vertex:** the platform's IAM, with a token from the metadata server.
- **Jev:** a key read through the KMS port, as `model-decisions-key` is.

`fetch` covers all of it, so nothing is imported. The Anthropic SDK is not taken: an adapter sends one request with a handful of fields, and the SDK's default retries and long timeout would have to be turned off. Reason 3 of [ADR 0002](0002-architecture.md) section 7 is weighed again for Bedrock's request signing when that route comes.

### 4. The port: a typed prediction contract the product owns

First accepted 2026-10-09.

The port is the typed `predict` contract, `AnswerInput`, `AnswerOutput`, and `ModelDescription`, with `describe()` as the model card, as a model-serving platform's predict API serves classifiers and judges alike. The product owns the thresholds, the evaluation set, and scoring. Adapters send provider-native bodies.

- **`jev`** maps fields to Jev's `/v1/systemone`, pinned to one model version, never an alias; an answer from another model is `provider_error`. `yes_no` maps to Jev's `noul` type and `choice` one to one. A `score` maps to levels when its range is small enough to send as levels, and is otherwise `unsupported`, as `value` is. Jev's score is probability-weighted and may fall between levels, so the adapter returns the most likely level from `probabilities`, never `score`.
- **`claude`** calls the Messages API on one pinned model, with `thinking` disabled and one fixed structured-output schema, ids and ranges checked in code. The model states yes, and each choice, as a whole number, which the adapter divides. In SaaS it sets `inference_geo` to the stated region, the workspace held to it (section 8). The provider caches the compiled schema only for a time after its last use; the first call after it lapses may pass the time limit and is stored as `timeout`, as any timeout is.
- **Confidence has one meaning:** the probability the model gives to the answer it returns, `max(p, 1 - p)` for yes or no, the top probability for a choice, the most likely level's for a score, and the stated probability for a value. It lets the threshold rule read one field across answer types. Jev, OpenAI, and Vercel use the word for a distribution's concentration, so the spec defines it, and the port's `confidence` field keeps its name. The contract suite holds a yes or no and a choice to that rule, or to null. An adapter computes it from the probabilities and never reads Jev's own `confidence` field.
- **The division is declared.** Per-choice numbers that do not sum to 1 are divided by their sum in the adapter, which declares it with its selection in `DECISIONS.md` and carries its own version in `model.version`. A sum of zero or a number out of range is `provider_error`. The rule against renormalising binds the service and `endpoint`, not the adapter that makes the port's numbers.

The pinned models, the largest score range sent as levels, and the region are values outside this record ([Assisted submission](../assisted-submission.md), The `jev` adapter and The `claude` adapter).

### 5. A refusal is stored as such

First accepted 2026-10-09, after the M2 review.

Claude's `stop_reason: "refusal"` is a billed answer that repeats on retry, and planted text can draw it. So a refusal is the port error `refused`, never retried, as `invalid_input` is. The service stores the run as could not run with the reason `refused`, one of the run record's reasons in the schema and the database. Under `require` the submit is held as for any run that could not run, and nothing is decided. Any other `stop_reason` but `end_turn` is `provider_error`. The engine's sentences for a run that could not run are the same whatever the reason; the reason lives in the record, and the evaluation set counts refusals by it.

### 6. A Check's answer carries no text

First accepted 2026-10-09.

The first draft's `rationale`, the model's own text per answer, stored and printed by the Audit package, is dropped. A Check's value prints as parsed, never as the model wrote it ([Audit package](../audit-package.md), section 11). Where model-written text may go otherwise is [ADR 0017](0017-people-and-agents-decide.md)'s rule. A Check's answer stays without text. The Audit package's File reaches the requester and every Member who reads the Case. Run records hold no submitted text ([Assisted submission](../assisted-submission.md), Privacy and data handling), and a rationale quotes the state. It would carry a requester's planted instructions to an auditor. It spends output tokens inside the time limit.

### 7. The blind sample is the gate

First accepted 2026-10-09.

A stated probability from a generative model is not a measurement, and a calibration map does not make it one. A map fitted on `advise` runs measures agreement with a reviewer who saw the result beside the Evidence. Stated values cluster at coarse steps, so a map relabels a few levels and adds no resolution. A map pooled per adapter and answer type can be right on average and wrong for each Check. Composing maps loses the raw values the record keeps.

The spec's gate works per Check, on decisions people made blind: a `decide` Check is sampled at the proving rate until enough submissions are scored under the model in force that a count with no miss bounds its error ([Assisted submission](../assisted-submission.md), Sampling). So:

- **`reportsConfidence` is measured,** once per adapter version on the evaluation set, whose items have known answers: accuracy and calibration error on held-out items, against the bound in the DECISIONS.md entry **The evaluation bound is recorded**. True makes `require` and `decide` reachable, and each Check's blind sample does the rest. False caps the adapter, and every Check on it, at `advise`.
- **Neither model is believed on the vendor's word.** `claude` and `jev` ship with `reportsConfidence: false` and earn true on the evaluation set. Jev's one independent calibration measurement (`docs/research/model-gateway.md`, The providers) is the decision model's figure in the same entry.
- **No map, no composition.** Answers are stored as the adapter returns them.
- **Self-consistency is deferred, not rejected.** k parallel calls take about one call's wall clock at k times the cost. It is an option for the `decide` job, measured on the evaluation set when weighed, and would join `claude` as a new adapter version.

### 8. Providers' terms and routes

First accepted 2026-10-09.

- **Jev.** TypeSafe's zero retention goes in the Order, which controls the MCA (§16.14), and overrides the MCA's perpetual rights to derive telemetry and to monitor for abuse from customer data (§4.1(c)(i) and (ii), §4.3). `jev` is not selected in SaaS until those terms are in writing.
- **Claude.** The pinned model, as read on 2026-10-08 (`docs/research/model-gateway.md`, The providers), has no regional Vertex endpoint, only global or multi-region, and no structured outputs on Bedrock. Google's zero-retention measures do not name partner models. So the SaaS route is Anthropic directly, in the stated region, under zero retention arranged through sales, and `claude` is not selected in SaaS before that. Vertex's multi-region becomes an option once Google confirms in writing that its measures cover Claude. Bedrock waits on structured outputs and on a boundary that authorizes it.

### 9. A gateway is a decision point, and the port keeps it reversible

First accepted 2026-10-09.

The roadmap's "one internal gateway" is weighed when a second consumer arrives (Phase 3's Agents and text completion, or a second application) or a profile requires one egress point. A gateway then holds no task logic: no question, schema, probability, or threshold.

- The first candidate is agentgateway (Linux Foundation, Apache-2.0, a FIPS build, a model allow-list, content logged only on opt-in), bought once a CI test against its pinned image proves its defaults off: a canary prompt found nowhere on disk or in its logs; 401 without a key, since inference is open until one line of policy is set; an unlisted model refused; an abort at the deadline; and no DNS lookup but the provider's.
- If none passes, the fallback is the first draft's `apps/gateway`, a small Hono passthrough.
- Since adapters send provider-native bodies, a gateway, bought or built, is a URL and a key in the profile, and so is an agency's own authorized gateway, such as API Management. An agency may instead answer the port through `endpoint`. An agency's gateway may log content by its own defaults; that is the agency's control, and the run record stays the product's account of what a Check read.

This is the model gateway. The gateway that [ADR 0017](0017-people-and-agents-decide.md) builds first, through which outside agents draft under permission rules, is a different thing.

## Alternatives considered

- **A gateway that speaks the port, as the first draft fused it.** It puts prediction and judging in the serving layer, and cannot carry Phase 3's text without a second contract.
- **A gateway service of our own now.** Its reason, no provider key and no egress in the API, is had without it (sections 2 and 3), and in boundaries it would carry no Check traffic. It adds a service with its own identity, secrets, TLS hop, and control statement for one caller, the surface [ADR 0002](0002-architecture.md) rejects (section 1, and its Alternatives considered). It stays section 9's fallback.
- **A hosted gateway** (Cloudflare, Vercel, OpenRouter, Portkey). Each adds a processor to the SaaS zero-retention chain on terms not ours, and none runs in a boundary. Cloudflare logs payloads by default and its zero retention excludes our own keys; Vercel processes its hop in any region and retries on its own credentials; OpenRouter's zero retention excludes first-party Anthropic; hosted Portkey keeps full logs.
- **A self-hosted gateway now.** One caller does not need one; the first draft's objections to Bifrost, Portkey, Kong, and Envoy, and its FIPS objection, did not stand (`docs/research/model-gateway-review.md`). LiteLLM is out on its own record: PyPI releases compromised in March 2026, critical advisories the same year, and a proxy pinning a proprietary `litellm-enterprise`.
- **A calibration map** (section 7) and **`rationale`** (section 6).
- **A refusal kept as `unsupported`, told apart by the adapter's declared answer types.** Every reader of the record would need the description of the adapter that ran, and the figures would still merge two causes.

## Consequences

- The deployment kit and SaaS's infrastructure carry an egress rule built from the allowed-service list, with a control statement that names it ([Security](../security.md), the model provider row). Until the rule exists, "no egress outside the profile" is a property of the code only.
- In SaaS the API process holds Jev's key, and Anthropic's where federation is unavailable, through the KMS port.
- Each adapter version has an evaluation-set run with its figures in `DECISIONS.md`: accuracy, calibration error on held-out items, p50 and p95 latency, refusals, and the bound met or missed.
- Checks on Claude and on Jev start at `advise`; `require` and `decide` wait on measurement, then on each Check's blind sample. A Check that measured well and then misses shows it in its figures, and its author lowers it. A new adapter version restarts proving.
- Three things wait: Jev's terms in the Order, Anthropic's zero retention through sales, and the egress rule in the deployment kit.
- A gateway is revisited at Phase 3's second consumer. Whatever serves the port, the core does not change.
- Migration 0039 widened the run record's reason check to admit `refused`.
- [Assisted submission](../assisted-submission.md), [Deployment profiles](../deployment-profiles.md) (whose profile key is `model_text`, there being no gateway), [Security](../security.md), and the [Roadmap](../roadmap.md) carry it.
