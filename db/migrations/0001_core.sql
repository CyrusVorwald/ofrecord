-- 0001_core.sql — foundational schema (brief §2, §2a, §3)
-- Postgres 15+. Every tenant row carries organization_id + project_id (where applicable);
-- RLS policies are installed in 0002 once the app roles exist. The append-only firing log
-- is enforced here (acceptance criterion: app role cannot UPDATE/DELETE it).

CREATE EXTENSION IF NOT EXISTS pgcrypto;

-- ————— Tenancy —————

CREATE TABLE organizations (
  id            uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  name          text NOT NULL,
  created_at    timestamptz NOT NULL DEFAULT now()
);

-- Organization tree: two edge types (brief §2a)
CREATE TABLE organization_edges (
  parent_id     uuid NOT NULL REFERENCES organizations(id),
  child_id      uuid NOT NULL REFERENCES organizations(id),
  edge_type     text NOT NULL CHECK (edge_type IN ('ownership','monitoring')),
  created_at    timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (parent_id, child_id),
  CHECK (parent_id <> child_id)
);

CREATE TABLE projects (
  id              uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  organization_id uuid NOT NULL REFERENCES organizations(id),
  name            text NOT NULL,
  created_at      timestamptz NOT NULL DEFAULT now()
);

-- ————— Actors (brief §2: every write is attributed) —————

CREATE TABLE actors (
  id              uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  organization_id uuid NOT NULL REFERENCES organizations(id),
  actor_type      text NOT NULL CHECK (actor_type IN
                    ('member','external_participant','agent','automation','api_token','system')),
  display_name    text NOT NULL,
  -- member linkage, token hash, agent id etc. live in satellite tables per type
  created_at      timestamptz NOT NULL DEFAULT now()
);

CREATE TABLE members (
  actor_id        uuid PRIMARY KEY REFERENCES actors(id),
  organization_id uuid NOT NULL REFERENCES organizations(id),
  email           text NOT NULL,
  sso_subject     text,
  status          text NOT NULL DEFAULT 'active' CHECK (status IN ('active','suspended','deactivated')),
  UNIQUE (organization_id, email)
);

CREATE TABLE roles (
  id              uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  organization_id uuid NOT NULL REFERENCES organizations(id),
  name            text NOT NULL,
  permissions     jsonb NOT NULL DEFAULT '{}'::jsonb,
  UNIQUE (organization_id, name)
);

CREATE TABLE member_roles (
  actor_id   uuid NOT NULL REFERENCES members(actor_id),
  role_id    uuid NOT NULL REFERENCES roles(id),
  project_id uuid REFERENCES projects(id),  -- NULL = organization-wide
  PRIMARY KEY (actor_id, role_id, project_id)
);

-- ————— Objects / Records / Attributes (brief §2 data layer) —————

CREATE TABLE objects (
  id              uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  organization_id uuid NOT NULL REFERENCES organizations(id),
  project_id      uuid REFERENCES projects(id),        -- NULL = organization-level object
  api_slug        text NOT NULL,
  name            text NOT NULL,
  is_builtin      boolean NOT NULL DEFAULT false,      -- only 'party' ships builtin
  archived        boolean NOT NULL DEFAULT false,
  UNIQUE (organization_id, api_slug)
);

CREATE TABLE attributes (
  id              uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  organization_id uuid NOT NULL REFERENCES organizations(id),
  object_id       uuid REFERENCES objects(id),          -- XOR process_id: attribute lives on one
  process_id      uuid,                                 -- FK added after processes table
  api_slug        text NOT NULL,
  name            text NOT NULL,
  attr_type       text NOT NULL CHECK (attr_type IN
                    ('text','number','currency','date','timestamp','checkbox','select',
                     'multi_select','rating','email','phone','location','record_reference',
                     'actor_reference','file')),
  is_required     boolean NOT NULL DEFAULT false,
  is_unique       boolean NOT NULL DEFAULT false,
  is_multi        boolean NOT NULL DEFAULT false,
  default_value   jsonb,
  config          jsonb NOT NULL DEFAULT '{}'::jsonb,   -- select options, currency code, etc.
  archived        boolean NOT NULL DEFAULT false,
  CHECK (num_nonnulls(object_id, process_id) = 1)
);

CREATE TABLE records (
  id              uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  organization_id uuid NOT NULL REFERENCES organizations(id),
  project_id      uuid REFERENCES projects(id),
  object_id       uuid NOT NULL REFERENCES objects(id),
  created_by      uuid NOT NULL REFERENCES actors(id),
  created_at      timestamptz NOT NULL DEFAULT now()
);

