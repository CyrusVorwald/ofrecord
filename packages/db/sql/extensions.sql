-- btree_gin lets one GIN index lead with the Project and then search the words, so a search reads
-- the Project's rows from one index (docs/deployment-profiles.md, Search indexes). It is a trusted
-- extension, so the database's owner installs it.
CREATE EXTENSION IF NOT EXISTS btree_gin;
