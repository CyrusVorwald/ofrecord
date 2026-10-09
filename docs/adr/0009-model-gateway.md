# ADR 0009: Model calls in three layers: a gateway serves, the port predicts, the adapter judges

**Status:** Proposed

## Context

Checks need typed answers from Jev and from Claude Haiku 5.5 in SaaS, and from whatever endpoint an agency authorizes inside its boundary. Phase 3 adds text completion. The doctrine fixes the terms. SaaS requires zero retention and no training in a stated region. A boundary makes no call outside its profile and allows no vendor-controlled endpoint (ADR 0005). There is one image, FIPS-capable and distroless (ADR 0004). Imports follow ADR 0007's four reasons. A call has 2 seconds. The roadmap names "one internal gateway, provider and region per profile, zero retention". Evidence: `docs/research/model-gateway.md`.

The draft before this one put the typed-decision translators inside the gateway. That fused three layers a model-serving platform keeps apart: serving, which is how any model is called; prediction, the typed contract the product reads; and judging, the discipline that makes a generative model's stated number fit to read as a probability. This decision keeps each in its place.

## Decision

### Serving: the gateway

The gateway is general model calling and nothing about any one task. It knows nothing of Checks, questions, probabilities, or thresholds.

- **Routes.** One URL per deployment, with a provider-native route per provider: Anthropic's Messages API, Jev's `/v1/systemone`, and Vertex; Bedrock when a boundary authorizes it. A route checks the caller's key, injects the provider's credential, and forwards the body untouched.
- **Keys.** The provider keys are held in the gateway and nowhere else. The API holds only its own key to the gateway, `model-gateway-key`, read through the KMS port.
- **Allow-list.** The profile lists the providers, models, and regions the gateway may call. It reads each request's route and model, and its region where the provider takes one in the body, and refuses one outside the list before anything is sent. It refuses to start on a provider the shape does not allow, as the API refuses an adapter.
- **Deadline.** The caller sends its deadline in a header. The gateway aborts the provider's call when it passes and answers 504. It retries nothing, since the job queue already retries.
- **Metering.** It logs the request id the caller sends, the route, model, status, latency, and the usage the provider's answer reports. Nothing of a request's or a response's content is logged or cached. It falls back to no other provider or model, since the model in force is one and named.
- **The one door out.** Phase 3's text completion goes through the same gateway. Its egress is the only egress to a model provider in every shape.

Where it runs:

- **Dev.** `pnpm dev` may start it beside the API with a developer's key, or start none, with the `fixture` adapter in process.
- **SaaS.** A second service from the API's image with its own entry point, as the worker has, under its own service account and secrets. Only the API reaches it, and it alone has egress to the providers.
- **A boundary.** The agency's own gateway, or ours inside the boundary pointed at the endpoints the agency authorized. Either way the profile allows one URL.

**Build a small one.** The gateway is an app in the monorepo, `apps/gateway`, on Hono, with `fetch` only. Each provider route is a thin passthrough: the key injected, the allow-list read, the deadline enforced, the body otherwise untouched. The evidence weighs on serving terms alone.

