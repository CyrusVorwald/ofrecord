# ADR 0009: Model calls without a gateway service: provider adapters in process, egress by the profile, the blind sample as the gate

**Status:** Accepted. The refusal bullet is superseded by ADR 0010. The rule the `rationale` bullet cites, that no model-written text reaches a person, is amended by ADR 0017 and again by ADR 0020, for an Agent's own Decisions and the Drafts shown to the people who may confirm them; dropping `rationale` stands.

## Context

Checks need typed answers from Jev and from Claude Haiku 5.5 in SaaS, and from whatever endpoint an agency authorizes inside its boundary. Phase 3 adds text completion. The doctrine fixes the terms. SaaS requires zero retention and no training in a stated region. A boundary makes no call outside its profile and allows no vendor-controlled endpoint (ADR 0005). The profile selects adapters and the core never imports one (ADR 0006). Imports follow ADR 0007's four reasons. A call has 2 seconds. The roadmap names "one internal gateway, provider and region per profile, zero retention". Evidence: `docs/research/model-gateway.md`.

The earlier draft of this ADR built a gateway service, `apps/gateway`, so that the API would hold no provider key and make no egress to a provider, and fitted a calibration map so that Claude's stated probabilities could gate `decide`. An adversarial review of that draft (2026-10-08) found three faults that change the decision. Keyless identity and a network egress rule give both halves of the gateway's reason without a gateway, and in every boundary the API already calls the model through `endpoint`. A map fitted on `advise` runs measures agreement with a reviewer who saw the result, while the spec already gates `decide` per Check on blind decisions. And the draft's `rationale` would put model-written and submitted text before people. The review also found four of the draft's reasons against buying a gateway wrong.

## Decision

### Serving: no gateway service now

- **Adapters in process.** `jev` and `claude` are ordinary port adapters in `packages/adapters/*`, run in the API process as the spec first had `jev`, selected by the profile loader, each calling its provider over `fetch` and each running the typed-decision contract suite `pnpm adapter-contracts` enforces. `fixture` stays for dev and tests, `endpoint` for a service an agency authorizes, and `none` leaves Checks unavailable.
- **Credentials.**
  - Anthropic: workload identity federation where the platform issues identity tokens, which in SaaS on Google Cloud is the metadata server. The adapter exchanges that token at `POST /v1/oauth/token` (RFC 7523) for a short-lived one held in memory, so no static secret exists. Elsewhere, an API key read through the KMS port.
  - Vertex: the platform's IAM, with a token from the metadata server.
  - Jev: a key read through the KMS port, as `model-decisions-key` is today.
- **Egress by the profile.** The profile's allowed-service list is the one source of truth: each provider's host, and the model and region an adapter may use. Two things enforce it. The loader refuses to start an adapter whose host, pinned model, or region is not on the list. The network refuses every other destination: in SaaS the platform's egress rules, built from the same list, and in a boundary the boundary's own controls, which Phase 4's outbound-call assertion in CI checks. A claim about egress means nothing in code alone, so this is a network control the deployment kit carries, with its control statement. The rule covers every service the API calls, WorkOS and Postmark among them, not only models.
- **The roadmap's gateway becomes a decision point.** "One internal gateway" is weighed when a second consumer arrives (Phase 3's Agents and text completion, or a second application) or when a profile requires one egress point. A gateway then holds no task logic: no question, schema, probability, or threshold. The first candidate is agentgateway (Linux Foundation, Rust, Apache-2.0, a distroless image, a FIPS build, a model allow-list, key injection, content logged only on opt-in), bought once a CI test against its pinned image proves its defaults off: a canary prompt found nowhere on disk or in its logs, 401 without a key (inference is open until one line of policy is set), an unlisted model refused, an abort at the deadline, and no DNS lookup but the provider's. The earlier draft's `apps/gateway`, a Hono passthrough of about 300 lines, is the fallback if no bought one passes.
- **Reversible through the port.** Adapters send provider-native bodies, so a gateway later is a URL and a key in the profile. An agency's own authorized gateway, such as API Management, is a URL in the same way. Such a gateway may log content by its own defaults; that is the agency's control, and the run record stays the product's account of what a Check read.

### Prediction: the port, with three corrections

The port is the typed `predict` contract the product owns: `AnswerInput`, `AnswerOutput`, and `ModelDescription`, as a model-serving platform's predict API serves classifiers and judges alike. `describe()` is the model card. The product owns the thresholds, the evaluation set, and scoring.

- `jev`: a field mapping to `/v1/systemone`, pinned to `jev-1.13.0`, never an alias. `yes_no` maps to Jev's `noul` type, and `choice` maps one to one. A `score` maps to levels when its range holds 10 values or fewer, and is `unsupported` otherwise; `value` is `unsupported`. An answer from any model but the pinned one is `provider_error`.
- `claude`: the Messages API on `claude-haiku-5-5`, with `thinking` disabled and one fixed structured-output schema, ids and ranges checked in code. The model states yes as an integer 0 to 100 and an integer per choice. In SaaS it calls Anthropic directly with `inference_geo: "us"`, the workspace held to `us`.

