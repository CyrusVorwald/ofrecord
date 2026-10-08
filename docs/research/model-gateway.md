# Model gateway: a hosted gateway, a self-hosted one, or our own

Evidence behind ADR 0009. Three reports of 2026-10-08 stand behind it: hosted gateways read from their documentation, self-hosted gateways read from their source, and the two providers read from their documentation, terms, and one independent evaluation. Every source was read that day. Tags resolve under Sources. "Not stated" means the pages read are silent, not that a feature is absent.

## The question

The owner asked for a model router or gateway, with an adapter, serving Jev and Claude Haiku 5.5, and named Cloudflare's and Vercel's AI gateways. Three things have to be settled for every deployment shape: where a Check's typed questions become a provider's request, which process holds the provider's key, and whether a third party sits in the path.

## What the doctrine already fixes

- **The port.** `answer` takes `AnswerInput` (state parts, 1 to 16 typed questions of `yes_no`, `choice`, `score` with a numeric `min` and `max`, or `value`, and `timeoutMs`) and returns `AnswerOutput` (per answer a probability or value and a `confidence` or null, the model's name and version, usage, latency). `describe` names the one model in force before any call, so a stored run is matched to it, and `reportsConfidence: false` caps every Check at `advise` (`packages/ports/src/model.ts`; [Assisted submission](../assisted-submission.md), The model port, The dial and the ceiling).
- **The `endpoint` adapter's contract.** One URL: `GET` answers the `ModelDescription`, `POST` the `AnswerOutput`. A bearer key, a random `X-Request-Id`, an abort at `timeoutMs`, only declared fields kept, 1 MB at most, and no body, key, or state text in any error. "Any provider sits behind a thin translator the deployment owns" (The endpoint adapter; `packages/adapters/endpoint/src/index.ts`).
- **SaaS.** A provider is selected only under zero retention and no training, in a stated region, in writing. `jev` waits on exactly that ([Deployment profiles](../deployment-profiles.md), Checks per shape).
- **Boundaries.** No outbound call outside the profile, the endpoint inside the boundary or none, and no vendor-controlled endpoint (ADR 0005; [Security](../security.md), Encryption and secrets).
- **One internal gateway.** ADR 0005 routes inference "through the model gateway to the customer's authorized endpoints". The roadmap's Phase 3 says "one internal gateway, provider and region per profile, zero retention". Phase 4 brings adapter exclusion at build and the deployment kit ([Roadmap](../roadmap.md)).
- **Imports.** Only for ADR 0007's four reasons. An adapter calls its provider over `fetch`, and a vendor SDK comes in only under reason 3, recorded in `DECISIONS.md`.
- **Images.** One deployable image plus worker processes, FIPS-capable and distroless (ADR 0004).
- **Typed decisions need probabilities and a confidence.** A yes or no answer is a probability; a model without confidence is read as given, under `advise`.
- **Two seconds.** `checks_timeout_ms` defaults to 2000, and an expired limit is stored as `timeout`. A job retries up to three times (Failure and latency).
- **The product keeps the record.** Runs are stored and never re-run, usage is stored per run, and cost per Check is a query (The run record; Privacy and data handling).

## The candidates

| Candidate | Kind | Speaks the port | Confidence for Claude | Defaults to turn off | In a boundary | Licence and image |
|---|---|---|---|---|---|---|
| Cloudflare AI Gateway | hosted proxy | no; provider shapes or an OpenAI-shaped unified route | none | full-payload logs on [CF-MANAGE][CF-BLOG]; retries that end unbounded [CF-REQ] | no; outside its FedRAMP High list [CF-FEDRAMP] | hosted only |
| Vercel AI Gateway | hosted proxy with a typed-decision API | nearly, through `/v1/evaluate`, for boolean, choice, score [V-DEC] | none on choice and score from a language model [V-DECFB] | provider failover; BYOK falls back to Vercel's keys [V-PRICE] | no | hosted only |
| OpenRouter | hosted router | no; Jev on an alpha endpoint [OR-JEV] | none | load balancing across providers [OR-ROUTE] | no | hosted only |
| Portkey, hosted | hosted proxy | no | none | full logs, 3 or 30 days [PK-PRICE] | no | hosted; now Palo Alto Networks [PK-PANW] |
| LiteLLM | self-hosted proxy | no | none | spend logs; a cost map fetched from GitHub | yes, as our operated image | MIT core with a proprietary `enterprise/` in the same image; Python, about 383 MB compressed |
| Portkey gateway | self-hosted proxy | no | none | in-memory console; v2 adds a control-plane fetch | yes | MIT; Node Alpine, 62 MB; `main` drops Anthropic structured outputs |
| Bifrost | self-hosted proxy | no | none | prompts and completions logged 365 days; anonymous inference; daily vendor fetch | yes | Apache-2.0; Go on Alpine, 91 MB |
| Helicone | self-hosted logging gateway | no | none | bodies stored by design | a 10-service stack | Apache-2.0 worker; Rust gateway now GPL-3.0; maintenance mode |
| Kong AI Gateway | API gateway plugin | no | none | payload logging optional | yes | Apache-2.0 to 3.9; native passthrough is 3.10 and Enterprise |
| Envoy AI Gateway (Agent Router) | Envoy data plane | no | none | not established | on Kubernetes | Apache-2.0; two processes |
| A gateway we own | our service | yes, by construction | as we define and measure it | none to turn off | yes, as our image or the agency's own endpoint | ours; the API's image |

**Cloudflare AI Gateway.** A proxy at `gateway.ai.cloudflare.com/v1/{account}/{gateway}/{provider}` taking each provider's own body, or an OpenAI-shaped unified route [CF-ANT]. A Custom Provider can front any HTTPS endpoint, so our own translator could sit behind it [CF-CUSTOM]. It adds no typed-decision capability. Logging of prompts and responses is on by default for an auto-created gateway and must be turned off per gateway or per request [CF-LOG][CF-MANAGE]. Its zero-retention routing applies only to traffic billed on Cloudflare's credentials, not BYOK, and "ZDR does not control AI Gateway logging" [CF-UB][CF-ZDR-SEARCH]. It is not compatible with Regional Services [CF-DLS], and AI Gateway is not on Cloudflare's FedRAMP High list [CF-FEDRAMP]. Retries spend the deadline, and the final one "will wait until the request completes, regardless of how long it takes" [CF-REQ]. What it would buy is a stored key, a log id, analytics, and spend limits; the product already records usage per run.

**Vercel AI Gateway.** The one candidate close to the port: `POST /v1/evaluate` takes a state and named questions of type `boolean`, `choice`, or `score`, and answers probabilities [V-DEC]. Jev is served there (`typesafe-ai/jev`) by two providers, TypeSafe AI and DigitalOcean [V-JEVMODEL][V-JEV-CL]. The gaps: no `value` type; a score takes ordered labels, not a numeric range; a boolean carries no confidence; a decision answered by a language model through structured output carries no confidence at all [V-DECFB]. Vercel keeps no prompt or response content, but keeps routing metadata 30 days and logs searchable 36 days [V-FAQ][V-LOGS]. Zero retention per request rests on Vercel's own provider agreements; with it on, BYOK keys are skipped unless marked zero-retention, and a failed BYOK request is retried on Vercel's credentials [V-ZDR][V-PRICE]. Inference can be pinned to `us`, but "your request can terminate and be processed in any Vercel region", and region-pinned gateway hosts are "coming" [V-REGION]. Provider failover and opt-in decision fallbacks change the answering model unless `only` is set and fallbacks are off [V-DECFB][V-TIMEOUT]. No FedRAMP authorization was found [V-SOC2-SEARCH].

**OpenRouter.** A router that load-balances a model across providers by default; `only`, `allow_fallbacks: false`, and `zdr: true` restrict it [OR-ROUTE]. First-party Anthropic endpoints are outside its zero-retention set [OR-ZDR]. Jev is on an alpha endpoint [OR-JEV]. A 5.5% fee on credits [OR-PRICE]. Translation stays ours.

**Portkey, hosted.** Full logging by default, 3 or 30 days; metrics-only logging is Enterprise [PK-PRICE][PK-LOGCFG]. Acquired by Palo Alto Networks, closed 2026-05-29 [PK-PANW]. Translation stays ours.

**LiteLLM.** The most current Anthropic support of the self-hosted field: Claude 5.5 ids, native structured outputs, and a per-request deadline answered as 408 (`litellm/llms/anthropic/chat/transformation.py`; `litellm/proxy/litellm_pre_call_utils.py:1311-1324`). Its image is Python on Wolfi, about 383 MB compressed and 2 GB unpacked, not distroless, with a proprietary `enterprise/` directory and a licence check against `license.litellm.ai` for paid features (`litellm/proxy/auth/litellm_license.py:32-64`). Keys and budgets need Postgres. A translator inside it would be Python and would still be ours.

**Portkey gateway.** Stateless MIT TypeScript on Hono, the closest to our stack, with a clean 408 at a 2000 ms deadline (`src/handlers/retryHandler.ts:26-44`). Its `main` drops Anthropic structured outputs (`src/providers/anthropic-base/messages.ts`) and has had no release since 1.15.2 in January 2026. The `2.0.0` line fixes that and brings MongoDB, ClickHouse, Redis, and a control-plane fetch unless set private, with no LICENSE file.

**Bifrost.** Apache-2.0 Go with native structured outputs (`core/providers/anthropic/chat.go:637-640`). By default it logs prompts and completions to SQLite for 365 days (`transports/bifrost-http/lib/config.go:805`), accepts unauthenticated inference, and fetches from `getbifrost.ai` daily (`framework/modelcatalog/datasheet/store.go:19-21`). Its FIPS claim is in its documentation, not its Dockerfile. A translator plugin needs our own dynamically linked build.

**Helicone, Kong, Envoy.** Helicone exists to store bodies, runs self-hosted as about ten services under `wrangler dev` on Node 18, has no Claude 5 ids, and is in maintenance mode after its acquisition. Kong's open-source line appears to end at 3.9, and native Anthropic passthrough is 3.10 and Enterprise. Envoy's AI gateway, now Agent Router, is a sound foundation project, but needs Envoy plus a control plane, in practice on Kubernetes, and a translator would be an `ext_proc` service we write.

**Across all ten.** None speaks `AnswerInput`. None returns a confidence for Claude, since Anthropic returns no log probabilities and every gateway maps them to null or empty (`src/providers/anthropic/chatComplete.ts:605` in Portkey; `core/providers/anthropic/responses.go:1495` in Bifrost) [ANT-OAI]. The translator is ours in every case. What a gateway adds beyond it is provider breadth, cloud authentication, key storage, retries, cross-provider fallback, budgets, and dashboards. Retries spend a 2 second limit, fallback breaks the one named model, budgets and dashboards repeat what each run records, and caching repeats what the product stores. Each one costs an image to scan, a store of its own for most, and logging and caching defaults to turn off.

## The providers

### Jev, from TypeSafe AI

- **What it is.** An HTTP API that takes a `state` and a map of typed questions and returns typed answers with probabilities, never text. Early access since 2026-09-15 [TS-BLOG].
- **The call.** `POST https://api.typesafe.ai/v1/systemone`, bearer key, body `{ state, model, questions }` [TS-API]. `noul` answers the probability of yes and **no confidence**. `choice` answers per-option probabilities that sum to 1 and a `confidence`. `score` takes 2 to 10 ordered levels and answers a probability-weighted level, per-level probabilities, and a `confidence`. There is no extraction type; TypeSafe's advice is a choice over candidates parsed beforehand [TS-JAG].
- **Its confidence.** A published formula over the distribution, not a second measurement: choice `(p_max - 1/n) / (1 - 1/n)`; score from the spread around the peak; for a noul TypeSafe suggests `|2p - 1|` [TS-CONF].
- **Versions.** `jev-1.13.0`; the aliases move when a release ships, so the id is pinned [TS-MODELS].
- **Limits.** Text only, best in English; literal reading, first-option bias, and "State is data, and `jev-1.13` does not treat it as hostile by default" [TS-JAG]. A score range of more than 10 values has no mapping.
- **Latency and price.** "70ms-500ms" end to end, a vendor claim with no SLA [TS-BLOG]. $0.042 per million input tokens, output free; 80 requests per second [TS-MODELS].
- **Retention.** Not zero by default. Zero retention is offered to enterprise customers through sales, with no published terms [TS-LEGAL]. The Master Customer Agreement grants TypeSafe "in perpetuity" a right to derive telemetry from customer data "without restriction" (§4.1, §4.3) [TS-MCA], which a zero-retention addendum would have to override. No training on customer input [TS-PRIV][TS-MCA]. Hosted in the United States [TS-PRIV]. No government authorization found.
- **Independent evidence.** One preprint, not peer reviewed: across 18 classification tasks Jev trails the best language model on 14 of 15 by a median 11.6 macro-F1 points, at a median 44 times lower cost; its median ECE of 0.157 beats the stated confidence of 16 of 19 language models but not Opus 5 (0.066), Fable 5.1 (0.073), or Sonnet 5 (0.075). Its `confidence` field and its top probability calibrate almost alike (0.157 and 0.168) [PRE].
- **To put in writing before `jev` is selected.** A zero-retention addendum covering disk, logs, and backups; that it overrides MCA §4.1(c) and §4.3; what is logged per request and whether abuse monitoring reads content; US-only processing with notice before a change; the current subprocessors and whether GPU providers see content; the no-training commitment for evaluation and reward data; the SOC 2 Type II report; p50 and p99 latency at about 4,000 input tokens; calibration figures for nouls; how long a pinned version is served; and the liability cap, now the greater of 12 months' fees and $50 (MCA §12) [TS-MCA][TS-DPA].

### Claude Haiku 5.5 and Sonnet 5.5, from Anthropic

- **Models.** Haiku 5.5 (`claude-haiku-5-5`, released 2026-10-07) at $0.10 in and $0.50 out per million tokens up to 100k; Sonnet 5.5 (`claude-sonnet-5-5`) at $2 and $10 [ANT-MODELS][ANT-PRICE]. Haiku 4.5 and Sonnet 5 are now legacy.
- **Thinking.** Haiku 5.5 thinks adaptively by default and can turn it off (`disabled`, at effort `high` or below). Sonnet 5.5 cannot; its lowest is `between_tools`. Opus 5.5 refuses `disabled` at every effort [ANT-THINK]. Anthropic publishes no latency in milliseconds; Haiku 5.5 is listed "Fastest" and named for speed-critical work [ANT-LAT]. So Haiku 5.5 with thinking off is the candidate for a 2 second limit, Sonnet 5.5 is not, and p50 and p95 are ours to measure.
- **Typed answers.** Structured outputs (`output_config.format` with a JSON schema) guarantee a schema-valid reply by constrained decoding, except on `stop_reason` `refusal` or `max_tokens`, and enum casing may differ. No `minimum` or `maximum` in the schema, so ranges are checked in code. A grammar compiles on first use and is cached 24 hours; a fixed schema compiles once, one built per request recompiles. Prefill is incompatible [ANT-SO].
- **No probabilities.** The Messages API exposes no log probabilities [ANT-API][ANT-OAI], and models after Opus 4.6 accept only `temperature` 1.0 [ANT-API]. Any probability from Claude is one the model states.
- **Retention.** By default inputs and outputs are deleted within 30 days. Zero retention is enabled per organization through sales and covers the Messages API; under it "only the JSON schema is cached, for up to 24 hours". The Console, Batch, and Files are outside it, and flagged content may be kept up to 2 years under any arrangement [ANT-RET]. No training on customer content [ANT-TERMS]. Batch is asynchronous and kept 29 days, so it is not for us [ANT-BATCH].
- **Region.** `inference_geo: "us"` keeps inference in the US at 1.1 times the price, for Claude 4.6 and later; a workspace can be locked to it [ANT-RES]. On Google Cloud, `us` multi-region or regional endpoints at 10% more, with structured outputs GA [ANT-VTX]. On Bedrock, `us.` profiles, but structured outputs only on the legacy integration [ANT-BR][ANT-SO]. On both clouds the cloud is the processor and Anthropic's zero retention does not apply; Google's two measures (turn off the 24-hour cache, ask for an exception from prompt logging) do not name partner models and must be confirmed [GCP-DG].
- **Government.** "The Claude API ... is not FedRAMP authorized today, so use Bedrock or Vertex" [ANT-GOV]. Vertex under Assured Workloads is FedRAMP High; Bedrock in GovCloud is FedRAMP High and IL4 and IL5 through Sonnet 5.5 and Opus 5.5, Haiku 5.5 not yet listed [ANT-GOV][AWS-FR].

## Confidence, obtained honestly

- **Jev.** Probabilities come from the model. A noul has no confidence and a choice or score has TypeSafe's normalised spread. Both are functions of the distribution the translator already holds, so the translator computes the product's one convention (below) from the probabilities and does not pass TypeSafe's field through. Whether those probabilities are calibrated is a vendor claim; the preprint's 0.157 says to measure it [PRE].
- **Claude.** The model states a probability: per yes or no question the chance of yes as an integer 0 to 100, per choice an integer each, per value the chance the text found is the one asked for. Stated confidence beats a model's own token probabilities for models tuned on human feedback [TIAN], tends to overconfidence [XIONG], and on closed-label tasks ranged from 0.066 (Opus 5) to 0.167 (Haiku 4.5) in ECE [PRE]. Haiku 5.5 is unmeasured. A second "confidence" number asked beside the probability is the same signal twice. Sampling several times and counting is coarse, multiplies the cost, and runs at a fixed temperature of 1.0, so it is no use within 2 seconds.
- **Calibration on our own outcomes.** A map from stated to observed probability is ordinary post-hoc calibration: temperature or Platt scaling for small samples [GUO][SKL], isotonic past about 1,000 pairs [SKL]. The preprint's single temperature cut the worst models' ECE from 0.312 to 0.060 [PRE]. The evaluation set the spec already requires seeds it. A8's scores extend it, pooled per translator, model version, and answer type, since per-Check maps starve at 60 scored submissions and the labelled set leans to clear outcomes. The map is configuration loaded at start, so the translator still keeps nothing, and its version is part of `model.version`, so a new map restarts proving as a new model does.
- **The rule for both.** A translator answers `reportsConfidence: true` only once its confidence, after any map, meets a recorded ECE bound on held-out evaluation items; until then it answers `false` and its Checks stay at `advise`, where they collect scored runs. The figures go in `DECISIONS.md` with the selection, as the spec asks. Claude starts at `false`. Jev starts at `false` too unless its own figures on our evaluation set meet the bound: the vendor's claim is not our measurement.

## Two open points in the specification

1. **What `confidence` means, and how it relates to `yes`.** The spec leaves it undefined, and Jev's `|2p - 1|` and the top probability `max(p, 1 - p)` differ: at the default threshold of 0.8, the first needs a yes of 0.9 or more (or 0.1 or less), the second 0.8 or more. Calibration defines confidence as the probability given to the answer returned [GUO], and ECE measures exactly that quantity; the Check's threshold and the steering probe's comparison are already on the probability scale. So: `confidence` is the probability the model gives to the answer it returns. For yes or no, `max(yes, 1 - yes)`; for a choice, the top choice's probability; for a score, the most probable level's; for a value, the stated probability the text found is right. The contract suite can then hold a yes or no answer's confidence to `max(yes, 1 - yes)` or null, and the fixture file's entries move to match.
2. **A translator's per-choice numbers that do not sum to 1.** Claude's integers will not reliably sum to 100, and the contract allows 1e-6. The rule "an answer is stored as the model gave it, never renormalised" binds the service and the `endpoint` adapter. Behind the URL, the answering model is the provider's model under a named translator, so the translator divides by the sum, says so in its description, and carries its own version in `model.version`. A sum of zero, or a number out of range, is `provider_error`.

## Conclusion

No gateway on the market, hosted or self-hosted, speaks typed decisions with a confidence for Claude. Vercel's `/v1/evaluate` comes closest and still leaves out `value`, numeric scores, and confidence for a boolean. In every case the translator from `AnswerInput` to a provider's request is ours to write and test. The canonical pattern for this is the one the roadmap already names: an internal AI gateway the product owns, an egress service that alone holds the provider keys and translates the product's own contract to each provider. That is Evans's anti-corruption layer placed at the network edge [ACL]. It speaks the `endpoint` contract, so the product's side is identical in every shape and an agency may answer the same contract with its own service.

Hosted gateways fail the boundary outright and add a processor, a region, and a log to the SaaS zero-retention chain. Cloudflare logs prompts by default and its zero retention excludes BYOK. Vercel's hop is processed in any region until pinned hosts ship, and its zero retention rests on its agreements rather than ours. Vercel's `/v1/evaluate` with Jev pinned (`only: typesafe-ai`, no fallbacks, zero retention per request) is the one hosted path worth keeping. It is fit for dev, to run the evaluation set against Jev before TypeSafe grants direct access. It is not fit for SaaS until Vercel pins the gateway's region and we hold the chain of terms in writing. Self-hosted gateways would sit behind our translator and add an image, a store, and defaults that oppose zero retention, for retries, fallback, and budgets the doctrine does not want.

## Sources (all read 2026-10-08)

Hosted gateways:
- [CF-ANT] https://developers.cloudflare.com/ai-gateway/usage/providers/anthropic/
- [CF-CUSTOM] https://developers.cloudflare.com/ai-gateway/configuration/custom-providers/
- [CF-REQ] https://developers.cloudflare.com/ai-gateway/configuration/request-handling/
- [CF-LOG] https://developers.cloudflare.com/ai-gateway/observability/logging/
- [CF-MANAGE] https://developers.cloudflare.com/ai-gateway/configuration/manage-gateway/
- [CF-BLOG] https://blog.cloudflare.com/workers-ai-gateway-unification/ (2026-08-07)
- [CF-UB] https://developers.cloudflare.com/ai-gateway/features/unified-billing/ ; [CF-ZDR-SEARCH] a search summary of the same page on ZDR scope
- [CF-DLS] https://developers.cloudflare.com/data-localization/compatibility/
- [CF-FEDRAMP] https://www.cloudflare.com/trust-hub/compliance-resources/fedramp/
- [V-DEC] https://vercel.com/docs/ai-gateway/modalities/evaluation ; [V-DECFB] https://vercel.com/docs/ai-gateway/models-and-providers/evaluation-fallbacks
- [V-JEVMODEL] https://vercel.com/ai-gateway/models/jev ; [V-JEV-CL] https://vercel.com/changelog/typesafe-ai-jev-now-available-on-ai-gateway
- [V-PRICE] https://vercel.com/docs/ai-gateway/pricing ; [V-ZDR] https://vercel.com/docs/ai-gateway/security-and-compliance/zdr
- [V-REGION] https://vercel.com/docs/ai-gateway/security-and-compliance/regional-inference ; [V-TIMEOUT] https://vercel.com/docs/ai-gateway/models-and-providers/provider-timeouts
- [V-FAQ] https://vercel.com/docs/ai-gateway/faq ; [V-LOGS] https://vercel.com/docs/ai-gateway/observability-and-spend/logs
- [V-SOC2-SEARCH] search results incl. https://security.vercel.com/ (no FedRAMP found)
- [OR-ROUTE] https://openrouter.ai/docs/guides/routing/provider-selection ; [OR-ZDR] https://openrouter.ai/docs/guides/features/zdr ; [OR-JEV] https://openrouter.ai/docs/guides/community/jev ; [OR-PRICE] https://openrouter.ai/pricing
- [PK-PRICE] https://portkey.ai/pricing ; [PK-LOGCFG] https://portkey.ai/docs/product/administration/configuring-request-logging ; [PK-PANW] https://investors.paloaltonetworks.com/news-releases/news-release-details/palo-alto-networks-acquire-portkey-secure-rise-ai-agents (search summary)

Self-hosted gateways, read from shallow clones; paths above are relative to each: LiteLLM `BerriAI/litellm` 0e26edf (v1.106.0); Portkey `Portkey-AI/gateway` `main` 669825c and branch `2.0.0`; Bifrost `maximhq/bifrost` at v2.2.x; Helicone `Helicone/helicone` and `Helicone/ai-gateway`. Kong (https://developer.konghq.com/plugins/ai-proxy/, https://github.com/Kong/kong/discussions/14405) and Agent Router (https://theagentrouter.ai/docs/, https://theagentrouter.ai/release-notes/) from documentation only.

Providers:
- [TS-BLOG] https://typesafe.ai/blog/introducing-system-one-models-and-jev
- [TS-API] https://docs.typesafe.ai/api.md ; [TS-MODELS] https://docs.typesafe.ai/models.md ; [TS-CONF] https://docs.typesafe.ai/confidence.md
- [TS-JAG] https://docs.typesafe.ai/model-jaggedness/jev-1.13.md ; [TS-LEGAL] https://docs.typesafe.ai/legal.md
- [TS-PRIV] https://typesafe.ai/legal/privacy-policy ; [TS-MCA] https://typesafe.ai/legal/mca ; [TS-DPA] https://typesafe.ai/legal/data-processing
- [PRE] Ibrahim and Zaki, "Evaluating Decision Models for Text Annotation in Computational Social Science", https://arxiv.org/abs/2609.24574
- [ANT-MODELS] https://platform.claude.com/docs/en/about-claude/models/overview.md ; [ANT-PRICE] https://platform.claude.com/docs/en/about-claude/pricing.md
- [ANT-THINK] https://platform.claude.com/docs/en/build-with-claude/thinking.md ; [ANT-LAT] https://platform.claude.com/docs/en/test-and-evaluate/strengthen-guardrails/reduce-latency.md
- [ANT-SO] https://platform.claude.com/docs/en/build-with-claude/structured-outputs.md ; [ANT-API] https://platform.claude.com/docs/en/api/messages/create.md ; [ANT-OAI] https://docs.anthropic.com/en/api/openai-sdk (search summary)
- [ANT-RET] https://platform.claude.com/docs/en/manage-claude/api-and-data-retention.md ; [ANT-BATCH] https://platform.claude.com/docs/en/build-with-claude/batch-processing.md ; [ANT-TERMS] https://www.anthropic.com/legal/commercial-terms
- [ANT-RES] https://platform.claude.com/docs/en/manage-claude/data-residency.md ; [ANT-VTX] https://platform.claude.com/docs/en/build-with-claude/claude-on-vertex-ai.md ; [ANT-BR] https://platform.claude.com/docs/en/build-with-claude/claude-on-amazon-bedrock.md
- [GCP-DG] https://docs.cloud.google.com/vertex-ai/generative-ai/docs/data-governance
- [ANT-GOV] https://claude.com/solutions/government ; [AWS-FR] https://aws.amazon.com/compliance/services-in-scope/FedRAMP/amazon-bedrock-models/

Calibration and pattern:
- [GUO] Guo et al., "On Calibration of Modern Neural Networks", ICML 2017, https://arxiv.org/abs/1706.04599
- [TIAN] Tian et al., EMNLP 2023, https://arxiv.org/abs/2305.14975 ; [XIONG] Xiong et al., ICLR 2024, https://arxiv.org/abs/2306.13063
- [SKL] https://scikit-learn.org/stable/modules/calibration.html
- [ACL] Evans, *Domain-Driven Design* (2003), the anti-corruption layer; https://learn.microsoft.com/en-us/azure/architecture/patterns/anti-corruption-layer (a pattern reference, not part of the reports)
