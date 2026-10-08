# ADR 0009: One model gateway the product owns, speaking the port's contract, with a translator per provider

**Status:** Proposed

## Context

Checks need typed answers from Jev and from Claude Haiku 5.5 in SaaS, and from whatever endpoint an agency authorizes inside its boundary. The doctrine already fixes the contract: the model port's `AnswerInput`, `AnswerOutput`, and `ModelDescription`, served by the `endpoint` adapter over one URL, "a thin translator the deployment owns" behind it ([Assisted submission](../assisted-submission.md), The endpoint adapter). It also fixes the terms. SaaS requires zero retention and no training in a stated region. A boundary makes no call outside its profile. Imports follow ADR 0007's four reasons, and a call has 2 seconds. The roadmap names "one internal gateway, provider and region per profile, zero retention". Cloudflare and Vercel both sell AI gateways. Evidence: `docs/research/model-gateway.md`.

No gateway on the market, hosted or self-hosted, speaks typed decisions with a confidence for Claude, since Anthropic returns no probabilities. The translator is ours whichever gateway sits around it.

## Decision

The canonical pattern is an AI gateway the product owns, in its egress form: one internal service alone holds the provider keys and translates one contract the product defines to each provider. It is Evans's anti-corruption layer placed at the network edge.

- **The contract is the port's.** The gateway answers the `endpoint` adapter's contract and nothing else: `GET` answers the `ModelDescription`, and `POST` takes an `AnswerInput` and answers an `AnswerOutput`, at one URL per deployment. It checks the bearer key, and it validates input and output with the port's own `answerInputProblems` and `answerOutputProblems`. The API keeps three typed-decision adapters, `none`, `fixture`, and `endpoint`; every provider is reached through `endpoint`.
- **Translators are ModelPort adapters.** Each lives in `packages/adapters/*` and runs the typed-decision contract suite, which `pnpm adapter-contracts` already enforces. The gateway imports them, and nothing else does, as `apps/api/src/profile.ts` alone imports adapters in the API. The gateway wraps exactly one translator, chosen by its configuration at start.
  - `jev`: `POST /v1/systemone` over `fetch`. Pinned to `jev-1.13.0`, never an alias. `yes_no` is a noul, and `choice` maps one to one. A `score` maps to levels when its range holds 10 values or fewer, and is `unsupported` otherwise. `value` is not among its answer types. An answer from any model but the pinned one is `provider_error`.
  - `claude`: the Messages API over `fetch`, on `claude-haiku-5-5`, with `thinking` disabled and one fixed structured-output schema, so its grammar compiles once and ids and ranges are checked in code. Any `stop_reason` but `end_turn` is `provider_error`. It has two routes. `anthropic` sets `inference_geo: "us"`. `vertex` uses the `us` multi-region and a token from the platform's metadata server. A `bedrock` route waits on a boundary that authorizes Bedrock and on structured outputs there.
  - `fixture`: the existing adapter, served by the gateway in dev and in CI, so the `endpoint` adapter and the gateway are tested against each other.
- **Confidence has one meaning.** `confidence` is the probability the model gives to the answer it returns: `max(yes, 1 - yes)` for yes or no, the top probability for a choice or a score, and the stated probability for a value. Translators compute it from the probabilities and never pass a provider's own summary through. Per-choice numbers that do not sum to 1 are divided by their sum in the translator, which says so; the rule against renormalising binds the service and the `endpoint` adapter, not the model behind the URL.
- **Confidence is reported once it is measured.** A translator answers `reportsConfidence: true` only after its confidence, with any calibration map fitted on the evaluation set and then on scored runs, meets the ECE bound recorded in `DECISIONS.md` on held-out items. Until then it answers `false`, and its Checks run at `advise`. `model.version` joins the provider's pinned version, the translator's version, and the map's, so any change restarts proving.
- **Where it runs.** It is an app in the monorepo, `apps/gateway`, on Hono, in the API's image with its own entry point, as the worker has (ADR 0004). It runs as its own process, under its own service account, with its own secrets.
  - Dev: `pnpm dev` may start it beside the API with a developer's key, or serving the fixture. The dev profile keeps `fixture` in process for tests. The dev translator under `dev/` that the spec allows is no longer needed.
  - SaaS: a second service from the same image. Only the API reaches it, and it is the only service with egress to the provider.
  - A boundary: our gateway inside the boundary, pointed at the agency's authorized endpoint, or the agency's own service answering the same contract. Either way the profile allows one URL.
