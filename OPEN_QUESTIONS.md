# Open questions

Only the product owner can answer these. None blocks; the current choice is stated.

1. **Should requesters see other requesters' Cases?** Current: yes, within their Project. Restricting needs an ownership predicate in row-level security.
2. **Should reviews and approvals decided from an emailed link require sign-in by default?** Current: profile default, off in SaaS and on in boundary profiles; each Requirement can override.
3. **Should deciding reviews and approvals over MCP be on by default for SaaS Organizations?** Current: on in SaaS, off in boundary profiles.
4. **Who is the OAuth authorization server for MCP clients?** Options: the identity broker (WorkOS or Keycloak) through the identity port, or an imported library. Needed in Phase 2.
5. **Notification cadence.** Immediate per Assignment, or batched per Actor with immediate delivery for near deadlines?
6. **Retention defaults** for Cases, Evidence, and the audit log per segment. Current: an Organization setting with no product-imposed minimum.
7. **Should "judge materiality" be a first-class response to an Evidence revision?** Current: no; the impact policy is reconfirm or keep. Adding it needs a command that records the judgement as a Decision.
