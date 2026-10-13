# Adversarial review: ADR 0009 (model gateway, port, judge)

Reviewed: `docs/adr/0009-model-gateway.md` (Proposed) and `docs/research/model-gateway.md` at HEAD 7105ed2. Every web source was read 2026-10-08. Clones were shallow, under `scratchpad/adr-review/`, read only, and are now removed. Commits read: Bifrost 2fda420, Portkey `main` 669825c and `2.0.0` 8febc1d, LiteLLM 0ae62c5, agentgateway 85d1f08, envoyproxy/ai-gateway 35307e5, TensorZero 62eb8f6, and Kong `master` and tag 3.9.3 read raw on GitHub. Limits: the web-search budget ran out partway through. Netflix, Shopify, Pinterest, Grab, Roblox, Apigee, Unify, Not Diamond, Martian and "Bricks" were not researched beyond repository metadata, and LangSmith's evaluator fields were not confirmed. Rows marked [secondary] rest on a third-party write-up.

## 1. The build decision

### The ADR's stated defects, checked at HEAD

| ADR claim | At HEAD | Can it be turned off? | Can CI prove it off? |
|---|---|---|---|
| Bifrost logs prompts and completions for 365 days | True: `EnableLogging: true`, `DisableContentLogging: false` (`transports/bifrost-http/lib/config.go:805-806`); `defaultRetentionDays = 365` (`framework/logstore/cleaner.go:16`) | Yes, `client.enable_logging: false` | Yes: send a canary prompt, then assert there is no `logs.db` and no canary in the data directory |
| Bifrost accepts unauthenticated calls | **False on a fresh install**: `EnforceAuthOnInference: true` (`config.go:808`), and an unset value resolves to true (`config.go:1546-1553`). It stays off only on an upgraded database that stored false | Already on by default | Yes: a call with no key gets 401 |
| Bifrost fetches from its vendor daily | True: `getbifrost.ai/datasheet` every 24 hours (`framework/modelcatalog/datasheet/store.go:19-21`). Not in the ADR: an hourly list-models sync to each provider (`config.go:54-64`) | Yes: the URLs accept `file://` (`datasheet/sync.go:149-161`), and `live_models_sync_interval: 0` stops the sync | Yes: a network sandbox that asserts no other DNS lookups |
| Bifrost's FIPS claim is in its documentation, not its Dockerfile | True: `docs/security.mdx:78`, while the image is plain `alpine:3.23.5` with no `GOFIPS140` | Our own build on Go 1.27 with `GOFIPS140` | Yes, at build time |
| Portkey's "active" `2.0.0` line has no LICENSE | The missing LICENSE is true (its `package.json` says MIT). **"Active" is false**: the last commit is 2026-03-14 and the announcement calls it a "pre-release" (github.com/Portkey-AI/gateway/discussions/1576). `main` was last released as v1.15.2 on 2026-01-12. Neither line has moved since Palo Alto Networks closed the acquisition | n/a | n/a |
| Portkey `2.0.0` fetches from a control plane | True, and it turns off with `PRIVATE_DEPLOYMENT=ON` (`src/services/albus/index.ts:18-20`) | Yes | Yes |
| LiteLLM ships a proprietary `enterprise/` | True, **and worse**: the `proxy` extra pins `litellm-enterprise==0.1.75` from PyPI, whose `license = "LicenseRef-Proprietary"` (`enterprise/pyproject.toml:7`) | No | n/a |
| LiteLLM image is about 2 GB unpacked and not distroless | Wolfi base with a shell and apk; v1.105.0-rc.3 is 403 MB compressed (Docker Hub API) | No | n/a |
| LiteLLM fetches its cost map from GitHub at start | True; `LITELLM_LOCAL_MODEL_COST_MAP=True` turns it off (`litellm_core_utils/get_model_cost_map.py:383`) | Yes | Yes |
| Kong's native passthrough is Enterprise | **Partly false**: OSS 3.9.3 has `route_type = "preserve"`, "pass through without transformation" (raw.githubusercontent.com/Kong/kong/3.9.3/kong/llm/schemas/init.lua:251-253). Only `llm_format: anthropic` (3.10 and later) is Enterprise. The OSS line has been frozen since 2025-10-21 | n/a | n/a |
| Envoy's Agent Router brings Kubernetes | **Partly false**: `aigw run` runs standalone, though marked "experimental" (`site/docs/cli/index.md:12`). It downloads Envoy at run time through func-e (`cmd/aigw/download_envoy.go:20-30`), which is an egress of its own. The image is distroless (`gcr.io/distroless/static-debian12:nonroot`) | The download can be avoided by pre-installing Envoy | Yes |

