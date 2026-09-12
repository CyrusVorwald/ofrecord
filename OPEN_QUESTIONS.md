# Open questions (product-owner only; nothing here blocks)

1. ~~Product name~~ — **decided 2026-09-12: OfRecord.** (Register ofrecord.ai now; USPTO screen before external use.)
2. **"Project" vs "Program"** (brief §2a naming note) — decide after first 2–3 customer conversations; one-word rename.
3. **Purchase-request template thresholds** — brief template #2 wants tiered approval thresholds; need one real example (e.g., BSNC-style subsidiary purchasing tiers) to ship realistic defaults.
4. **Dev SSO** — which IdP for development/testing (suggest: Keycloak locally + Google Workspace SAML for the SaaS shape). Reversible.
5. **Email provider for the SaaS shape's system-owned Case mailboxes** — brief allows customer-tenant sending; system mailboxes still need a home (suggest: Google Workspace inbound + SES/Postmark outbound fallback). Reversible.
