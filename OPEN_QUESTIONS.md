# Open questions

Each entry states the choice in force.

1. **Is the Object, Attribute, and Record editor Phase 1?** Current: yes, as work package 11. Acceptance needs only the Objects a template creates; the editor could follow.
2. **Should requesters see other requesters' Cases?** Current: yes, within their Project. Restricting needs an ownership predicate in row-level security.
3. **Should reviews and approvals decided from an emailed link require sign-in by default?** Current: profile default, off in SaaS and on in boundary profiles; a Requirement may raise but not lower it.
4. **Should deciding reviews and approvals over MCP be on by default for SaaS Organizations?** Current: on in SaaS, off in boundary profiles.
5. **Is reconfirm the right impact default?** Current: yes; templates set `keep` where a change cannot matter, and reconfirmation is one tap.
6. **Who is the OAuth authorization server for MCP clients?** Options: the identity broker through the identity port, or an imported library. Needed in Phase 2.
7. **Retention defaults** for Cases, Evidence, and the audit log per segment. Current: an Organization setting with no product-imposed minimum.
8. **Should "judge materiality" be a first-class response to superseded Evidence?** Current: no. Adding it needs a command that records the judgement as a Decision.
9. **A cited Policy with no version in force on the decision day.** Current: the Decision is refused and the gap is shown as a blocker beforehand. The alternative is to record the Decision with no version cited.
10. **Should a decision from an emailed link activate an invited Member?** Current: no. A Member is invited by email and becomes active on the first sign-in whose provider vouches for that email; until then they are not eligible, so no Assignment asks them and no notice is sent. An invited approver therefore cannot decide from their first email without one sign-in. The alternative is to treat an emailed decision as proof of mailbox ownership and activate the Member, which is weaker than a provider claim and changes who may act.
