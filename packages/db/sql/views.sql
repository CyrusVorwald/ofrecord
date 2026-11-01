-- The Case's context in one shape (ADR 0016, section 1; docs/data-model.md, Context): a connector's
-- items through their ties, a Meeting through meeting_cases, and Evidence whose Version came from a
-- document source, each read under its own table's row policies (security_invoker). Nothing is
-- copied; a Version OfRecord made itself (an upload, a frozen page, added notes or transcript, a
-- platform's summary) is not connected context. Under title_only, an item's excerpt is its linker's
-- alone. A tie to a Case the session cannot read is left out, as is Evidence a newer item superseded.
CREATE VIEW "case_context" WITH (security_invoker = true, security_barrier = true) AS
SELECT ci.id, 'context_item'::text AS origin, ci.organization_id, ci.project_id, cl.case_id,
       ci.source, ci.kind, ci.external_id, ci.url, ci.title,
       CASE WHEN ci.visibility = 'title_only' AND ci.created_by_actor_id IS DISTINCT FROM (SELECT app_actor_id()) THEN NULL ELSE ci.excerpt END AS excerpt,
       ci.author_actor_id, ci.author_name, ci.author_address, ci.author_party_id,
       ci.occurred_at, ci.outside, ci.visibility, ci.gone_at,
       cl.linked_by, cl.rule, cl.linked_by_actor_id, cl.linked_at, cl.confirmed_at, cl.unlinked_at
  FROM context_links cl
  JOIN context_items ci ON ci.organization_id = cl.organization_id AND ci.id = cl.context_item_id
 WHERE cl.case_id IN (SELECT id FROM cases)
UNION ALL
SELECT m.id, 'meeting', m.organization_id, m.project_id, mc.case_id,
       m.source, 'meeting', m.platform_meeting ->> 'online_meeting_id', NULL, m.title, NULL,
       m.created_by_actor_id, COALESCE(a.display_name, 'Someone'), NULL, NULL,
       m.starts_at,
       EXISTS (SELECT 1 FROM meeting_attendees ma WHERE ma.meeting_id = m.id AND ma.kind <> 'member'),
       'case', NULL,
       'person', NULL, mc.created_by_actor_id, mc.created_at, NULL, NULL
  FROM meeting_cases mc
  JOIN meetings m ON m.organization_id = mc.organization_id AND m.id = mc.meeting_id
  LEFT JOIN actors a ON a.organization_id = m.organization_id AND a.id = m.created_by_actor_id
 WHERE m.archived_at IS NULL AND mc.case_id IN (SELECT id FROM cases)
UNION ALL
SELECT e.id, 'evidence', e.organization_id, e.project_id, e.case_id,
       v.source, 'document', v.source_item_id, NULL, d.name, NULL,
       e.created_by_actor_id, COALESCE(a.display_name, 'Someone'), NULL, NULL,
       e.created_at, COALESCE(a.kind = 'external_participant', false),
       'case', NULL,
       'person', NULL, e.created_by_actor_id, e.created_at, NULL, NULL
  FROM evidence e
  JOIN document_versions v ON v.organization_id = e.organization_id AND v.id = e.document_version_id
  JOIN documents d ON d.organization_id = e.organization_id AND d.id = e.document_id
  LEFT JOIN actors a ON a.organization_id = e.organization_id AND a.id = e.created_by_actor_id
 WHERE e.kind = 'document' AND v.source NOT IN ('upload', 'authored', 'notes', 'transcript', 'platform_summary')
   AND NOT EXISTS (SELECT 1 FROM evidence n WHERE n.supersedes_evidence_id = e.id);
GRANT SELECT ON "case_context" TO ofrecord_app;
