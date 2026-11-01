-- btree_gin lets one GIN index lead with the Project and then search the words, so a search reads
-- the Project's rows from one index (docs/deployment-profiles.md, Search indexes). pg_trgm serves the
-- trigram indexes on names and titles. Both are trusted extensions, so the database's owner installs
-- them.
CREATE EXTENSION IF NOT EXISTS btree_gin;
CREATE EXTENSION IF NOT EXISTS pg_trgm;