**What the ADR omits about LiteLLM.** PyPI versions 1.82.7 and 1.82.8 were compromised in March 2026 and stole credentials (github.com/BerriAI/litellm/issues/24518). The repository's 2026 security advisories include four critical ones: SQL injection in key verification, an OIDC authentication bypass, a Host-header authentication bypass, and privilege escalation to admin (api.github.com/repos/BerriAI/litellm/security-advisories). Its proxy also accepts every caller when no `master_key` is set (`litellm/proxy/auth/user_api_key_auth.py:1951`). This is the strongest evidence against LiteLLM, and the ADR does not cite it.

### A candidate the ADR missed: agentgateway

agentgateway (github.com/agentgateway/agentgateway, Linux Foundation, Rust, Apache-2.0) released v1.6.0 on 2026-10-02.

- **Image.** Its base is `cgr.dev/chainguard/glibc-dynamic`, which is distroless, and the image is 42 MB on GHCR.
- **FIPS.** A real FIPS build: the cargo feature `fips` uses AWS-LC-FIPS (`crates/agentgateway/Cargo.toml:16-25`), and the Makefile has a `build-fips` target. No FIPS image is published.
- **What it offers.** A model allow-list (`llm.models[]`); per-provider key injection with `vertexRegion` and `awsRegion`; `apiKey`, `jwtAuth` and CEL authorization policies; a `timeout`; and passthrough route types (`src/llm/mod.rs:372,1301`).
- **Content logging.** Opt-in only: content is written in `DatabaseLlmMode::Full` or when CEL log fields ask for it, and there is no database by default (`src/telemetry/log.rs:151-206,1266`).
- **Vendor fetch.** The model catalog is fetched only when someone asks for a refresh in the UI (`llm/catalog/refresh.rs:8`).
- **Jev.** It ships an example for Jev (`examples/llm-callout-jev`).
- **Defaults to set.** Inference is unauthenticated until a policy is set, which one line of configuration does.
- **Not verified.** A per-request deadline taken from a header, and a CEL check on `inference_geo` in the body.

The other candidates do not change the picture:

- TensorZero is archived (last commit 2026-06-04).
- APISIX ai-proxy converts between protocols rather than passing bodies through, and its timeout is per socket operation.
- kgateway is a Kubernetes control plane over agentgateway.
- Plano (formerly archgw) carries Envoy's weight.
- Traefik's AI gateway is in its commercial Hub.
- NGINX's open-source project has no AI gateway.

### Building against buying, quantified

| | Our `apps/gateway` | agentgateway, defaults off |
|---|---|---|
| Source | About 250-350 lines: routes 60, key check 15, allow-list with route, model and region parsing 80, deadline 25, metering 60, entry point 40. For scale, `packages/adapters/endpoint/src/index.ts` is 158 lines | 40-80 lines of YAML |
| Tests | 400-600 lines | A 150-250 line CI test against the pinned image. It sends a canary and asserts: no canary anywhere on disk or in the logs; 401 without a key; refusal of an unlisted model; an abort at 2 s; no DNS lookup but the mock's |
| Supply chain | None new | A second one: Rust crates, pinned image, SBOM and CVE scan |
| FIPS | Node needs an OpenSSL 3 FIPS provider configured. **OfRecord has no Dockerfile at all** (`find` over the repo finds only `research/spicedb/Dockerfile*`), and deployment-profiles.md:34 makes the image base "Phase 4 packaging". "Shares the API's FIPS posture" is a promise, not an asset | Must be built ourselves with `build-fips` |

### Verdict

The build lean holds, but on fewer and different reasons than the ADR gives. Four of its reasons against buying are wrong or out of date: Bifrost's authentication, Portkey being "active", Kong's passthrough, and Envoy needing Kubernetes. The FIPS reason holds every candidate to a standard OfRecord itself has not met (no Dockerfile). What survives is that a supply chain of about 300 lines is cheaper than adding Rust or Go plus a CI proof. That is a cost argument, not a doctrine verdict. The ADR's "what would make buying right later" should name agentgateway and the CI test above.

## 2. The layering

