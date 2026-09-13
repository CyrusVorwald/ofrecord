# Open questions

Each entry states the choice in force.

1. **Is the Object, Attribute, and Record editor Phase 1?** Current: yes, as work package 11. Acceptance needs only the Objects a template creates; the editor could follow.
2. **Should requesters see other requesters' Cases?** Current: yes, within their Project. Restricting needs an ownership predicate in row-level security.
3. **Should reviews and approvals decided from an emailed link require sign-in by default?** Current: profile default, off in SaaS and on in boundary profiles; a Requirement may raise but not lower it.
4. **Should deciding reviews and approvals over MCP be on by default for SaaS Organizations?** Current: on in SaaS, off in boundary profiles.
5. **Is reconfirm the right impact default?** Current: yes; templates set `keep` where a change cannot matter, and reconfirmation is one tap.
6. **Notification cadence.** Immediate per Assignment, or batched per Actor with immediate delivery for near deadlines? Needed before work package 7.
7. **Who is the OAuth authorization server for MCP clients?** Options: the identity broker through the identity port, or an imported library. Needed in Phase 2.
8. **Retention defaults** for Cases, Evidence, and the audit log per segment. Current: an Organization setting with no product-imposed minimum.
9. **Should "judge materiality" be a first-class response to superseded Evidence?** Current: no. Adding it needs a command that records the judgement as a Decision.
10. **A cited Policy with no version in force on the decision day.** Current: the Decision is refused and the gap is shown as a blocker beforehand. The alternative is to record the Decision with no version cited.
