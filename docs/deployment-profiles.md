# Deployment profiles

One codebase; installations differ only by configuration. A profile selects an adapter for every port and fixes the allowed-service list for the boundary. Named providers are current selections.

## Shapes

| Shape | Tenancy | Operated by | Authorization |
|---|---|---|---|
| SaaS | many Organization trees | vendor, on Google Cloud | vendor security program |
| State and local single-tenant | one tree | vendor or customer | customer review |
| Federal civilian boundary | one tree | agency cloud team, from the deployment kit | agency ATO change process |
| DoD IL5 boundary | one tree | component, from the deployment kit | component ATO; IL5 service list |
| Government SaaS (later) | many trees | vendor, or an authorized hosting platform, on Assured Workloads | FedRAMP High through a sponsoring agency |

## Ports and adapters

| Port | Dev | SaaS | State and local | Federal civilian | IL5 |
|---|---|---|---|---|---|
| Identity (Members) | Keycloak OIDC | WorkOS (SAML termination, SCIM) | Entra ID or Okta via OIDC broker | agency IdP via OIDC (PIV/CAC behind it) | component IdP (CAC) |
| Identity (External Participants) | magic links | magic links | magic links | agency-approved magic links or agency IdP | rarely enabled |
| Email out | Mailpit | Postmark or SES | customer M365 via Graph, or system domain | agency M365 via Graph | agency relay |
| Email in | Mailpit | system mailboxes | Graph-subscribed mailboxes | agency mailboxes | agency mail |
| Storage | local | GCS | GCS, CMEK | in-boundary GCS, CMEK | IL5 storage |
| KMS | local key | Cloud KMS | Cloud KMS, customer-managed | agency KMS | component KMS |
| Document sources | local folder | Graph, Drive, Box | Graph (customer tenant) | Graph (agency tenant) | Graph (component tenant) |
| Model gateway | stub | Vertex, US multi-region, zero retention | Vertex or none | agency-authorized endpoint or none | component endpoint or none |
| Logs | stdout | Cloud Logging via OTel | customer sink | agency SIEM via OTel | component SIEM |

Every AI feature reports "unavailable in this deployment" when the gateway is absent. The application consumes OIDC only.

## Allowed services

| Class | SaaS | Federal civilian | IL5 |
|---|---|---|---|
| Compute | Cloud Run or GKE | GKE or Cloud Run in Assured Workloads | GKE in IL5 boundary |
| Database | Cloud SQL for Postgres, optional read replica | Cloud SQL for Postgres | Cloud SQL for Postgres |
| Object storage, keys, secrets | GCS, Cloud KMS, Secret Manager | same, CMEK | same, CMEK |
| Model | Vertex | Vertex in boundary, if authorized | same |
| Identity | WorkOS | none external | none external |
| Email | Postmark or SES | agency M365 | agency mail |
| Observability | Cloud Logging, Cloud Trace | OTel to agency sink | OTel to component sink |

Adding a service to any column is a recorded decision.

## Profile file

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
  document_sources: [graph]
  model_gateway: none
  logs: otel
defaults:
  require_sign_in_for_decisions: true
  mcp_tier4_enabled: false
  rate_limits: false
  call_home: false
```

Unselected adapters are excluded from the image at build time (Phase 4).

## Deployment kit (boundary shapes)

Signed image, SBOM, scan report, IaC module, install and upgrade runbook with skipped-version migration evidence, NIST 800-53 High application-layer control statements, VPAT, offline entitlement file.