| Organisation | In the gateway | Source |
|---|---|---|
| Uber | Routing, auth, **PII redaction with entities restored in responses**, audit logs "for … security audit purposes, quality evaluation" | https://www.uber.com/us/en/blog/genai-gateway/ |
| Salesforce Einstein Trust Layer | Masking, toxicity scoring, zero retention at the vendor, **an audit trail holding "the initial prompt" and "the original unfiltered response"** | https://trailhead.salesforce.com/content/learn/modules/the-einstein-trust-layer/follow-the-response-journey |
| Microsoft (APIM AI gateway) | Auth, token limits, routing, content safety, semantic cache, "Log prompts and completions … for billing and auditing". The gateway is optional: "Don't implement a gateway if it jeopardizes … SLOs" | https://learn.microsoft.com/en-us/azure/api-management/genai-gateway-capabilities ; https://learn.microsoft.com/en-us/azure/architecture/ai-ml/guide/azure-openai-gateway-guide |
| Databricks Mosaic AI Gateway [secondary] | PII guardrails, and inference tables that log every payload | https://community.databricks.com/t5/technical-blog/how-to-use-ai-guardrails-using-mosaic-ai-gateway/ba-p/122655 |
| LinkedIn [secondary] | Responsible-AI checks and quotas in the proxy; prompts in a separate "Prompt Source of Truth" | https://blog.bytebytego.com/p/the-evolution-of-linkedins-generative |
| Stripe [secondary] | A proxy over Bedrock: authorization, routing "by sensitivity", fallback | https://www.zenml.io/llmops-database/ai-powered-compliance-investigation-agents-for-enhanced-due-diligence |
| Chip Huyen's GenAI platform | Access control, limits, fallback, logging. Prompts, structured outputs and evaluation are separate components | https://huyenchip.com/2024/07/25/genai-platform.html |

**Task-blind, yes.** No leader found puts prompt templates, structured-output schemas or calibration in the gateway. Keeping prediction in the port and judging in the adapter matches practice.

**Content-blind, no.** Every leader's gateway reads content: it redacts, masks, scores or blocks it, and Uber, Salesforce, Microsoft and Databricks keep it for audit. "No content logged" is the outlier. It is defensible only because the run record stores what a Check read.

What the purity costs:
- **(a) An agency's own gateway logs content by default.** That is APIM, Databricks or LiteLLM. So "nothing of content logged" cannot be promised in the "agency's own gateway" shape the ADR offers.
- **(b) There is no redaction point.** The ADR forbids task knowledge in the gateway, so any masking must sit in an adapter.
- **(c) There is no record at the egress of what left.** The ADR's "checkable at one place" (Consequences) then rests on the run store, not on the gateway.

**Verdict:** holds with a change. Restate the rule as "no task logic" rather than "nothing about content", and say so for the agency-gateway shape.

## 3. The port as a typed predict contract

The overall shape matches the decision APIs:

| API | Shape | Source |
|---|---|---|
| Jev `/v1/systemone` | state plus typed questions, answers with probabilities, a `model` echo | https://docs.typesafe.ai/api.md |
| Vercel `/v1/evaluate` and OpenAI Decisions | `predicate`, `choice`, `score` | https://vercel.com/docs/ai-gateway/sdks-and-apis/openai-decisions |
| Vertex classification | `displayNames` and `confidences` | https://docs.cloud.google.com/dotnet/docs/reference/Google.Cloud.AIPlatform.V1/latest/Google.Cloud.AIPlatform.V1.Schema.Predict.Prediction.ClassificationPredictionResult |
| Comprehend | `Classes[{Name, Score}]` | https://docs.aws.amazon.com/comprehend/latest/APIReference/API_ClassifyDocument.html |
| KServe V2 | `model_name`, `model_version` | https://kserve.github.io/website/docs/concepts/architecture/data-plane/v2-protocol |

The port's `model`, `usage` and `latencyMs` belong to the same family.

**Non-standard in ways that will hurt:**

