# ADR 0005: Agency-boundary delivery first, built to the FedRAMP High baseline

**Status:** Accepted. Its "model gateway" is read through [ADR 0009](0009-model-gateway.md): model calls go through provider adapters in process, egress set by the profile, with no gateway service.

## Context

FedRAMP authorizes vendor-operated cloud services holding federal data inside the vendor's boundary. Software an agency deploys inside its own boundary is reviewed under the agency's existing authorization process instead: a security impact analysis, scans, and inclusion in an existing authorization. That is weeks to months against the one to two years and the compliance organization a vendor authorization at High requires. The target federal customers hold High-impact data, and the DoD IL5 shape needs the High baseline plus component controls regardless.

## Decision

Federal delivery is sequenced, not chosen once.

- **First: single-tenant installs inside the customer's own cloud boundary,** under the customer's authorization. Containers and IaC applied by the agency's cloud team from the deployment kit. No shared control plane; no component in the vendor's cloud.
- **Built to the FedRAMP High baseline from the start:** FIPS-validated crypto, the application-layer control statements written against NIST 800-53 High, audit logging, vulnerability management, no vendor-controlled endpoints. The same statements serve an agency authorization today and a vendor package later.
- **No vendor-controlled endpoints in boundary shapes:** no telemetry, no auto-update, no license server. Signed artifacts pulled on the customer's schedule; entitlements are offline files.
- **Customer models, identity, keys, logs:** inference through the model gateway to the customer's authorized endpoints; OIDC to the agency IdP; their KMS; forwarding to their SIEM.
- **Deployment kit per release:** SBOM, scan reports, hardened images, control statements, VPAT, runbook.
- **Later: a vendor-hosted government shape at FedRAMP High** on Assured Workloads, pursued when a sponsoring agency exists, and through an already-authorized hosting platform where that shortens the path.
- The multi-tenant SaaS shape remains for commercial, tribal, and state and local customers.

## Alternatives considered

- **FedRAMP High authorization before the first federal customer**, rejected: cost and calendar precede revenue, and the sponsor it requires is the customer the boundary shape wins first.
- **Boundary installs only, never a hosted government shape**, rejected: it closes a path some agencies will insist on, for no saving beyond a sentence.
- **Vendor-hosted government-region SaaS without authorization**, rejected: the region does not change whose boundary holds the data.

## Consequences

- N installations to upgrade on customer schedules; version skew is permanent, so migrations must be forward-compatible across skipped versions and tested that way.
- No telemetry means no fleet observability; diagnosis works through customer-exported logs, so those exports must be good.
- The deployment kit and High-baseline control statements are a recurring release-engineering cost, paid once for both paths.
- AI feature quality varies with whatever models each agency has authorized; features degrade per gateway capability.
- Every feature passes a no-outbound-network assumption; anything that cannot is SaaS-only by profile.