- **Hosted gateways (Cloudflare, Vercel, OpenRouter, Portkey).** Each is one more processor to name in the zero-retention chain, and none can run in a boundary, so a boundary would need a second serving path. Cloudflare logs full payloads by default, its zero retention covers only traffic billed on its own credentials, and AI Gateway is outside its FedRAMP High list. Vercel keeps no content but keeps routing metadata 30 days, processes its hop in any Vercel region until pinned hosts ship, and retries a failed request on its own credentials, so the terms in force are its agreements, not ours. Its Messages route is a re-implementation served by Anthropic, Vertex, or Bedrock, not a passthrough. OpenRouter's zero retention excludes first-party Anthropic, and it balances across providers by default. Hosted Portkey keeps full logs 3 or 30 days.
- **Self-hosted general gateways (Bifrost, Portkey's MIT gateway, LiteLLM).** Each is a second image and a second supply chain beside ADR 0004's one, with a FIPS posture we cannot show: Bifrost's FIPS claim is in its documentation, not its Dockerfile; LiteLLM is Python on Wolfi, about 2 GB unpacked and not distroless; Portkey's is Node on Alpine. Under ADR 0007, LiteLLM's image carries a proprietary `enterprise/` directory, and Portkey's active `2.0.0` line has no LICENSE file while its MIT `main` has had no release since January 2026. Their defaults oppose zero retention and the boundary rule: Bifrost logs prompts and completions for 365 days, accepts unauthenticated calls, and fetches from its vendor daily; LiteLLM fetches its cost map from GitHub at start; Portkey's `2.0.0` fetches from a control plane unless set private. Each has a raw passthrough route, which is the one part we would use. The rest is retries, fallback, budgets, and dashboards, which spend the 2 seconds, change the one named model, or repeat the usage each run stores. Kong's native passthrough is Enterprise, and Envoy's Agent Router brings Kubernetes.
- **What would make buying right later.** Vercel, once its hop is pinned to a region and zero retention runs on our agreements with no fallback to its credentials. A self-hosted gateway, once a CI test runs its image with our configuration and proves that it writes no content, caches nothing, and calls nothing but the allowed providers. Since adapters send provider-native bodies, either replaces ours by a change of URL.

### Prediction: the port

The port is the typed prediction contract the product owns: `AnswerInput`, `AnswerOutput`, and `ModelDescription`, as a model-serving platform's `predict` API serves classifiers and judges alike. `describe()` is the model card. The product owns the thresholds, the evaluation set, and online calibration through A8's scores.

- **Adapters are ordinary port adapters** in `packages/adapters/*`, selected by the API's profile loader as the spec first had `jev`. Each runs the typed-decision contract suite `pnpm adapter-contracts` enforces, and each reaching a provider calls the gateway's route for it over `fetch`.
  - `jev`: a field mapping to `/v1/systemone`, pinned to `jev-1.13.0`, never an alias. `yes_no` is a noul, and `choice` maps one to one. A `score` maps to levels when its range holds 10 values or fewer, and is `unsupported` otherwise; `value` is `unsupported`. An answer from any model but the pinned one is `provider_error`.
  - `claude`: the Messages API on `claude-haiku-5-5`, with `thinking` disabled and one fixed structured-output schema, so its grammar compiles once and ids and ranges are checked in code. Any `stop_reason` but `end_turn` is `provider_error`. The model states yes as an integer 0 to 100 and an integer per choice. Two routes: `anthropic`, which sets `inference_geo: "us"`, and `vertex`, on the `us` multi-region. A `bedrock` route waits on a boundary that authorizes Bedrock and on structured outputs there.
  - `fixture`: as it is, in process, for dev and tests.
  - `endpoint`: kept for a boundary whose agency answers the port with its own service.
  - `none`: Checks are unavailable.
- **No provider key and no egress in the API.** Every adapter calls the gateway, so the API process holds no provider key and makes no egress to a provider of its own. That is the reason for the gateway, and it stands.
- **Confidence has one meaning.** `confidence` is the probability the model gives to the answer it returns: `max(p, 1 - p)` for yes or no, the top probability for a choice or a score, and the stated probability for a value. An adapter computes it from the probabilities and never passes a provider's own summary through, so Jev's `confidence` field is not read.
- **The division is declared.** Per-choice numbers that do not sum to 1 are divided by their sum in the adapter, which declares it with its selection in `DECISIONS.md` and carries its own version in `model.version`. A sum of zero or a number out of range is `provider_error`. The rule against renormalising binds the service and `endpoint`, not the adapter that turns the model's numbers into the port's.
- **One amendment: `rationale`.** An answer may carry a `rationale`, the model's own text for that answer, 1,000 characters at most. The run stores it in `answers` verbatim. No screen, notice, or sentence of the product renders it. The Audit package prints it as stored, as a judge's record keeps its reasoning and as Phase 3 already requires of Agents. The product rule that no model-written text is shown to a person holds. `endpoint` keeps it as a declared field, and `jev` returns none.

### Judging: the discipline for a generative model

It lives in the `claude` adapter and the service, never in the gateway.

- **A stated probability is not a measurement.** `claude` answers `reportsConfidence: false` at first, so every Check on it runs at `advise`, where its runs are scored.
- **Confidence once it is measured.** `claude` answers `true` only once a calibration map, fitted on the evaluation set and then on scored runs, meets the ECE bound recorded in `DECISIONS.md` on held-out items. The map is a temperature or Platt map until about 1,000 pairs, isotonic past that, pooled per adapter, model version, and answer type, since per-Check maps starve at 60 scored submissions.
- **The map is configuration.** The adapter loads it at start and still keeps nothing. Its version joins `model.version`, so a new map restarts proving as a new model does. A map is fitted on the answers stored under the version in force, so it composes onto the one before it.
- **The service supplies the pairs.** The evaluation set's known answers seed the map, and A8's hits, misses, and false alarms extend it.
- **Jev meets the same bar.** Its probabilities come from the model, but one independent study puts its calibration at 0.157 ECE. `jev` starts at `false` unless its figures on our evaluation set meet the bound.

### No import

`fetch` covers every gateway route and every adapter. Vertex takes a token from the platform's metadata server. The Anthropic SDK is not taken: an adapter sends one request with a handful of fields, and the SDK's default retries and long timeout would have to be turned off. ADR 0007 reason 3 is weighed again for Bedrock's request signing when that route comes.

## Alternatives considered

- **The fused layers of the previous draft, rejected.** A gateway that speaks the port puts prediction and judging in the serving layer: it cannot carry Phase 3's text without a second contract, and its calibration sits away from the scores that fit it.
- **A hosted gateway in the path, rejected for now.** A processor and a region added to the SaaS zero-retention chain on terms that are not ours, and no boundary form, as weighed above.
- **A self-hosted general gateway, rejected for now.** A second image and supply chain, defaults to prove off, and features the doctrine does not want, around the passthrough we would use, as weighed above.
- **Adapters calling providers from the API, rejected.** The API would hold provider keys and egress to the internet. It stays the reversal.
- **A separate image for the gateway, rejected.** ADR 0004 keeps one image plus processes. The gateway shares the API's base, FIPS posture, and SBOM, and adapter exclusion at build (Phase 4) covers its routes.
- **Confidence by sampling Claude several times, rejected.** Temperature is fixed at 1.0, five samples give steps of 0.2, the cost multiplies, and it does not fit 2 seconds.

## Consequences

- SaaS and the deployment kit gain one service and one runbook entry, not one image. Its egress is the only egress to a model provider, which makes "only what a Check reads leaves" checkable at one place.
- The gateway is small and ours: route tests against recorded providers, an allow-list test, and a test that no log line carries content.
- Each call crosses one more internal hop inside the 2 second limit; p50 and p95 are measured on the evaluation set with the hop included.
- The adapters are ours to keep: the contract suite, replies recorded from each provider for the tests, and the evaluation set before each selection, with its figures in `DECISIONS.md`.
- Checks on Claude start at `advise`, and so do Checks on Jev until its figures meet the bound. `require` and `decide` wait on measurement, not on the vendor's word.
- `jev` waits on terms in writing: TypeSafe's zero retention must override the MCA's perpetual telemetry right (§4.1, §4.3).
- Specifications change on acceptance:
  - [Assisted submission](../assisted-submission.md) gains the meaning of `confidence`, the adapter's division, `rationale`, and the `claude` adapter; `jev` and `claude` reach their providers through the gateway, and the translator under `dev/` goes.
  - [Deployment profiles](../deployment-profiles.md) gains the gateway's URL and key, its allow-list per shape, and `jev` and `claude` in SaaS. The profile key `model_gateway` becomes `model_text`, since the gateway is a service and not an adapter.
  - [Security](../security.md)'s model-provider row names the gateway's egress.
  - [Audit package](../audit-package.md), section 11, prints `rationale` as stored.
  - The fixture file's yes or no entries take `max(yes, 1 - yes)` as their confidence.

## What reverses it

The port stays whatever changes beneath it, and the gateway stays whatever adapter calls it. Since adapters send provider-native bodies, a bought gateway that passes them through replaces ours by a change of URL, and an adapter can call its provider directly with one setting if the hop ever costs too much, at the price of a key in the API. An agency may answer the port with its own service through `endpoint`. None of these touches the core.
