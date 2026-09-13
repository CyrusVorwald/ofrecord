# ADR 0005 — Agency-boundary delivery: single-tenant installs in the customer's cloud

**Status:** Accepted

## Context

FedRAMP authorizes vendor-operated cloud services holding federal data inside the vendor's boundary. Software an agency deploys inside its own boundary is reviewed under the agency's existing ATO change process instead: a security impact analysis, scans, and inclusion in an existing authorization. That is weeks to months against the far longer and costlier path of a vendor authorization.

## Decision

For federal customers, the product ships as a single-tenant installation inside the customer's own cloud boundary, under the customer's ATO. The product itself is never FedRAMP-authorized; the cloud services it runs on must be.

- **Self-contained:** containers and IaC applied by the agency's cloud team from the deployment kit. No shared control plane; no component in the vendor's cloud.
- **No vendor-controlled endpoints:** no telemetry, no auto-update, no license server. Signed artifacts pulled on the customer's schedule; entitlements are offline files.
- **Their models:** inference goes through the model gateway to the customer's own authorized endpoints. Vendor API keys never appear in the enclave.
- **Their identity, keys, logs:** OIDC to the agency IdP, their KMS, FIPS-validated crypto, forwarding to their SIEM.
- **Deployment kit per release:** SBOM, scan reports, hardened images, NIST 800-53 moderate application-layer control statements, VPAT, runbook.
- The multi-tenant SaaS shape remains for commercial, tribal, and state and local customers. Monitoring edges cross from SaaS into a boundary only via Submissions.

## Alternatives considered

- **FedRAMP-authorized SaaS** — rejected: authorization cost and calendar precede the first federal dollar, and the boundary shape is needed for IL5 regardless.
- **Vendor-hosted government-region SaaS** — rejected: the region does not change whose boundary holds the data.
- **A FedRAMP-authorized reseller or platform partner** — rejected: margin, dependency, and a weaker story than a system that phones nobody.

## Consequences

- N installations to upgrade on customer schedules; version skew is permanent, so migrations must be forward-compatible across skipped versions and tested that way.
- No telemetry means no fleet observability; diagnosis works through customer-exported logs, so those exports must be good.
- The deployment kit is a recurring release-engineering cost.
- AI feature quality varies with whatever models each agency has authorized; features degrade per gateway capability.
- Every feature passes a no-outbound-network assumption; anything that cannot is SaaS-only by profile.
