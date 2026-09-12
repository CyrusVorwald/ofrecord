# ADR 0005 — Agency-boundary delivery: single-tenant installs in the customer's cloud, no FedRAMP

**Status:** Accepted, 2026-08-30 (governs the build from first commit)

## Context

FedRAMP authorizes vendor-operated cloud services that hold federal data inside the vendor's boundary. Software the agency deploys and operates inside its own boundary is instead reviewed under the agency's existing FISMA/ATO change process — a security impact analysis, scans, and inclusion in an existing authorization: weeks to months, against the far longer and costlier path of a vendor FedRAMP authorization. One codebase ships in three deployment shapes: multi-tenant SaaS, single-tenant federal civilian (Assured Workloads FedRAMP High), and single-tenant DoD IL5.

## Decision

For federal customers, the product ships as a **single-tenant installation inside the customer's own cloud boundary**, under the customer's ATO. The vendor never operates a system holding their data, and therefore never needs FedRAMP.

- **Self-contained:** containers + IaC applied by the agency's cloud team with our runbook. No shared control plane; no component in the vendor's cloud, ever.
- **Zero call-home:** no telemetry, no auto-update, no license server. Signed release artifacts pulled on the customer's schedule; entitlements are offline files. Air-gap is a design assumption.
- **Their models:** inference goes through one internal model gateway to the customer's own authorized endpoints (e.g. Vertex in their Assured Workloads boundary, Bedrock in their GovCloud, self-hosted open-weights). The vendor's API keys never appear in their enclave.
- **Their identity, keys, logs:** OIDC federation to the agency IdP (PIV/CAC behind it), their KMS, FIPS-validated crypto, log forwarding to their SIEM.
- **Every release ships a deployment kit:** SBOM, clean container-scan reports, hardened base images, NIST 800-53 (moderate) application-layer control statements for the ISSO's SSP, VPAT, install runbook.
- The **multi-tenant SaaS shape remains** for commercial, tribal, and state/local customers; monitoring edges may cross from SaaS into a boundary only via Submissions.

## Alternatives considered

- **FedRAMP-authorized SaaS** — rejected: authorization cost and calendar precede the first federal dollar, and the product must exist in boundary shape anyway for IL5.
- **Vendor-hosted "GovCloud SaaS"** — rejected: gov-region hosting does not change whose boundary holds the data; it is still FedRAMP.
- **Piggybacking on a FedRAMP'd reseller/platform partner** — rejected: margin, dependency, and a weaker security story than "phones nobody".

## Consequences

- The capture-winning sentence is structurally true: deploys in your boundary, uses your models, phones nobody.
- Negative: N installations to upgrade, each on the customer's schedule; version skew across the fleet is permanent reality, so migrations must be strictly forward-compatible and well-tested across skipped versions.
- Negative: no telemetry means no fleet observability; diagnosis works through customer-exported logs and reproduction, and the product must make those exports good.
- Negative: the deployment kit is a real, recurring release-engineering cost.
- Negative: AI feature quality varies with whatever models each agency has authorized; features must degrade gracefully per gateway capability.
- Every feature must pass the no-outbound-network assumption; anything that cannot is SaaS-profile-only by explicit configuration (ADR 0006).