-- Temporal attribute values (brief: value-level audit, non-negotiable).
-- Values are never updated in place: writing closes the old row (active_until) and inserts a new one.
CREATE TABLE attribute_values (
  id              uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  organization_id uuid NOT NULL REFERENCES organizations(id),
  record_id       uuid REFERENCES records(id),
  case_id         uuid,                                  -- FK added after cases table (process attributes)
  attribute_id    uuid NOT NULL REFERENCES attributes(id),
  value           jsonb NOT NULL,
  active_from     timestamptz NOT NULL DEFAULT now(),
  active_until    timestamptz,                           -- NULL = current
  created_by      uuid NOT NULL REFERENCES actors(id),
  CHECK (num_nonnulls(record_id, case_id) = 1),
  CHECK (active_until IS NULL OR active_until > active_from)
);
CREATE INDEX attribute_values_current
  ON attribute_values (record_id, attribute_id) WHERE active_until IS NULL;
CREATE INDEX attribute_values_asof
  ON attribute_values (attribute_id, active_from, active_until);

-- ————— Policies (versioned governing texts) —————

CREATE TABLE policies (
  id              uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  organization_id uuid NOT NULL REFERENCES organizations(id),
  project_id      uuid REFERENCES projects(id),          -- NULL = organization-level
  name            text NOT NULL,
  citation        text                                    -- e.g. "2 CFR 200.332(b)"
);

CREATE TABLE policy_versions (
  id              uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  policy_id       uuid NOT NULL REFERENCES policies(id),
  version         integer NOT NULL,
  body            text NOT NULL,
  effective_from  date,
  created_at      timestamptz NOT NULL DEFAULT now(),
  UNIQUE (policy_id, version)
);

-- ————— Processes (versioned definitions) / Cases —————

CREATE TABLE processes (
  id              uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  organization_id uuid NOT NULL REFERENCES organizations(id),
  project_id      uuid NOT NULL REFERENCES projects(id),
  name            text NOT NULL,
  object_id       uuid NOT NULL REFERENCES objects(id)   -- which Object goes through this Process
);
ALTER TABLE attributes ADD CONSTRAINT attributes_process_fk
  FOREIGN KEY (process_id) REFERENCES processes(id);

CREATE TABLE process_versions (
  id              uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  process_id      uuid NOT NULL REFERENCES processes(id),
  version         integer NOT NULL,
  definition      jsonb NOT NULL,          -- Steps, rules, outcomes (engine-compilable)
  verification    jsonb NOT NULL,          -- plain-language report, stored with the version
  status          text NOT NULL DEFAULT 'draft' CHECK (status IN ('draft','active','retired')),
  created_by      uuid NOT NULL REFERENCES actors(id),
  created_at      timestamptz NOT NULL DEFAULT now(),
  UNIQUE (process_id, version)
);

CREATE TABLE cases (
  id                  uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  organization_id     uuid NOT NULL REFERENCES organizations(id),
  project_id          uuid NOT NULL REFERENCES projects(id),
  process_id          uuid NOT NULL REFERENCES processes(id),
  process_version_id  uuid NOT NULL REFERENCES process_versions(id),
  record_id           uuid NOT NULL REFERENCES records(id),
  marking             jsonb NOT NULL,       -- engine state: {place_id: token_count}
  status              text NOT NULL DEFAULT 'open' CHECK (status IN ('open','completed','cancelled')),
  opened_by           uuid NOT NULL REFERENCES actors(id),
  opened_at           timestamptz NOT NULL DEFAULT now(),
  closed_at           timestamptz
);
ALTER TABLE attribute_values ADD CONSTRAINT attribute_values_case_fk
  FOREIGN KEY (case_id) REFERENCES cases(id);

CREATE TABLE assignments (
  id              uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  organization_id uuid NOT NULL REFERENCES organizations(id),
  project_id      uuid NOT NULL REFERENCES projects(id),
  case_id         uuid NOT NULL REFERENCES cases(id),
  step_id         text NOT NULL,            -- step id within the process version definition
  assignee        uuid REFERENCES actors(id),
  eligible_rule   jsonb NOT NULL,           -- who may complete (role/members/party-attr/agent)
  due_at          timestamptz,
  status          text NOT NULL DEFAULT 'open' CHECK (status IN ('open','completed','cancelled','expired')),
  created_at      timestamptz NOT NULL DEFAULT now(),
  completed_at    timestamptz
);
CREATE INDEX assignments_open ON assignments (assignee, status) WHERE status = 'open';