Three corrections to the earlier draft:

- **A refusal is terminal.** Claude's `stop_reason: "refusal"` is a billed answer that repeats on retry, and planted text can draw it. The adapter answers each question of the call `unsupported`, so the run is stored as could not run (`unavailable`, `unsupported`) and never retried. Under `require` the submit is held as for any run that could not run, and nothing is decided. Any other `stop_reason` but `end_turn` stays `provider_error`.
- **Jev's score is probability-weighted** and may fall between levels, so the adapter returns the most likely level from `probabilities`, not `score`.
- **The grammar cache lapses** 24 hours after last use. The first call after a lapse compiles the schema and may pass 2 seconds; it is stored as `timeout`, as any timeout is.

Kept from the earlier draft:

- **Confidence has one meaning.** `confidence` is the probability the model gives to the answer it returns: `max(p, 1 - p)` for yes or no, the top probability for a choice, the most likely level's for a score, and the stated probability for a value. For yes or no it repeats the probability. It exists so the threshold rule reads one field across answer types, and the contract suite holds it to `max(yes, 1 - yes)` or null. Jev, OpenAI, and Vercel use the word for the concentration of a distribution, so the spec defines it and the suite checks it; no field is renamed in the port now. An adapter computes it from the probabilities and does not read Jev's `confidence` field.
- **The division is declared.** Per-choice numbers that do not sum to 1 are divided by their sum in the adapter, which declares it with its selection in `DECISIONS.md` and carries its own version in `model.version`. A sum of zero or a number out of range is `provider_error`. The rule against renormalising binds the service and `endpoint`, not the adapter that turns a model's numbers into the port's.
- **No `rationale`.** *(Amended by ADR 0017: model-written text may now reach the person who asked the assistant, labelled, and the record only when a person sends it. A Check's answer still carries no text.)* The earlier draft added the model's own text per answer, stored and printed by the Audit package. It is dropped because it breaks three written rules. No model-written text reaches a person (`DECISIONS.md`), and the Audit package's File is visible to the requester and every Member who reads the Case (`docs/audit-package.md`). Run records hold no submitted text (Assisted submission, Privacy and data handling), and a rationale quotes the state. Section 11 prints a value "as parsed and never as the model wrote it". It would also carry a requester's planted instructions to an auditor, and spend output tokens inside 2 seconds.

### Judging: the blind sample is the gate

A stated probability from a generative model is not a measurement, and a calibration map does not make it one. A map fitted on `advise` runs measures agreement with a reviewer who saw the result beside the Evidence. Stated values cluster at coarse steps, so a map relabels a few levels and adds no resolution. A map pooled per adapter and answer type does not match a gate applied per Check, and can be right on average and wrong for each Check. Composing maps loses the raw values the record keeps.

The spec already has the right gate, and A6 and A8 built it. A `decide` Check is sampled at 0.5 until 60 of its submissions are scored under the model in force, and 60 with no miss bound its error under 5 percent at 95 percent confidence, per Check and on decisions people made blind (Assisted submission, Sampling). So:

- **`reportsConfidence` is measured.** It is a property of an adapter version, measured once on the evaluation set, whose items have known answers: accuracy and calibration error on held-out items, against a bound recorded in `DECISIONS.md` with the figures. With it true, `require` and `decide` are reachable and each Check's blind sample does the rest. With it false, the adapter's ceiling is `advise` and every Check on it runs there.
- **Neither model is believed on the vendor's word.** `claude` ships with `reportsConfidence: false` and earns true on the evaluation set. So does `jev`, whose one independent measurement is 0.157 ECE.
- **No map, no composition.** Answers are stored as the adapter returns them.
- **Self-consistency is deferred, not rejected.** k parallel calls take about one call's wall clock at k times the cost. It is an option for the `decide` job, measured on the evaluation set when it is weighed.

### Doctrine fit

- **One allow-list.** The earlier draft kept three: the profile shape's allowed adapters, the gateway's providers, models, and regions, and the model pinned in each adapter. A model change touched all three and nothing checked that they agreed. Now the profile is the source of truth: its shape says which adapters it may select, its list says which hosts, models, and regions they may use, and an adapter refuses to start outside it.
- **Every shape alike.** The `endpoint` adapter already calls the agency's model from the API in every boundary shape. With `jev` and `claude` in process too, every shape makes its model calls from the API under one egress rule.
- **No import.** `fetch` covers the identity exchange, the metadata-server token, and each provider. The Anthropic SDK is not taken: an adapter sends one request with a handful of fields, and the SDK's default retries and long timeout would have to be turned off. ADR 0007 reason 3 is weighed again for Bedrock's request signing when that route comes.
- **Jev's terms.** TypeSafe's zero retention goes in the Order, which controls the MCA (§16.14), and overrides the MCA's perpetual rights to derive telemetry and to monitor for abuse from customer data (§4.1(c)(i) and (ii), §4.3).
- **Claude's routes.** Haiku 5.5 has no regional Vertex endpoint yet, only global or multi-region, and no structured outputs on Bedrock. Google's zero-retention measures do not name partner models. So the SaaS route today is Anthropic directly with `inference_geo: "us"` under zero retention arranged through sales. Vertex's `us` multi-region becomes an option once Google confirms in writing that its measures cover Claude. Bedrock waits on structured outputs and on a boundary that authorizes it.

## Alternatives considered

- **The fused layers of the first draft, rejected.** A gateway that speaks the port puts prediction and judging in the serving layer, and cannot carry Phase 3's text without a second contract.
- **A gateway service of our own now, rejected.** Its reason, no provider key and no egress in the API, is had without it: Anthropic and Vertex are keyless, the network rule it would need anyway enforces egress by itself, and in boundaries it would carry no Check traffic. It adds a service with its own identity, secrets, TLS hop, and control statement for one caller, the surface ADR 0004 rejects. It stays the fallback when a gateway is weighed.
- **A hosted gateway, rejected.** Cloudflare, Vercel, OpenRouter, and Portkey each add a processor to the SaaS zero-retention chain on terms that are not ours, and none runs in a boundary. Cloudflare logs payloads by default and its zero retention excludes our own keys. Vercel processes its hop in any region and retries a failed request on its own credentials. OpenRouter's zero retention excludes first-party Anthropic. Hosted Portkey keeps full logs 3 or 30 days.
- **A self-hosted gateway now, rejected on corrected reasons.** The earlier draft was wrong four times. Bifrost enforces authentication on a fresh install. Portkey's `2.0.0` is a dormant pre-release, as is its `main`. Kong 3.9.3 (Apache-2.0) has a passthrough route type, and only Anthropic-format conversion is Enterprise. Envoy's `aigw run` works without Kubernetes, though it downloads Envoy at run time. Its FIPS objection does not stand either: the worker already runs on an image that is not distroless, and the product has no Dockerfile yet. What stands is that one caller does not need a gateway. LiteLLM is out on its own record: its PyPI packages 1.82.7 and 1.82.8 were compromised in March 2026, it has four critical advisories this year, and its proxy pins a proprietary `litellm-enterprise`. agentgateway is the candidate when a gateway is weighed.
- **A calibration map, rejected.** It would fit data that is not blind, add no resolution, pool what is gated per Check, and lose raw values.
- **`rationale`, rejected.** It breaks three written rules and relays injected text.

## Consequences

- The deployment kit and SaaS's infrastructure carry an egress rule built from the profile's allowed-service list, and a control statement that names it. Until the rule exists, "no egress outside the profile" is a property of the code only.
- In SaaS the API process holds Jev's key, and Anthropic's where federation is unavailable, through the KMS port.
- Each adapter version has an evaluation-set run with its figures in `DECISIONS.md`: accuracy, calibration error on held-out items, p50 and p95 latency, refusals, and the bound it met or missed.
- Checks on Claude and on Jev start at `advise`. `require` and `decide` wait on measurement, and then on each Check's blind sample.
- `jev` waits on its terms in writing (above).
- A gateway service is revisited at Phase 3's second consumer.
- Specifications changed on acceptance:
  - [Assisted submission](../assisted-submission.md) gained the meaning of `confidence`, the adapter's division, refusal as `unsupported`, `reportsConfidence` as a measured property, and the `jev` and `claude` adapters called from the API with their credentials.
  - [Deployment profiles](../deployment-profiles.md) gained `jev` and `claude` in SaaS, each provider's host, model, and region on the allowed-service list, and the secrets. The profile key `model_gateway` became `model_text`, and the "Model gateway" rows read "Model", since there is no gateway.
  - [Security](../security.md)'s model-provider row names the egress rule as the control.
  - [Roadmap](../roadmap.md): Phase 3's "one internal gateway" became the decision point above. ADR 0005's "model gateway" reads as the model port.
  - The fixture file's yes or no entries took `max(yes, 1 - yes)` as their confidence.

## What reverses it

The port stays whatever serves it. Adapters send provider-native bodies, so a gateway, bought or built, replaces direct calls by a URL and a key, and an agency may answer the port with its own service through `endpoint` or put its own gateway's URL in the profile. Federation falls back to a key through the KMS port. A Check that measured well and then misses shows it in its figures, and its author lowers it; a new adapter version restarts proving. Self-consistency can join `claude` as a new adapter version. None of these touches the core.