- **The shape lists the translators it allows.** `jev` and `claude` on the `anthropic` route run in dev and SaaS only. A boundary runs a cloud route inside the boundary it authorized, or none. The gateway refuses to start on any other, as the API refuses an adapter its shape does not allow.
- **What it does not do.**
  - It caches nothing, since a stored run is the product's.
  - It logs the request id, translator, model, status, latency, and usage, and never state, questions, or answers.
  - It falls back to no other provider or model, since the model in force is one and named.
  - It retries nothing, and aborts the provider's call at `timeoutMs`; the job queue already retries.
  - It keeps no budget or dashboard, since usage is stored per run.
  - It puts no third-party gateway in the path.
- **No import.** `fetch` covers Jev, the Messages API, and Vertex on the platform. The Anthropic SDK is not taken: the translator sends one request with a handful of fields, and the SDK's default retries and long timeout would have to be turned off. ADR 0007 reason 3 is weighed again for Bedrock's request signing when that route comes.

## Alternatives considered

- **A hosted gateway in the path (Cloudflare, Vercel, OpenRouter, Portkey), rejected.** None can serve a boundary. Each adds a processor, a region, and a log to the SaaS zero-retention chain. Cloudflare logs prompts by default, and its zero retention covers only traffic billed on its own credentials. OpenRouter's excludes first-party Anthropic. Portkey keeps full logs. Each still needs our translator, and what it adds beyond one is keys, retries, fallback, and dashboards the doctrine does not want.
- **Vercel's `/v1/evaluate` with Jev as SaaS's translator target, rejected for now and kept for dev.** It is the closest thing to the port, and it serves Jev today under Vercel's zero-retention agreements. But its hop is processed in any Vercel region until pinned hosts ship. A failed BYOK request is retried on Vercel's own credentials, so the chain of terms is Vercel's, not ours. Jev has two providers there, so `only` and no fallbacks are required. Routing metadata is kept 30 days. In dev, a translator to it can run the evaluation set against Jev before TypeSafe grants direct access.
- **A self-hosted gateway with our translator as its plugin (LiteLLM, Portkey, Bifrost, Envoy's Agent Router), rejected.** None speaks the port or returns a confidence for Claude, so it would sit behind a translator we write anyway. Each adds an image to scan and defaults that oppose zero retention: Bifrost logs prompts for 365 days and fetches from its vendor daily. LiteLLM is a 2 GB Python image with a proprietary directory, and Portkey's `main` drops Anthropic structured outputs. Envoy brings Kubernetes. Their gain is cloud authentication and provider breadth, which two `fetch` routes cover.
- **Provider adapters in the API process, as the spec's `jev` adapter has it today, rejected.** The API would hold provider keys and egress to the internet, and a boundary would still need a translator service for its authorized endpoint, so every provider would have two paths. It stays the reversal: the same adapter package can be selected in process with one profile line.
- **A separate image for the gateway, rejected.** ADR 0004 keeps one image plus processes. The gateway shares the API's base, FIPS posture, and SBOM, and adapter exclusion at build (Phase 4) covers its translators.

## Consequences

- SaaS and the deployment kit gain one service and one runbook entry, not one image. Its egress is the only egress to a provider, which makes "only what a Check reads leaves" checkable at one place.
- Each call crosses one more internal hop inside the 2 second limit; p50 and p95 are measured on the evaluation set with the hop included.
- The translators are ours to keep: the contract suite, replies recorded from each provider for the tests, and the evaluation set before each selection, with its figures in `DECISIONS.md`.
- Checks on Claude start at `advise`, and so do Checks on Jev until its figures meet the bound. `require` and `decide` wait on measurement, not on the vendor's word.
- `jev` and the Vercel path wait on terms in writing: TypeSafe's zero retention must override the MCA's perpetual telemetry right (§4.1, §4.3).
- Specifications change on acceptance:
  - [Assisted submission](../assisted-submission.md) gains the meaning of `confidence`, the translator's division, and the gateway in place of the `jev` adapter.
  - [Deployment profiles](../deployment-profiles.md) has SaaS select `endpoint`, with translators per shape and a typed-decision provider on the allowed-service list.
  - [Security](../security.md)'s model-provider row names the gateway's egress.
  - The fixture file's yes or no entries take `max(yes, 1 - yes)` as their confidence.
- Phase 3's text completion joins the same gateway on the port's own text contract, never on a provider's.

## What reverses it

The port and the `endpoint` contract stay whatever changes behind the URL. A profile may select a translator package in process if the hop ever costs too much. A hosted gateway, such as Vercel's once its region is pinned and its terms are ours, can sit behind a translator for a profile that allows it. An agency may replace the gateway with its own service. None of these touches the core.
