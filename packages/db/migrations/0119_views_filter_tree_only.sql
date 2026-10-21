-- A View's definition keeps the case query's filter tree alone (wave 6 fixes, A6): version 1's flat
-- filters become conditions of the tree, joined with AND to any tree it held, as the schemas'
-- legacyCaseFilter mapped them when it was read, and every definition is stored at version 2.
WITH flat AS (
  SELECT v.id, v.definition, coalesce(v.definition->'filters', '{}'::jsonb) AS f
    FROM views v
   WHERE v.definition ? 'filters' OR v.definition_schema_version = 1
), conditions AS (
  SELECT id, definition, (
    SELECT coalesce(jsonb_agg(c), '[]'::jsonb) FROM (
      SELECT jsonb_build_object('field', m.field, 'op', 'any_of', 'value', jsonb_build_array(f->m.key)) AS c
        FROM (VALUES ('final_state', 'state'), ('assignee_actor_id', 'waiting_on'), ('stage_id', 'stage'),
                     ('requirement_id', 'open_requirement'), ('milestone_id', 'milestone'),
                     ('party_record_id', 'party')) AS m(key, field)
       WHERE f ? m.key
      UNION ALL
      SELECT jsonb_build_object('field', m.key, 'op', 'is', 'value', f->m.key)
        FROM (VALUES ('overdue'), ('delivery_failed')) AS m(key) WHERE f ? m.key
      UNION ALL
      SELECT jsonb_build_object('not', jsonb_build_object('field', 'started', 'op', 'before', 'value', f->'started_from'))
       WHERE f ? 'started_from'
      UNION ALL
      SELECT jsonb_build_object('field', 'started', 'op', 'before', 'value', f->'started_until')
       WHERE f ? 'started_until'
    ) AS each
  ) || CASE WHEN definition ? 'filter' THEN jsonb_build_array(definition->'filter') ELSE '[]'::jsonb END AS conds
    FROM flat
)
UPDATE views v
   SET definition = (c.definition - 'filters') - 'filter' || CASE
         WHEN jsonb_array_length(c.conds) = 0 THEN '{}'::jsonb
         WHEN jsonb_array_length(c.conds) = 1 THEN jsonb_build_object('filter', c.conds->0)
         ELSE jsonb_build_object('filter', jsonb_build_object('and', c.conds)) END,
       definition_schema_version = 2
  FROM conditions c
 WHERE v.id = c.id;