-- ————— Forms / Evidence / Files —————

CREATE TABLE forms (
  id              uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  organization_id uuid NOT NULL REFERENCES organizations(id),
  project_id      uuid REFERENCES projects(id),
  name            text NOT NULL
);

CREATE TABLE form_versions (
  id         uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  form_id    uuid NOT NULL REFERENCES forms(id),
  version    integer NOT NULL,
  schema     jsonb NOT NULL,
  UNIQUE (form_id, version)
);

CREATE TABLE files (
  id              uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  organization_id uuid NOT NULL REFERENCES organizations(id),
  project_id      uuid REFERENCES projects(id),
  storage_key     text NOT NULL,
  filename        text NOT NULL,
  content_type    text NOT NULL,
  byte_size       bigint NOT NULL,
  sha256          text NOT NULL,
  uploaded_by     uuid NOT NULL REFERENCES actors(id),
  created_at      timestamptz NOT NULL DEFAULT now()
);

-- Evidence binds a File or Form response to the completion of a specific Step on a specific Case.
CREATE TABLE evidence (
  id              uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  organization_id uuid NOT NULL REFERENCES organizations(id),
  case_id         uuid NOT NULL REFERENCES cases(id),
  step_id         text NOT NULL,
  file_id         uuid REFERENCES files(id),
  form_version_id uuid REFERENCES form_versions(id),
  form_response   jsonb,
  submitted_by    uuid NOT NULL REFERENCES actors(id),
  created_at      timestamptz NOT NULL DEFAULT now(),
  CHECK (num_nonnulls(file_id, form_version_id) >= 1)
);

-- ————— The firing log (append-only; process history truth) —————

CREATE TABLE firing_log (
  id                  bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  organization_id     uuid NOT NULL,
  project_id          uuid NOT NULL,
  case_id             uuid NOT NULL,
  process_version_id  uuid NOT NULL,
  transition_id       text NOT NULL,       -- step id in the definition
  actor_id            uuid NOT NULL,
  channel             text,                -- 'ui' | 'api' | 'mcp:<client>' | 'email' | 'system'
  decision            text,                -- named outcome chosen, if a decision step
  marking_before      jsonb NOT NULL,
  marking_after       jsonb NOT NULL,
  evidence_ids        uuid[] NOT NULL DEFAULT '{}',
  policy_version_ids  uuid[] NOT NULL DEFAULT '{}',
  run_id              uuid,                -- if an Automation/Agent was involved
  fired_at            timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX firing_log_case ON firing_log (case_id, fired_at);

-- Decisions are immutable views into decision-step firings; store denormalized for the audit package.
CREATE TABLE decisions (
  firing_id           bigint PRIMARY KEY REFERENCES firing_log(id),
  case_id             uuid NOT NULL REFERENCES cases(id),
  step_id             text NOT NULL,
  outcome             text NOT NULL,
  actor_id            uuid NOT NULL REFERENCES actors(id),
  decided_at          timestamptz NOT NULL
);

-- ————— Comments —————

CREATE TABLE comments (
  id              uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  organization_id uuid NOT NULL REFERENCES organizations(id),
  project_id      uuid REFERENCES projects(id),
  case_id         uuid REFERENCES cases(id),
  record_id       uuid REFERENCES records(id),
  parent_id       uuid REFERENCES comments(id),
  body            text NOT NULL,
  author          uuid NOT NULL REFERENCES actors(id),
  created_at      timestamptz NOT NULL DEFAULT now(),
  deleted_at      timestamptz,
  CHECK (num_nonnulls(case_id, record_id) >= 1)
);

-- ————— Append-only enforcement (acceptance criterion) —————
-- The application connects as 'ofrecord_app'. It may INSERT and SELECT the firing log — never UPDATE/DELETE.
DO $$
BEGIN
  IF NOT EXISTS (SELECT FROM pg_roles WHERE rolname = 'ofrecord_app') THEN
    CREATE ROLE ofrecord_app NOLOGIN;
  END IF;
END $$;

REVOKE ALL ON firing_log FROM ofrecord_app;
GRANT SELECT, INSERT ON firing_log TO ofrecord_app;
REVOKE ALL ON decisions FROM ofrecord_app;
GRANT SELECT, INSERT ON decisions TO ofrecord_app;
-- attribute_values: closing a value sets active_until once (from NULL); allow UPDATE of that column only.
GRANT SELECT, INSERT ON attribute_values TO ofrecord_app;
GRANT UPDATE (active_until) ON attribute_values TO ofrecord_app;
