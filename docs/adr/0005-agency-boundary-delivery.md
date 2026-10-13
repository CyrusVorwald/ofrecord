# ADR 0005: Agency-boundary delivery first, built to the FedRAMP High baseline

**Status:** Accepted. Consolidates ADR 0005 on 2026-10-13; each part keeps the date it was first accepted, given in its section; the records it replaces are in the repository's history. [ADR 0002](0002-architecture.md) builds the image and profiles it ships, and [ADR 0009](0009-models-and-checks.md) decides how a boundary reaches its models. [ADR 0011](0011-integrations-and-the-api.md) and [ADR 0017](0017-people-and-agents-decide.md) apply its no-outbound rule, and ADR 0011's API versioning answers its version skew.

## Context

FedRAMP authorizes vendor-operated cloud services that hold federal data inside the vendor's boundary. Software an agency deploys inside its own boundary is reviewed under the agency's existing authorization instead: a security impact analysis, scans, and inclusion in it. That takes weeks to months, against the one to two years and the compliance organization a vendor authorization at High requires. The target federal customers hold High-impact data, and the DoD IL5 shape needs the High baseline plus component controls regardless.

## Decision

### 1. Federal delivery is sequenced, not chosen once (2026-09-12)

- **First, single-tenant installs inside the customer's own cloud boundary,** under the customer's authorization. The agency's cloud team applies containers and IaC from the deployment kit. No control plane is shared, and no component runs in the vendor's cloud.
- **Later, a vendor-hosted government shape at FedRAMP High** on Assured Workloads, pursued once a sponsoring agency exists, and through an already-authorized hosting platform where that shortens the path.
- The multi-tenant SaaS shape stays for commercial, tribal, and state and local customers.

### 2. Built to the FedRAMP High baseline from the start, with no vendor-controlled endpoint in a boundary (2026-09-12)

Every release has FIPS-validated cryptography, application-layer control statements written against NIST 800-53 High, audit logging, and vulnerability management. The same statements serve an agency authorization today and a vendor package later. A boundary shape calls no vendor-controlled endpoint: no telemetry, no auto-update, and no license server. The customer pulls signed artifacts on its own schedule, and entitlements are offline files.

### 3. The customer's models, identity, keys, and logs (2026-09-12; the model route since 2026-10-09)

Inference goes through the model port to the endpoints the customer authorized. [ADR 0009](0009-models-and-checks.md), sections 1, 2, and 9, decides how calls leave the process and whether a gateway serves the port. Sign-in is OIDC to the agency's identity provider, keys are in the agency's KMS, and logs go to its SIEM.

### 4. A deployment kit with every release (2026-09-12)

Each release ships hardened images, an SBOM, scan reports, control statements, a VPAT, and a runbook. [Deployment profiles](../deployment-profiles.md), Deployment kit, lists its full contents.

## Alternatives considered

- **FedRAMP High authorization before the first federal customer,** rejected: cost and calendar come before revenue, and the sponsor it requires is the customer the boundary shape wins first.
- **Boundary installs only, never a hosted government shape,** rejected: it closes a path some agencies will insist on, and saves nothing beyond a sentence.
- **Vendor-hosted SaaS in a government region without authorization,** rejected: the region does not change whose boundary holds the data.

## Consequences

- Each install upgrades on its customer's schedule, so version skew is permanent. Migrations must be forward-compatible across skipped versions and tested that way.
- No telemetry means no fleet observability. Diagnosis works through logs the customer exports, so those exports must be good.
- The deployment kit and the control statements are a recurring release-engineering cost, paid once for both paths.
- AI feature quality varies with the models each agency has authorized, and features degrade with what those endpoints offer.
- Every feature is checked against a no-outbound-network assumption. One that cannot meet it is SaaS-only, by profile.
