# ADR 0005: Agency-boundary delivery, built to FedRAMP High

## Context

FedRAMP authorizes vendor-operated cloud services holding federal data inside the vendor's boundary. Software an agency deploys inside its own boundary is reviewed under the agency's existing authorization process instead: a security impact analysis, scans, and inclusion in an existing authorization. That is weeks to months, against the one to two years and the compliance organization a vendor authorization at High requires. The target federal customers hold High-impact data, and the DoD IL5 shape needs the High baseline plus component controls regardless.

## Decision

### 1. Federal delivery is sequenced

Federal delivery is sequenced, not chosen once. First, single-tenant installs inside the customer's own cloud boundary (section 2). Later, a vendor-hosted government shape at FedRAMP High on Assured Workloads, pursued when a sponsoring agency exists, and through an already-authorized hosting platform where that shortens the path. Building to the High baseline from the start (section 3) keeps that path open. The shapes for other customers are in the [README](../../README.md), Deployment shapes, and [deployment profiles](../deployment-profiles.md), Shapes.

### 2. First: single-tenant installs inside the customer's boundary

The first federal shape is a single-tenant install inside the customer's own cloud boundary, under the customer's authorization. The agency's cloud team applies the containers and IaC from the deployment kit ([deployment profiles](../deployment-profiles.md), Deployment kit (boundary shapes)). There is no shared control plane and no component in the vendor's cloud.

### 3. Built to the FedRAMP High baseline from the start

The product is built to the FedRAMP High baseline from the start: FIPS-validated crypto, the application-layer control statements written against NIST 800-53 High, audit logging, vulnerability management, and no vendor-controlled endpoints (section 5). The same statements serve an agency authorization today and a vendor package later. The FIPS-capable API image is [ADR 0004](0004-modular-monolith-on-postgres.md)'s.

### 4. Nothing crosses the boundary that the profile or the agency has not allowed

A boundary install makes no outbound call its profile does not list, and accepts no inbound path the agency has not authorized. Every feature must pass that no-outbound assumption, and a feature that cannot is SaaS-only by profile. The profile's allowed-service list, the loader's refusal, and the network's egress rule enforce the outbound half ([ADR 0006](0006-ports-and-adapters-deployment-profiles.md), sections 5 and 6).

### 5. No vendor-controlled endpoint

A boundary shape has no vendor-controlled endpoint: no telemetry, no auto-update, no license server. Releases are signed artifacts the customer pulls on its own schedule, and entitlements are offline files.

### 6. The customer's own identity, keys, logs, and model

A boundary install uses the customer's own identity, keys, and logs: OIDC to the customer's identity provider, its KMS, and forwarding to its SIEM. Which provider stands behind OIDC in each shape is in [deployment profiles](../deployment-profiles.md), Ports and adapters, and where SAML terminates is [ADR 0006](0006-ports-and-adapters-deployment-profiles.md)'s (section 4). A boundary's model is the customer's own authorized endpoint, called from the API, or none ([ADR 0009](0009-model-gateway.md)).

### 7. The product works without a model

AI feature quality varies with whatever models each agency has authorized, and features degrade with the model the deployment selects. The product works without a model. Each AI feature, the assistant included, says it is unavailable in this deployment when the profile selects no model adapter for it, so a profile with no text adapter has no assistant. The sentence is [DECISIONS.md](../../DECISIONS.md)'s, and what each port's absence turns off is in [deployment profiles](../deployment-profiles.md), Ports and adapters.

A boundary install may have no model. It keeps everything that needs none: the record; permission rules, Drafts, and the floor ([ADR 0013](0013-assistant-and-outside-clients-draft-what-is-sensitive.md), sections 4 and 9; [ADR 0017](0017-agents-decide-under-two-keys-and-a-judge.md), section 5); typed references, filters, and working text ([ADR 0016](0016-the-workspace.md)); Meetings, Your notes, and transcripts transcribed on the device or fetched from Teams ([ADR 0018](0018-meetings.md)); and the fixed rule ([ADR 0002](0002-pure-engine-verification-on-save.md), section 7). Of the [README](../../README.md)'s test, "faster" is weaker there; "provable" is whole.

A boundary customer's own agent may connect inward, on a path the agency has authorized (section 4), as an outside client once the Organization allows it. It drafts, as every outside client does, and never decides a judgement ([ADR 0013](0013-assistant-and-outside-clients-draft-what-is-sensitive.md), section 2). That a hosted Agent needs a text endpoint the profile authorizes is [ADR 0009](0009-model-gateway.md)'s rule (section 2).

## Alternatives considered

- **FedRAMP High authorization before the first federal customer**, rejected: cost and calendar precede revenue, and the sponsor it requires is the customer the boundary shape wins first.
- **Boundary installs only, never a hosted government shape**, rejected: it closes a path some agencies will insist on, for no saving beyond a sentence.
- **Vendor-hosted government-region SaaS without authorization**, rejected: the region does not change whose boundary holds the data.

## Consequences

- N installations upgrade on customer schedules. Version skew is permanent, so migrations must be forward-compatible across skipped versions and tested that way.
- No telemetry means no fleet observability. Diagnosis works through customer-exported logs, so those exports must be good.
- The deployment kit and the High-baseline control statements are a recurring release-engineering cost, paid once for both paths ([deployment profiles](../deployment-profiles.md), Deployment kit (boundary shapes)).
- Section 4 decides each boundary variant [ADR 0014](0014-integrations-and-the-extension-platform.md) names: a Teams app with no bot, bundles imported as files, and no Zapier or Make.