- **`confidence` on `yes_no` duplicates `yes`.** No peer returns a confidence for a boolean. OpenAI Decisions returns only the probability of yes. Vercel says "Do not use `confidenceBelow` with a Boolean" (https://vercel.com/docs/ai-gateway/models-and-providers/decision-fallbacks). Jev's noul returns none (https://docs.typesafe.ai/confidence.md). Under the ADR, `confidence` is `max(yes, 1-yes)`, a pure function of `yes`. Either drop it for `yes_no` or have the contract suite enforce the equality.
- **`confidence` on choice and score means something else in the industry.** OpenAI, Jev and Vercel use it for the concentration of the distribution, for example Jev's `(p_max-1/n)/(1-1/n)`. The ADR defines it as the top probability. An `endpoint` service written to the industry meaning passes the contract silently. Rename the field or define it in the contract.
- **A refusal is mapped to a retryable `provider_error`.** OpenAI Decisions answers a declined question in place with `{type:"refusal"}`. Anthropic says a refusal is a 200 response, is billed, and "may not match your schema" (https://platform.claude.com/docs/en/build-with-claude/structured-outputs). It also says "Re-sending a refused request to the same model usually earns another refusal", and that Haiku 5.5 "has no server-side fallback" (https://platform.claude.com/docs/en/build-with-claude/refusals-and-fallback.md). The ADR's "any `stop_reason` but `end_turn` is `provider_error`" sends it to the job queue's three retries, and a requester can plant text that triggers the refusal. Refusal, and probably `max_tokens`, should be terminal: `unsupported`, or a new reason.
- **The steering probe shares the poisoned context.** Practice runs a separate injection classifier on third-party data, for example Meta's Prompt Guard (https://huggingface.co/meta-llama/Prompt-Guard-86M), because planted text steers whatever reads it in the same context (https://arxiv.org/abs/2302.12173). The probe is asked in the same call, so text aimed at the probe itself must be among the steering fixtures.
- **`cut` and `value` are ours.** `cut` is harmless. No decision API has an extraction type, and TypeSafe advises a choice over candidates parsed beforehand (https://docs.typesafe.ai/model-jaggedness/jev-1.13.md).

**How judge frameworks represent a verdict.** All of them use a score or label plus a rationale. None asks a model to state a probability:

| Framework | Verdict shape | Source |
|---|---|---|
| DeepEval G-Eval | `score` and `reason`; probability weighting only from token logprobs | https://deepeval.com/docs/metrics-llm-evals |
| Promptfoo | `pass`, `score`, `reason` | https://www.promptfoo.dev/docs/configuration/expected-outputs/model-graded/llm-rubric/ |
| Braintrust | `Score` with the rationale in metadata, and `choice_scores` | https://github.com/braintrustdata/autoevals |
| OpenAI Evals | `choice_scores`, and recommends `cot_classify` | https://github.com/openai/evals/blob/main/docs/eval-templates.md |
| Phoenix | label, score, explanation | https://arize.com/docs/phoenix/evaluation/llm-evals |
| Ragas AspectCritic | a verdict plus reasoning, with repeat voting | https://docs.ragas.io/en/stable/concepts/metrics/available_metrics/aspect_critic/ |

Vercel refuses to invent the number: "A language-model fallback doesn't produce `confidence`" (decision-fallbacks). The `claude` adapter's stated 0 to 100 has no precedent among judges.

### `rationale`

Withholding a rationale from the affected person is consistent with practice:
- OpenAI moderation returns `category_scores` and no text (https://developers.openai.com/api/docs/guides/moderation).
- Stripe Radar shows risk insights to the merchant, not to the cardholder (https://docs.stripe.com/radar/reviews/risk-insights).
- The duty to explain falls on the deployer, for adverse decisions: Reg B §1002.9 (https://www.consumerfinance.gov/rules-policy/regulations/1002/9/), EU AI Act Art. 86 (https://artificialintelligenceact.eu/article/86/), GDPR Art. 22 (https://gdpr-info.eu/art-22-gdpr/).
- `decide` only satisfies a Requirement and never rejects, so no adverse-action notice is triggered.

But the ADR's rationale breaks OfRecord's own doctrine:

- **The Audit package is read by people.** The ADR says the rule "that no model-written text is shown to a person holds" while the Audit package "prints it as stored". The package's File "is visible to the requester and to every Member who reads the Case" (`docs/audit-package.md:14`). Section 11 today prints "a value as parsed and never as the model wrote it" (`docs/audit-package.md:51`). DECISIONS.md then said "no model-written text reaches a person" (a rule ADR 0017 has since amended). `docs/assisted-submission.md:552` puts "free text written by a model and shown to a person" out of scope.
- **Run records would hold submitted text.** `docs/assisted-submission.md:425` says "Run records hold hashes, answers, and figures, not submitted text". A rationale will routinely quote the state, including a requester's planted instructions, so the record keeps submitted text, and the Audit PDF then relays injected text to an auditor.
- **The output order is not fixed.** Placed before the answer, the rationale is chain of thought and changes the answer, which is what `cot_classify` relies on. Placed after, it is a post-hoc story that "can systematically misrepresent the true reason" (https://arxiv.org/abs/2305.04388).
- **It costs output tokens inside 2 seconds.** Up to 1,000 characters per answer, for up to 16 questions.

**Verdict:** the port holds with changes. Drop or fix `confidence` on `yes_no`, define it for choice, make refusal terminal, and remove `rationale` or keep it out of the Audit package and the run record.

## 4. Confidence and calibration

| ADR claim | Verdict | Evidence |
|---|---|---|
| A stated 0 to 100 is usable as a probability once calibrated | Partly. It is coarse and ranks poorly | Stated values "primarily range between 80% and 100%, often in multiples of 5"; black-box failure prediction reaches an AUROC of about 0.52 (Xiong et al., https://arxiv.org/abs/2306.13063). With about 5 distinct values, a monotone map only relabels those levels. Kadavath's good calibration came from token probabilities, not stated numbers (https://arxiv.org/abs/2207.05221) |
| A map pooled per adapter, model version and answer type | Inadequate for a gate applied per Check | Calibration varies by task (Xiong). Post-hoc calibration "falls short" under shift (https://arxiv.org/abs/1906.02530). Calibration over a population does not give calibration on subgroups (multicalibration, https://arxiv.org/abs/1711.08513). A pooled map can be right on average and wrong per Check in opposite directions, while `decide` acts per Check |
| 60 scored submissions | Valid as the spec uses it, meaningless for ECE | Zero misses in 60 bounds the miss rate under 5% at 95% (the rule of three). ECE at small n is biased (https://arxiv.org/abs/2012.08668). Binned estimates need O(B/ε²) samples, and Platt and temperature scaling are "less calibrated than reported" (https://arxiv.org/abs/1909.10155). The ADR never states how many held-out pairs its ECE bound needs |
| Isotonic past about 1,000 pairs | Correctly sourced | scikit-learn (https://scikit-learn.org/stable/modules/calibration.html); Niculescu-Mizil and Caruana 2005. On about 5 distinct inputs isotonic reduces to binning |
| A map "composes onto the one before it" | Unsound | If the adapter applies the map before the answer is stored, the raw stated number is lost. That contradicts "stored as the model gave it" (`docs/assisted-submission.md:377`), and each refit sees only the newest version's pairs. Each map version restarts proving at 0.5 (`assisted-submission.md:306`), so frequent refits keep Checks in proving. Google's Rules of ML #29 says to log serving features and train on them (https://developers.google.com/machine-learning/guides/rules-of-ml). Store the raw value; refit one map on raw scores |
| `max(p, 1-p)` as the confidence | It is standard top-label confidence (Guo, https://arxiv.org/abs/1706.04599), but it cannot correct asymmetric error | Calibrate `yes` itself and derive the confidence from it. The ADR also leaves open whether `yes` is stored raw or mapped. The steering probe compares the raw `yes` to the threshold (`assisted-submission.md:438`) |
| Sampling rejected | The reasons are partly wrong | A fixed temperature of 1.0 is what self-consistency needs (https://arxiv.org/abs/2203.11171). It also means the single stated number is one random draw. Parallel calls cost about one call's wall-clock time plus some tail. Five 0.2 steps are no coarser than stated values in steps of 5. Xiong found consistency plus stated confidence works best. Only cost stands: about 5 times a small per-call price |

**A defect in the calibration data, not considered.** Under `advise` the reviewer sees the Check's result beside the Evidence (`assisted-submission.md:60`). The blind sample covers only `decide` Checks (`assisted-submission.md:305`), and it is blind "so the sample measures the Check and not agreement with it". So the advise-period pairs that the ADR fits Claude's map on measure agreement with an advice the reviewer saw. They are also outcome proxies censored by "returned for another reason" and "open" (`assisted-submission.md:288`).

**What practice uses instead.** Operating-point error rates on a holdout, not ECE:
- Stripe Radar uses fixed bands, and modifies the score a small holdout sees so it can measure false-positive rate and recall (https://docs.stripe.com/radar/risk-evaluation).
- Vercel sets thresholds from the probability ranges of incorrect answers (decision-fallbacks).
- Finite-sample risk control: selective classification (https://arxiv.org/abs/1705.08500), Learn Then Test (https://arxiv.org/abs/2110.01052), conformal prediction (https://arxiv.org/abs/2107.07511).
- Trust or Escalate gives LLM judges a guaranteed level of human agreement by escalating uncertain items (https://arxiv.org/abs/2407.18370).

**Verdict:** does not hold as the gate for `decide`.
- Gate each Check, at its threshold, on an upper confidence bound on the miss rate among blind-sampled clear runs. That generalises the spec's own 60-with-no-miss rule.
- Let `reportsConfidence` mean that a monotone score exists, not that it passed an ECE bound.
- Keep temperature or Platt, fitted on raw stored values, as a diagnostic.
- Change "sampling rejected" to "deferred, measured on the evaluation set".

## 5. Jev and Claude specifics

| Claim | Verdict | Correct statement and source |
|---|---|---|
| `/v1/systemone`; `jev-1.13.0` pinned; aliases move; the response echoes `model` | Holds | https://docs.typesafe.ai/api.md ; https://docs.typesafe.ai/models.md (no support period is published for a pinned version) |
| A noul has no confidence; choice and score formulas | Holds | https://docs.typesafe.ai/confidence.md |
| A `score` maps to levels | Holds with a gap | Jev's `score` is probability-weighted and may be fractional. The adapter must take the most probable level from `probabilities` (api.md), and "score levels are weak in numerical calibration" (jev-1.13.md) |
| The MCA telemetry clause, §4.1 and §4.3 | Incomplete | §4.1(c) grants, in perpetuity, use of Customer Data "(i) to derive and generate Telemetry, (ii) to monitor for fraud and abuse". The ZDR terms must override (ii) as well. §16.14 makes an Order control the MCA, so the terms belong in the Order (https://typesafe.ai/legal/mca, updated 2026-09-23) |
| Jev latency of 70 to 500 ms | Holds, but weaker than stated | The post calls these preliminary figures from "laptop-based evaluation" (https://typesafe.ai/blog/introducing-system-one-models-and-jev) |
| `claude-haiku-5-5`; thinking `disabled`; temperature fixed | Holds | `disabled` is allowed at effort `high` or below (https://platform.claude.com/docs/en/build-with-claude/thinking.md). Non-default `temperature` returns 400 |
| One fixed schema "compiles once" | Incomplete | The grammar cache lasts "24 hours from last use", and compilation adds latency on first use. The first call after 24 idle hours misses 2 s unless the schema is warmed (structured-outputs.md) |
| Any `stop_reason` but `end_turn` is `provider_error` | Unsound | See section 3. The values are `end_turn`, `max_tokens`, `stop_sequence`, `tool_use`, `pause_turn`, `refusal`, `model_context_window_exceeded` (https://platform.claude.com/docs/en/build-with-claude/handling-stop-reasons.md) |
| `inference_geo: "us"` at 1.1 times the price | Holds | The values are `global` and `us`. A workspace can be held to `us` with `allowed_inference_geos`, which is the real control. On Vertex and Bedrock the region is in the URL, so the gateway's allow-list must read the URL there (https://platform.claude.com/docs/en/manage-claude/data-residency.md) |
| Zero retention through sales; the schema is cached; flagged content kept up to 2 years | Holds | https://platform.claude.com/docs/en/manage-claude/api-and-data-retention.md |
| Vertex's `us` multi-region | Holds; "regional endpoints" is wrong for Haiku 5.5 | Regional endpoints "support Claude Sonnet 4.6 and earlier"; newer models use global or multi-region (https://platform.claude.com/docs/en/build-with-claude/claude-on-vertex-ai.md) |
| Google's zero-retention measures cover Claude | Unsupported | The data-governance page (updated 2026-10-07) does not name partner models (https://docs.cloud.google.com/vertex-ai/generative-ai/docs/data-governance) |
| Bedrock structured outputs "only on the legacy integration" | Conclusion right, wording outdated | AWS's Haiku 5.5 model card lists structured outputs as Not Supported (https://docs.aws.amazon.com/bedrock/latest/userguide/model-card-anthropic-claude-haiku-5-5.html) |
| The Claude API is not FedRAMP; Vertex and Bedrock GovCloud are High; Haiku 5.5 is not on the GovCloud list | Holds | https://claude.com/solutions/government ; https://aws.amazon.com/compliance/services-in-scope/FedRAMP/amazon-bedrock-models/ (Haiku 5.5 is deployed in GovCloud but not on the list) |

**Verdict:** holds with changes. Make refusal terminal, override MCA §4.1(c)(ii) in the Order, warm the grammar cache, map Jev scores from `probabilities`, and confirm Vertex's handling of partner models in writing.

## 6. The doctrine fit

- **The second image already exists, and the ADR misstates it.** The ADR says the gateway runs "from the API's image … as the worker has" and rejects a separate image because "ADR 0004 keeps one image". But `docs/deployment-profiles.md:34` already puts the worker on its own image ("a worker image on a slim glibc base … not distroless; the API image stays distroless"). The doctrine has already accepted a second image, so "a second image" cannot by itself reject a bought gateway.
- **A second control statement follows anyway.** One SBOM entry is avoided, but the deployment kit still gains a service with its own identity, secrets, egress and a TLS internal hop ("TLS 1.2 minimum everywhere including internal hops", `docs/security.md:65`). It needs its own SC-7 and AC-4 narrative regardless of image. ADR 0004 rejected microservices because "N services × M boundaries multiplies the authorization and operations surface". The ADR does not answer that.
- **`fetch` and reason 3.** ADR 0007, section 1, already names "cloud auth" as an example of reason 3. The metadata-server token works only on GCP. Off GCP it takes an RS256 service-account JWT exchange (https://developers.google.com/identity/protocols/oauth2/service-account), which WebCrypto can do but Google "strongly encourage[s]" libraries for. For Bedrock, bearer API keys now exist: short-term keys last up to 12 h and are minted by `@aws/bedrock-token-generator`, and long-term keys are "for exploration only" (https://docs.aws.amazon.com/bedrock/latest/userguide/api-keys.html). So production Bedrock still needs SigV4 code or an import. Every planned shape runs on Google Cloud (`deployment-profiles.md`, Allowed services), so reason 3 is not triggered today. It is triggered the day Bedrock comes, as the ADR says.
- **There are three allow-lists and no source of truth.**
  - The profile shape's allowed adapters (`deployment-profiles.md`, Checks per shape).
  - The gateway's providers, models and regions.
  - The model pinned in each adapter and returned by `describe()`.
  - A model bump touches all three, and nothing checks that they agree.
  - In the "agency's own gateway" shape, our allow-list does not run at all.
  - Fix: one list in the profile file that both processes read, with a start-up check that the adapter's model is on it.
- **"The only egress to a model provider in every shape" is false on the ADR's own terms.** The `endpoint` adapter, kept "for a boundary whose agency answers the port with its own service", POSTs from the API straight to `MODEL_DECISIONS_URL` (`packages/adapters/endpoint/src/index.ts`; `assisted-submission.md:391`). Boundary shapes allow only `endpoint` or `none` for typed decisions (`deployment-profiles.md`, Checks per shape), so in every boundary the API makes the model call and the gateway carries nothing for Checks.
- **"The API makes no egress to a provider" needs a network control to mean anything.** The API already calls WorkOS, Postmark and others, so it has general egress. Istio's documentation says a gateway "cannot securely enforce that all egress traffic actually flows through the egress gateways" (https://istio.io/latest/docs/tasks/traffic-management/egress/egress-gateway/). Without a VPC egress or NetworkPolicy rule, the claim is a code property, not a control. And once that rule exists, it alone enforces the boundary.
- **Service-to-service auth.** The API reaches the gateway with a static `model-gateway-key`. On Cloud Run the platform form is IAM-authenticated invocation with a metadata-server ID token. That needs no shared secret and is reachable with `fetch`.

**Verdict:** does not hold as written. Correct the worker-image statement and the "only egress" claim, name the network control as the actual enforcement, and pick one allow-list.

## 7. What the ADR does not consider

**The strongest unweighed alternative is no gateway service: keyless identity plus a network egress allow-list, with the adapters in process.** The ADR's stated reason for the gateway is that "the API process holds no provider key and makes no egress to a provider of its own" (ADR line 46). Both halves are now available without a gateway:

- **Anthropic workload identity federation.** "Workload Identity Federation (WIF) lets your workloads authenticate to the Claude API with short-lived OpenID Connect (OIDC) tokens … There are no static secrets to mint, store in CI, rotate, or leak." Google Cloud metadata-server identity tokens are a listed source, and lifetimes run 60 to 86,400 s (https://platform.claude.com/docs/en/manage-claude/workload-identity-federation, read 2026-10-08). The exchange is one `POST /v1/oauth/token` (RFC 7523), so `fetch` suffices with no SDK.
- **Vertex.** Vertex already takes an IAM token from the metadata server, and the ADR says so itself.
- **Jev.** Jev's static key is the only provider key left. It can sit in Secret Manager behind the KMS port, as `model-decisions-key` does today.
- **Egress.** A VPC or NetworkPolicy allow-list to `api.anthropic.com`, `aiplatform.us.rep.googleapis.com` and `api.typesafe.ai` gives the "only these providers" property at the network layer. The ADR's gateway would need the same rule anyway (section 6).
- **Who uses it.** Microsoft's guide treats a gateway as optional per workload, and says a single application can set limits "directly on the model deployment" (https://learn.microsoft.com/en-us/azure/api-management/genai-gateway-capabilities). Every leader in section 2 built its gateway for many consuming teams; Uber's served about 30. OfRecord's gateway has one caller.

**Second strongest: the hyperscaler's own authorized gateway in boundary shapes.** API Management is FedRAMP High in Azure commercial and authorized through IL6 in Azure Government (https://learn.microsoft.com/en-us/azure/azure-government/compliance/azure-services-in-fedramp-auditscope). The ADR's hosted-gateway section weighs Cloudflare, Vercel, OpenRouter and Portkey, none of them authorized, and none of the cloud gateways an agency would actually bring.

## Verdicts

| Section | Verdict | Change |
|---|---|---|
| 1. Build | Holds with a change | Correct the four wrong reasons; add LiteLLM's 2026 compromise and advisories; add agentgateway and the CI test as the trigger for buying; drop FIPS as a point against others until OfRecord has its own Dockerfile |
| 2. Layering | Holds with a change | "No task logic", not "nothing of content". State that the agency-gateway shape may log content |
| 3. Port | Holds with a change | `confidence` on `yes_no` dropped or enforced equal; the choice meaning defined; refusal terminal; `rationale` removed, or kept out of the Audit package and the run record |
| 4. Calibration | Does not hold | Gate `decide` per Check on a miss-rate bound from blind samples; store the raw value; calibration only as a diagnostic; sampling deferred, not rejected |
| 5. Providers | Holds with a change | Refusal and `max_tokens` terminal; MCA §4.1(c)(ii) overridden in the Order; grammar warmed; Jev score from `probabilities`; Vertex partner-model retention confirmed in writing |
| 6. Doctrine | Does not hold as written | Correct the worker-image and "only egress" claims; name the network control; one allow-list |
| 7. Omissions | Not considered | Weigh WIF plus egress allow-list with the adapters in process; weigh the cloud's authorized gateways |

## The three findings that most threaten the decision

1. **The gateway's reason for existing can be had without it.** Anthropic WIF (keyless), Vertex IAM (keyless), and a network egress rule the gateway itself needs remove "no provider key and no egress in the API". Only Jev's static key remains. In boundaries the API calls `endpoint` directly, so there the gateway carries no Check traffic.
2. **The judging layer gates `decide` on an unestimable ECE.** The data it would fit come from non-blind `advise` runs that the reviewer saw. The pooled map does not match the per-Check decision. Composed maps discard the raw value. The spec already holds the correct mechanism, a finite-sample miss-rate bound on blind samples.
3. **`rationale` breaks three written rules.** Those are: no model text to a person (the Audit package is visible to the requester and Members), run records hold no submitted text, and section 11's "never as the model wrote it". It also relays injected text to auditors and spends the 2 s budget.

## Claims that are wrong or unsupported

| ADR or research claim | Correct statement | Source |
|---|---|---|
| Bifrost "accepts unauthenticated calls" | Fresh installs enforce authentication on inference | `transports/bifrost-http/lib/config.go:808,1546-1553` @2fda420 |
| Portkey's "active `2.0.0` line" | A pre-release with no commit since 2026-03-14; both lines are dormant | github.com/Portkey-AI/gateway/discussions/1576; branch `2.0.0` 8febc1d |
| "Kong's native passthrough is Enterprise" | `route_type = "preserve"` is in Apache 3.9.3; only `llm_format: anthropic` is Enterprise | raw.githubusercontent.com/Kong/kong/3.9.3/kong/llm/schemas/init.lua:251-253 |
| "Envoy's Agent Router brings Kubernetes" | `aigw run` is standalone (experimental), with a distroless image, but it downloads Envoy at run time | envoyproxy/ai-gateway 35307e5 `site/docs/cli/index.md:12`, `cmd/aigw/download_envoy.go:20-30` |
| The gateway runs "from the API's image … as the worker has"; a separate image is against ADR 0004 | The worker already has its own non-distroless image | `docs/deployment-profiles.md:34` |
| The gateway "shares the API's base, FIPS posture, and SBOM" | No Dockerfile exists, and the image base is Phase 4 | repository tree at 7105ed2; `docs/deployment-profiles.md:34` |
| "Its egress is the only egress to a model provider in every shape" | The `endpoint` adapter calls the agency's model from the API in every boundary shape | `packages/adapters/endpoint/src/index.ts`; `docs/assisted-submission.md:391` |
| "The product rule that no model-written text is shown to a person holds" with `rationale` in the Audit package | The package is visible to the requester and Members; section 11 forbids model wording | `docs/audit-package.md:14,51`; DECISIONS.md:59 |
| "Any `stop_reason` but `end_turn` is `provider_error`" | A refusal is a billed 200 that repeats on retry; it should not be retried | platform.claude.com handling-stop-reasons.md, refusals-and-fallback.md |
| The MCA's telemetry right is the clause to override | §4.1(c)(ii), abuse monitoring, must be overridden too, in the Order (§16.14) | https://typesafe.ai/legal/mca |
| Vertex "regional endpoints at 10% more" for Haiku 5.5 (research) | Regional endpoints serve Sonnet 4.6 and earlier; Haiku 5.5 is global or multi-region | claude-on-vertex-ai.md |
| Sampling "does not fit 2 seconds" | Parallel samples take about one call's wall-clock time; only cost stands | https://arxiv.org/abs/2203.11171 ; messages create docs |
| A map "composes onto the one before it" | Composition on mapped outputs discards the raw value the spec says is stored as given | `docs/assisted-submission.md:377`; Rules of ML #29 |
| A fixed schema "compiles once" | It is cached 24 hours from last use; the first call after a lapse pays the compile | structured-outputs.md |
| The gateway is needed so "the API holds no provider key" | Anthropic WIF and Vertex IAM give keyless calls from the API | https://platform.claude.com/docs/en/manage-claude/workload-identity-federation |
