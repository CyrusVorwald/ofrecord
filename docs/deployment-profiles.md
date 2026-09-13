# Deployment profiles

**Purpose.** One codebase, several installations that differ only in configuration. A profile selects an adapter for every port (ADR 0006) and fixes the allowed-service list for the boundary (ADR 0004, ADR 0005). This is a skeleton for Phase 1 and is completed in Phase 4. Named providers are current selections, not commitments.

## Shapes

| Shape | Who | Tenancy | Operated by | Authorization path |
|---|---|---|---|---|
| SaaS | Commercial, tribal, small and local government | Many Organization trees per deployment | Us, on Google Cloud | Our security program; SOC 2 later |
| State and local single-tenant | States and counties that require it | One Organization tree | Us or the customer | Customer's review |
| Federal civilian boundary | Agency offices | One Organization tree | Agency cloud team, from our kit | Agency ATO change process; no FedRAMP (ADR 0005) |
| DoD IL5 boundary | Defense components | One Organization tree | Component, from our kit | Component ATO; IL5 allowed-service list |

## Ports and adapters per profile

| Port | Dev | SaaS | State and local | Federal civilian | IL5 |
|---|---|---|---|---|---|
| Identity (Members) | Keycloak OIDC | WorkOS (SAML termination, SCIM, self-serve IdP) | Entra ID or Okta via OIDC/SAML broker | Agency IdP federation via OIDC (PIV/CAC behind it) | Component IdP (CAC) |
| Identity (External Participants) | Magic links | Magic links | Magic links; Login.gov optional | Agency-approved magic links or agency IdP | Rarely enabled |
| Email out | Mailpit | Postmark or SES on our domain | Customer M365 via Graph `Mail.Send`, or system domain | Agency M365 via Graph | Agency mail relay |
| Email in (Case mailboxes) | Mailpit | System mailboxes on our domain | Graph-subscribed mailboxes in customer tenant | Agency-owned mailboxes | Agency mail |
| Object storage | Local filesystem or MinIO | GCS | GCS with CMEK | In-boundary GCS with CMEK | IL5 storage |
| KMS | Local key file | Cloud KMS | Cloud KMS, customer-managed | Agency KMS | Component KMS |
| Model gateway | Stub or Vertex dev project | Vertex, US multi-region, zero retention | Vertex or none | Agency-authorized endpoint in boundary, or none | Component-authorized endpoint, or none |
| Job queue | Postgres | Postgres | Postgres | Postgres | Postgres |
| Logs and metrics | stdout | Cloud Logging, OpenTelemetry | Customer sink | Agency SIEM via OTel | Component SIEM |
| Rate limiting | Off | On, per tier | Configurable | Off by default | Off |

Every AI feature degrades to "unavailable in this deployment" when the model gateway is absent (ADR 0005). Nothing else depends on it.

## Allowed-service lists

Each boundary image and its IaC reference only the services in its column. CI asserts this by scanning the built image and the IaC plan for provider SDK imports and resource types.

| Service class | SaaS | Federal civilian | IL5 |
|---|---|---|---|
| Compute | Cloud Run or GKE | GKE or Cloud Run inside Assured Workloads | GKE inside IL5 boundary |
| Database | Cloud SQL for Postgres, optional read replica | Cloud SQL for Postgres | Cloud SQL for Postgres, IL5 region |
| Object storage | GCS | GCS | GCS |
| Keys | Cloud KMS | Cloud KMS, CMEK | Cloud KMS, CMEK |
| Model | Vertex (US multi-region) | Vertex in boundary, if authorized | Vertex in boundary, if authorized |
| Identity | WorkOS (external SaaS) | None external | None external |
| Email | Postmark or SES (external) | Agency M365 | Agency mail |
| Observability | Cloud Logging, Cloud Trace | OTel to agency sink | OTel to component sink |
| Secrets | Secret Manager | Secret Manager | Secret Manager |

Nothing else. Adding a service to any column is a DECISIONS.md entry.

## Profile file

A profile is one YAML file loaded at startup and validated with zod:

```yaml
profile: federal-civilian
organization_mode: single-tree
adapters:
  identity: oidc
  identity_external: magic-link
  email_out: graph
  email_in: graph
  storage: gcs
  kms: cloud-kms
  model_gateway: none
  logs: otel
features:
  ai: false
  mcp_tier4_default: true
  rate_limits: false
  call_home: false        # must be false outside SaaS; CI asserts
```

Unselected adapters are excluded from the image at build time, not merely unused at runtime.

## Deployment kit (boundary shapes)

Every release to a boundary customer ships: signed container image, SBOM, container scan report, IaC module for the shape, install and upgrade runbook, database migration notes with skipped-version testing evidence, NIST 800-53 moderate application-layer control statements, VPAT, and an offline entitlement file. Detailed in Phase 4.

## Related

- [Security](security.md), [API surface](api-surface.md) (rate limits, MCP OAuth)
- ADR 0004, ADR 0005, ADR 0006, ADR 0007
