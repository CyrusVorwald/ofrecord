CREATE TABLE "case_callbacks" (
	"id" uuid PRIMARY KEY NOT NULL,
	"organization_id" uuid NOT NULL,
	"project_id" uuid NOT NULL,
	"case_id" uuid NOT NULL,
	"installation_id" uuid NOT NULL,
	"url" text NOT NULL,
	"url_sealed" text,
	"expires_at" timestamp with time zone NOT NULL,
	"cursor" bigint DEFAULT 0 NOT NULL,
	"ended_at" timestamp with time zone,
	"end_reason" text,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	"created_by_actor_id" uuid NOT NULL,
	CONSTRAINT "case_callbacks_organization_id_id_unique" UNIQUE("organization_id","id"),
	CONSTRAINT "case_callbacks_end_reason_check" CHECK ("case_callbacks"."end_reason" in ('case_ended', 'cancelled', 'expired', 'receiver_ended', 'uninstalled')),
	CONSTRAINT "case_callbacks_ended_check" CHECK (("case_callbacks"."ended_at" is null) = ("case_callbacks"."end_reason" is null))
);
--> statement-breakpoint
CREATE TABLE "installation_tokens" (
	"id" uuid PRIMARY KEY NOT NULL,
	"organization_id" uuid NOT NULL,
	"installation_id" uuid NOT NULL,
	"token_hash" text NOT NULL,
	"operations" text[],
	"assertion_jti" text,
	"expires_at" timestamp with time zone NOT NULL,
	"revoked_at" timestamp with time zone,
	"last_used_at" timestamp with time zone,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"created_by_actor_id" uuid NOT NULL,
	CONSTRAINT "installation_tokens_organization_id_id_unique" UNIQUE("organization_id","id"),
	CONSTRAINT "installation_tokens_token_hash_unique" UNIQUE("token_hash"),
	CONSTRAINT "installation_tokens_installation_id_assertion_jti_unique" UNIQUE("installation_id","assertion_jti"),
	CONSTRAINT "installation_tokens_token_hash_check" CHECK ("installation_tokens"."token_hash" ~ '^[0-9a-f]{64}$')
);
--> statement-breakpoint
CREATE TABLE "installations" (
	"id" uuid PRIMARY KEY NOT NULL,
	"organization_id" uuid NOT NULL,
	"slug" text NOT NULL,
	"name" text NOT NULL,
	"actor_id" uuid NOT NULL,
	"client_id" text NOT NULL,
	"secret_hash" text NOT NULL,
	"public_key" jsonb,
	"api_version" text NOT NULL,
	"version" integer DEFAULT 1 NOT NULL,
	"manifest" jsonb NOT NULL,
	"sensitive" text[] DEFAULT '{}'::text[] NOT NULL,
	"project_ids" uuid[] NOT NULL,
	"pending_manifest" jsonb,
	"pending_at" timestamp with time zone,
	"approved_by_actor_id" uuid NOT NULL,
	"approved_at" timestamp with time zone NOT NULL,
	"uninstalled_at" timestamp with time zone,
	"uninstalled_by_actor_id" uuid,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	"created_by_actor_id" uuid NOT NULL,
	CONSTRAINT "installations_organization_id_id_unique" UNIQUE("organization_id","id"),
	CONSTRAINT "installations_client_id_unique" UNIQUE("client_id"),
	CONSTRAINT "installations_secret_hash_unique" UNIQUE("secret_hash"),
	CONSTRAINT "installations_actor_id_unique" UNIQUE("actor_id"),
	CONSTRAINT "installations_secret_hash_check" CHECK ("installations"."secret_hash" ~ '^[0-9a-f]{64}$'),
	CONSTRAINT "installations_uninstalled_check" CHECK (("installations"."uninstalled_at" is null) = ("installations"."uninstalled_by_actor_id" is null)),
	CONSTRAINT "installations_pending_check" CHECK (("installations"."pending_manifest" is null) = ("installations"."pending_at" is null)),
	CONSTRAINT "installations_projects_check" CHECK (cardinality("installations"."project_ids") > 0)
);
--> statement-breakpoint
CREATE TABLE "signing_secrets" (
	"id" uuid PRIMARY KEY NOT NULL,
	"organization_id" uuid NOT NULL,
	"webhook_id" uuid,
	"installation_id" uuid,
	"ciphertext" text NOT NULL,
	"hint" text NOT NULL,
	"expires_at" timestamp with time zone,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"created_by_actor_id" uuid NOT NULL,
	CONSTRAINT "signing_secrets_organization_id_id_unique" UNIQUE("organization_id","id"),
	CONSTRAINT "signing_secrets_owner_check" CHECK (num_nonnulls("signing_secrets"."webhook_id", "signing_secrets"."installation_id") = 1)
);
--> statement-breakpoint
CREATE TABLE "webhook_deliveries" (
	"id" uuid PRIMARY KEY NOT NULL,
	"organization_id" uuid NOT NULL,
	"webhook_id" uuid,
	"case_callback_id" uuid,
	"event_id" uuid,
	"event_type" text NOT NULL,
	"body" jsonb NOT NULL,
	"status" text DEFAULT 'pending' NOT NULL,
	"attempts" integer DEFAULT 0 NOT NULL,
	"next_attempt_at" timestamp with time zone,
	"delivered_at" timestamp with time zone,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	"created_by_actor_id" uuid NOT NULL,
	CONSTRAINT "webhook_deliveries_organization_id_id_unique" UNIQUE("organization_id","id"),
	CONSTRAINT "webhook_deliveries_status_check" CHECK ("webhook_deliveries"."status" in ('pending', 'delivered', 'failed', 'cancelled')),
	CONSTRAINT "webhook_deliveries_target_check" CHECK (num_nonnulls("webhook_deliveries"."webhook_id", "webhook_deliveries"."case_callback_id") = 1),
	CONSTRAINT "webhook_deliveries_delivered_check" CHECK (("webhook_deliveries"."status" = 'delivered') = ("webhook_deliveries"."delivered_at" is not null))
);
--> statement-breakpoint
CREATE TABLE "webhook_delivery_attempts" (
	"id" uuid PRIMARY KEY NOT NULL,
	"organization_id" uuid NOT NULL,
	"delivery_id" uuid NOT NULL,
	"number" integer NOT NULL,
	"requested_by_actor_id" uuid,
	"url" text NOT NULL,
	"request_headers" jsonb NOT NULL,
	"status_code" integer,
	"response_body" text,
	"response_headers" jsonb NOT NULL,
	"error" text,
	"duration_ms" integer NOT NULL,
	"attempted_at" timestamp with time zone NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"created_by_actor_id" uuid NOT NULL,
	CONSTRAINT "webhook_delivery_attempts_organization_id_id_unique" UNIQUE("organization_id","id"),
	CONSTRAINT "webhook_delivery_attempts_delivery_id_number_unique" UNIQUE("delivery_id","number")
);
--> statement-breakpoint
CREATE TABLE "webhooks" (
	"id" uuid PRIMARY KEY NOT NULL,
	"organization_id" uuid NOT NULL,
	"owner_actor_id" uuid NOT NULL,
	"installation_id" uuid,
	"url" text NOT NULL,
	"description" text,
	"events" text[] DEFAULT '{}'::text[] NOT NULL,
	"api_version" text NOT NULL,
	"status" text DEFAULT 'active' NOT NULL,
	"disabled_reason" text,
	"disabled_at" timestamp with time zone,
	"cursor" bigint DEFAULT 0 NOT NULL,
	"deleted_at" timestamp with time zone,
	"deleted_by_actor_id" uuid,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	"created_by_actor_id" uuid NOT NULL,
	CONSTRAINT "webhooks_organization_id_id_unique" UNIQUE("organization_id","id"),
	CONSTRAINT "webhooks_status_check" CHECK ("webhooks"."status" in ('active', 'disabled')),
	CONSTRAINT "webhooks_disabled_reason_check" CHECK ("webhooks"."disabled_reason" in ('by_owner', 'failing', 'receiver_gone', 'owner_removed')),
	CONSTRAINT "webhooks_disabled_check" CHECK (("webhooks"."status" = 'disabled') = ("webhooks"."disabled_at" is not null) and ("webhooks"."disabled_at" is null) = ("webhooks"."disabled_reason" is null)),
	CONSTRAINT "webhooks_deleted_check" CHECK (("webhooks"."deleted_at" is null) = ("webhooks"."deleted_by_actor_id" is null))
);
--> statement-breakpoint
CREATE TABLE "case_briefs" (
	"id" uuid PRIMARY KEY NOT NULL,
	"organization_id" uuid NOT NULL,
	"project_id" uuid NOT NULL,
	"case_id" uuid NOT NULL,
	"owner_actor_id" uuid NOT NULL,
	"outline_id" text,
	"meeting_id" uuid,
	"source_meeting_id" uuid,
	"trigger" text NOT NULL,
	"draft_id" uuid,
	"follow_up_draft_ids" uuid[] DEFAULT '{}'::uuid[] NOT NULL,
	"basis" jsonb NOT NULL,
	"basis_hash" text NOT NULL,
	"coverage" jsonb DEFAULT '{}'::jsonb NOT NULL,
	"read_outside_text" boolean DEFAULT false NOT NULL,
	"dropped_lines" integer DEFAULT 0 NOT NULL,
	"adapter" text NOT NULL,
	"model_name" text NOT NULL,
	"model_version" text NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"created_by_actor_id" uuid NOT NULL,
	CONSTRAINT "case_briefs_organization_id_id_unique" UNIQUE("organization_id","id"),
	CONSTRAINT "case_briefs_basis_hash_check" CHECK ("case_briefs"."basis_hash" ~ '^[0-9a-f]{64}$'),
	CONSTRAINT "case_briefs_trigger_check" CHECK ("case_briefs"."trigger" in ('person', 'transcript')),
	CONSTRAINT "case_briefs_owner_check" CHECK ("case_briefs"."owner_actor_id" = "case_briefs"."created_by_actor_id")
);
--> statement-breakpoint
CREATE TABLE "conversation_turns" (
	"id" uuid PRIMARY KEY NOT NULL,
	"organization_id" uuid NOT NULL,
	"conversation_id" uuid NOT NULL,
	"role" text NOT NULL,
	"text" text NOT NULL,
	"citations" jsonb DEFAULT '[]'::jsonb NOT NULL,
	"coverage" jsonb DEFAULT '{}'::jsonb NOT NULL,
	"work_log" jsonb DEFAULT '[]'::jsonb NOT NULL,
	"drafts" jsonb DEFAULT '[]'::jsonb NOT NULL,
	"read_outside_text" boolean DEFAULT false NOT NULL,
	"adapter" text,
	"model_name" text,
	"model_version" text,
	"usage" jsonb,
	"started_at" timestamp with time zone NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"created_by_actor_id" uuid NOT NULL,
	CONSTRAINT "conversation_turns_organization_id_id_unique" UNIQUE("organization_id","id"),
	CONSTRAINT "conversation_turns_role_check" CHECK ("conversation_turns"."role" in ('person', 'assistant')),
	CONSTRAINT "conversation_turns_text_check" CHECK (length("conversation_turns"."text") <= 40000),
	CONSTRAINT "conversation_turns_model_check" CHECK (("conversation_turns"."role" = 'assistant') = ("conversation_turns"."adapter" is not null))
);
--> statement-breakpoint
CREATE TABLE "conversations" (
	"id" uuid PRIMARY KEY NOT NULL,
	"organization_id" uuid NOT NULL,
	"owner_actor_id" uuid NOT NULL,
	"scope" jsonb NOT NULL,
	"title" text NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	"created_by_actor_id" uuid NOT NULL,
	CONSTRAINT "conversations_organization_id_id_unique" UNIQUE("organization_id","id"),
	CONSTRAINT "conversations_owner_check" CHECK ("conversations"."owner_actor_id" = "conversations"."created_by_actor_id"),
	CONSTRAINT "conversations_title_check" CHECK (length("conversations"."title") between 1 and 200)
);
--> statement-breakpoint
CREATE TABLE "attribute_archive_periods" (
	"id" uuid PRIMARY KEY NOT NULL,
	"organization_id" uuid NOT NULL,
	"project_id" uuid,
	"attribute_id" uuid NOT NULL,
	"archived_from" timestamp with time zone NOT NULL,
	"archived_until" timestamp with time zone,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"created_by_actor_id" uuid NOT NULL,
	CONSTRAINT "attribute_archive_periods_organization_id_id_unique" UNIQUE("organization_id","id"),
	CONSTRAINT "attribute_archive_periods_interval_check" CHECK ("attribute_archive_periods"."archived_until" is null or "attribute_archive_periods"."archived_until" >= "attribute_archive_periods"."archived_from")
);
--> statement-breakpoint
CREATE TABLE "attributes" (
	"id" uuid PRIMARY KEY NOT NULL,
	"organization_id" uuid NOT NULL,
	"project_id" uuid,
	"owner_kind" text NOT NULL,
	"object_id" uuid,
	"process_id" uuid,
	"name" text NOT NULL,
	"slug" text NOT NULL,
	"type" text NOT NULL,
	"is_required" boolean DEFAULT false NOT NULL,
	"is_unique" boolean DEFAULT false NOT NULL,
	"is_multi_value" boolean DEFAULT false NOT NULL,
	"is_builtin" boolean DEFAULT false NOT NULL,
	"default_value" jsonb,
	"config" jsonb DEFAULT '{}'::jsonb NOT NULL,
	"archived_at" timestamp with time zone,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	"created_by_actor_id" uuid NOT NULL,
	CONSTRAINT "attributes_organization_id_id_unique" UNIQUE("organization_id","id"),
	CONSTRAINT "attributes_object_id_id_unique" UNIQUE("object_id","id"),
	CONSTRAINT "attributes_owner_kind_check" CHECK ("attributes"."owner_kind" in ('object', 'process')),
	CONSTRAINT "attributes_type_check" CHECK ("attributes"."type" in ('text', 'number', 'currency', 'date', 'timestamp', 'checkbox', 'select', 'multi_select', 'rating', 'email', 'phone', 'location', 'record_reference', 'actor_reference')),
	CONSTRAINT "attributes_owner_check" CHECK (("attributes"."owner_kind" = 'object' and "attributes"."object_id" is not null and "attributes"."process_id" is null) or ("attributes"."owner_kind" = 'process' and "attributes"."process_id" is not null and "attributes"."object_id" is null))
);
--> statement-breakpoint
CREATE TABLE "object_namings" (
	"id" uuid PRIMARY KEY NOT NULL,
	"organization_id" uuid NOT NULL,
	"project_id" uuid,
	"object_id" uuid NOT NULL,
	"attribute_id" uuid,
	"active_from" timestamp with time zone NOT NULL,
	"active_until" timestamp with time zone,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"created_by_actor_id" uuid NOT NULL,
	CONSTRAINT "object_namings_organization_id_id_unique" UNIQUE("organization_id","id"),
	CONSTRAINT "object_namings_interval_check" CHECK ("object_namings"."active_until" is null or "object_namings"."active_until" >= "object_namings"."active_from")
);
--> statement-breakpoint
CREATE TABLE "audit_package_cases" (
	"id" uuid PRIMARY KEY NOT NULL,
	"organization_id" uuid NOT NULL,
	"project_id" uuid NOT NULL,
	"audit_package_id" uuid NOT NULL,
	"case_id" uuid NOT NULL,
	"position" integer NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"created_by_actor_id" uuid NOT NULL,
	CONSTRAINT "audit_package_cases_organization_id_id_unique" UNIQUE("organization_id","id"),
	CONSTRAINT "audit_package_cases_audit_package_id_position_unique" UNIQUE("audit_package_id","position"),
	CONSTRAINT "audit_package_cases_audit_package_id_case_id_unique" UNIQUE("audit_package_id","case_id")
);
--> statement-breakpoint
CREATE TABLE "audit_package_renewals" (
	"id" uuid PRIMARY KEY NOT NULL,
	"organization_id" uuid NOT NULL,
	"project_id" uuid NOT NULL,
	"audit_package_id" uuid NOT NULL,
	"sequence" integer NOT NULL,
	"file_id" uuid,
	"timestamped_at" timestamp with time zone NOT NULL,
	"valid_until" timestamp with time zone NOT NULL,
	"authority" text NOT NULL,
	"chain" text[] NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"created_by_actor_id" uuid NOT NULL,
	CONSTRAINT "audit_package_renewals_organization_id_id_unique" UNIQUE("organization_id","id"),
	CONSTRAINT "audit_package_renewals_audit_package_id_sequence_unique" UNIQUE("audit_package_id","sequence"),
	CONSTRAINT "audit_package_renewals_sequence_check" CHECK ("audit_package_renewals"."sequence" >= 0 and ("audit_package_renewals"."sequence" = 0) = ("audit_package_renewals"."file_id" is null)),
	CONSTRAINT "audit_package_renewals_chain_check" CHECK (cardinality("audit_package_renewals"."chain") > 0)
);
--> statement-breakpoint
CREATE TABLE "audit_packages" (
	"id" uuid PRIMARY KEY NOT NULL,
	"organization_id" uuid NOT NULL,
	"project_id" uuid NOT NULL,
	"case_id" uuid,
	"case_filter" jsonb,
	"as_of" timestamp with time zone NOT NULL,
	"formats" text[] NOT NULL,
	"include_file_content" boolean DEFAULT true NOT NULL,
	"status" text DEFAULT 'queued' NOT NULL,
	"failure_reason" text,
	"file_id" uuid,
	"package_hash" text,
	"manifest_hash" text,
	"generator_version" text,
	"generated_at" timestamp with time zone,
	"case_numbers" integer[],
	"signing_key_id" text,
	"timestamped_at" timestamp with time zone,
	"timestamp_authority" text,
	"export_id" uuid,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	"created_by_actor_id" uuid NOT NULL,
	CONSTRAINT "audit_packages_organization_id_id_unique" UNIQUE("organization_id","id"),
	CONSTRAINT "audit_packages_status_check" CHECK ("audit_packages"."status" in ('queued', 'ready', 'failed')),
	CONSTRAINT "audit_packages_formats_check" CHECK (cardinality("audit_packages"."formats") > 0 and "audit_packages"."formats" <@ array['pdf', 'json', 'csv']::text[]),
	CONSTRAINT "audit_packages_case_filter_check" CHECK ("audit_packages"."case_filter" is null or jsonb_typeof("audit_packages"."case_filter") = 'array'),
	CONSTRAINT "audit_packages_failure_reason_check" CHECK (("audit_packages"."status" = 'failed') = ("audit_packages"."failure_reason" is not null)),
	CONSTRAINT "audit_packages_file_check" CHECK (("audit_packages"."status" = 'ready') = ("audit_packages"."file_id" is not null)),
	CONSTRAINT "audit_packages_timestamp_check" CHECK (("audit_packages"."timestamped_at" is null) = ("audit_packages"."timestamp_authority" is null)),
	CONSTRAINT "audit_packages_package_hash_check" CHECK ("audit_packages"."package_hash" ~ '^[0-9a-f]{64}$'),
	CONSTRAINT "audit_packages_manifest_hash_check" CHECK ("audit_packages"."manifest_hash" ~ '^[0-9a-f]{64}$'),
	CONSTRAINT "audit_packages_signing_key_id_check" CHECK ("audit_packages"."signing_key_id" ~ '^[0-9a-f]{64}$'),
	CONSTRAINT "audit_packages_result_check" CHECK (("audit_packages"."status" = 'ready' and "audit_packages"."package_hash" is not null and "audit_packages"."manifest_hash" is not null and "audit_packages"."generator_version" is not null and "audit_packages"."generated_at" is not null) or ("audit_packages"."status" <> 'ready' and "audit_packages"."package_hash" is null and "audit_packages"."manifest_hash" is null and "audit_packages"."generator_version" is null and "audit_packages"."generated_at" is null))
);
--> statement-breakpoint
CREATE TABLE "exports" (
	"id" uuid PRIMARY KEY NOT NULL,
	"organization_id" uuid NOT NULL,
	"kind" text NOT NULL,
	"filters" jsonb NOT NULL,
	"as_of" timestamp with time zone NOT NULL,
	"status" text DEFAULT 'queued' NOT NULL,
	"failure_reason" text,
	"counts" jsonb DEFAULT '{}'::jsonb NOT NULL,
	"left_out" jsonb DEFAULT '[]'::jsonb NOT NULL,
	"file_id" uuid,
	"sha256" text,
	"size_bytes" bigint,
	"ready_at" timestamp with time zone,
	"expires_at" timestamp with time zone,
	"filename" text,
	"read_scope" jsonb,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	"created_by_actor_id" uuid NOT NULL,
	CONSTRAINT "exports_organization_id_id_unique" UNIQUE("organization_id","id"),
	CONSTRAINT "exports_kind_check" CHECK ("exports"."kind" in ('organization', 'audit_log', 'case_list', 'record_list')),
	CONSTRAINT "exports_status_check" CHECK ("exports"."status" in ('queued', 'building', 'ready', 'failed', 'expired')),
	CONSTRAINT "exports_filters_check" CHECK (jsonb_typeof("exports"."filters") = 'object'),
	CONSTRAINT "exports_left_out_check" CHECK (jsonb_typeof("exports"."left_out") = 'array'),
	CONSTRAINT "exports_read_scope_check" CHECK ("exports"."read_scope" is null or jsonb_typeof("exports"."read_scope") = 'object'),
	CONSTRAINT "exports_failure_reason_check" CHECK (("exports"."status" = 'failed') = ("exports"."failure_reason" is not null)),
	CONSTRAINT "exports_ready_check" CHECK (("exports"."status" in ('ready', 'expired')) = ("exports"."file_id" is not null and "exports"."sha256" is not null and "exports"."ready_at" is not null and "exports"."expires_at" is not null)),
	CONSTRAINT "exports_sha256_check" CHECK ("exports"."sha256" ~ '^[0-9a-f]{64}$')
);
--> statement-breakpoint
CREATE TABLE "assignment_notices" (
	"id" uuid PRIMARY KEY NOT NULL,
	"organization_id" uuid NOT NULL,
	"project_id" uuid NOT NULL,
	"case_id" uuid NOT NULL,
	"assignment_id" uuid NOT NULL,
	"channel" text NOT NULL,
	"sent_at" timestamp with time zone NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"created_by_actor_id" uuid NOT NULL,
	CONSTRAINT "assignment_notices_organization_id_id_unique" UNIQUE("organization_id","id"),
	CONSTRAINT "assignment_notices_channel_check" CHECK ("assignment_notices"."channel" in ('email', 'teams', 'slack'))
);
--> statement-breakpoint
CREATE TABLE "assignments" (
	"id" uuid PRIMARY KEY NOT NULL,
	"organization_id" uuid NOT NULL,
	"project_id" uuid NOT NULL,
	"case_id" uuid NOT NULL,
	"case_requirement_id" uuid NOT NULL,
	"assignee_actor_id" uuid,
	"assignee_role" text,
	"barred_actor_ids" uuid[] DEFAULT '{}'::uuid[] NOT NULL,
	"due_at" timestamp with time zone,
	"status" text DEFAULT 'open' NOT NULL,
	"completed_by_history_id" uuid,
	"closed_at" timestamp with time zone,
	"reminders_sent" integer DEFAULT 0 NOT NULL,
	"reminders_max" integer DEFAULT 0 NOT NULL,
	"reminded_at" timestamp with time zone,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	"created_by_actor_id" uuid NOT NULL,
	CONSTRAINT "assignments_organization_id_id_unique" UNIQUE("organization_id","id"),
	CONSTRAINT "assignments_status_check" CHECK ("assignments"."status" in ('open', 'completed', 'no_longer_needed', 'cancelled')),
	CONSTRAINT "assignments_assignee_check" CHECK ("assignments"."assignee_actor_id" is null or "assignments"."assignee_role" is null),
	CONSTRAINT "assignments_reminders_check" CHECK ("assignments"."reminders_sent" >= 0 and "assignments"."reminders_max" >= 0),
	CONSTRAINT "assignments_closed_check" CHECK (("assignments"."status" = 'open') = ("assignments"."closed_at" is null))
);
--> statement-breakpoint
CREATE TABLE "attribute_values" (
	"id" uuid PRIMARY KEY NOT NULL,
	"organization_id" uuid NOT NULL,
	"project_id" uuid,
	"attribute_id" uuid NOT NULL,
	"record_id" uuid,
	"case_id" uuid,
	"value" jsonb NOT NULL,
	"reference_record_id" uuid GENERATED ALWAYS AS ((value->>'record_id')::uuid) STORED,
	"ordinal" integer DEFAULT 0 NOT NULL,
	"active_from" timestamp with time zone NOT NULL,
	"active_until" timestamp with time zone,
	"channel" text NOT NULL,
	"history_id" uuid,
	"enforced_unique" boolean NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"created_by_actor_id" uuid NOT NULL,
	CONSTRAINT "attribute_values_organization_id_id_unique" UNIQUE("organization_id","id"),
	CONSTRAINT "attribute_values_owner_check" CHECK (("attribute_values"."record_id" is not null) <> ("attribute_values"."case_id" is not null)),
	CONSTRAINT "attribute_values_interval_check" CHECK ("attribute_values"."active_until" is null or "attribute_values"."active_until" >= "attribute_values"."active_from")
);
--> statement-breakpoint
CREATE TABLE "case_opens" (
	"id" uuid PRIMARY KEY NOT NULL,
	"organization_id" uuid NOT NULL,
	"project_id" uuid NOT NULL,
	"case_id" uuid NOT NULL,
	"actor_id" uuid NOT NULL,
	"assignment_id" uuid,
	"document_version_id" uuid,
	"document_id" uuid,
	"channel" text NOT NULL,
	"opened_at" timestamp with time zone NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"created_by_actor_id" uuid NOT NULL,
	CONSTRAINT "case_opens_organization_id_id_unique" UNIQUE("organization_id","id"),
	CONSTRAINT "case_opens_channel_check" CHECK ("case_opens"."channel" in ('web', 'email', 'teams', 'slack')),
	CONSTRAINT "case_opens_object_check" CHECK (("case_opens"."assignment_id" is not null and "case_opens"."document_version_id" is null and "case_opens"."document_id" is null) or ("case_opens"."assignment_id" is null and "case_opens"."document_version_id" is not null and "case_opens"."document_id" is not null))
);
--> statement-breakpoint
CREATE TABLE "case_requirements" (
	"id" uuid PRIMARY KEY NOT NULL,
	"organization_id" uuid NOT NULL,
	"project_id" uuid NOT NULL,
	"case_id" uuid NOT NULL,
	"requirement_id" text NOT NULL,
	"kind" text NOT NULL,
	"enforcement" text NOT NULL,
	"status" text NOT NULL,
	"awaiting_reconfirmation" boolean DEFAULT false NOT NULL,
	"origin" text NOT NULL,
	"spec" jsonb,
	"opened_at" timestamp with time zone,
	"due_at" timestamp with time zone,
	"name" text,
	"no_one_able_since" timestamp with time zone,
	"no_one_able_cause" jsonb,
	"paused_at" timestamp with time zone,
	"created_by_history_id" uuid NOT NULL,
	"closed_by_history_id" uuid,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	"created_by_actor_id" uuid NOT NULL,
	CONSTRAINT "case_requirements_organization_id_id_unique" UNIQUE("organization_id","id"),
	CONSTRAINT "case_requirements_case_id_requirement_id_unique" UNIQUE("case_id","requirement_id"),
	CONSTRAINT "case_requirements_kind_check" CHECK ("case_requirements"."kind" in ('review', 'approval', 'submission', 'acknowledgement')),
	CONSTRAINT "case_requirements_enforcement_check" CHECK ("case_requirements"."enforcement" in ('mandatory', 'standard', 'strict')),
	CONSTRAINT "case_requirements_status_check" CHECK ("case_requirements"."status" in ('not_applicable', 'open', 'satisfied', 'waived', 'vetoed', 'withdrawn')),
	CONSTRAINT "case_requirements_origin_check" CHECK ("case_requirements"."origin" in ('definition', 'added', 'condition')),
	CONSTRAINT "case_requirements_no_one_able_check" CHECK (("case_requirements"."no_one_able_since" is null) = ("case_requirements"."no_one_able_cause" is null))
);
--> statement-breakpoint
CREATE TABLE "decisions" (
	"id" uuid PRIMARY KEY NOT NULL,
	"organization_id" uuid NOT NULL,
	"project_id" uuid NOT NULL,
	"case_id" uuid NOT NULL,
	"case_requirement_id" uuid NOT NULL,
	"history_id" uuid NOT NULL,
	"requirement_name_snapshot" text NOT NULL,
	"outcome" text NOT NULL,
	"effect" text NOT NULL,
	"actor_id" uuid NOT NULL,
	"actor_display_name_snapshot" text NOT NULL,
	"authority" text NOT NULL,
	"on_behalf_of_actor_id" uuid,
	"channel" text NOT NULL,
	"rationale" text,
	"evidence_ids" uuid[] DEFAULT '{}'::uuid[] NOT NULL,
	"policy_version_ids" uuid[] DEFAULT '{}'::uuid[] NOT NULL,
	"due_at_snapshot" timestamp with time zone,
	"superseded_by_history_id" uuid,
	"reconfirms_decision_id" uuid,
	"check_run_ids" uuid[] DEFAULT '{}'::uuid[] NOT NULL,
	"asks" jsonb DEFAULT '[]'::jsonb NOT NULL,
	"identification_method" text NOT NULL,
	"identity_provider" text,
	"sign_in_methods" text[],
	"sign_in_context_class" text,
	"signed_in_at" timestamp with time zone,
	"sign_in_factors" text,
	"reauthenticated_at" timestamp with time zone,
	"signature_meaning" text,
	"occurred_at" timestamp with time zone NOT NULL,
	"search_vector" "tsvector" GENERATED ALWAYS AS (to_tsvector('english'::regconfig, requirement_name_snapshot || ' ' || outcome || ' ' || coalesce(rationale, ''))) STORED,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"created_by_actor_id" uuid NOT NULL,
	CONSTRAINT "decisions_organization_id_id_unique" UNIQUE("organization_id","id"),
	CONSTRAINT "decisions_history_id_unique" UNIQUE("history_id"),
	CONSTRAINT "decisions_effect_check" CHECK ("decisions"."effect" in ('satisfies', 'returns', 'rejects', 'vetoes', 'satisfies_with_condition')),
	CONSTRAINT "decisions_asks_check" CHECK (jsonb_typeof("decisions"."asks") = 'array'),
	CONSTRAINT "decisions_identification_method_check" CHECK ("decisions"."identification_method" in ('signed_in', 'email_link', 'email_link_signed_in', 'participant_link', 'participant_link_code', 'chat_connected', 'chat_same_tenant', 'api_token', 'check', 'system', 'agent', 'app')),
	CONSTRAINT "decisions_sign_in_factors_check" CHECK ("decisions"."sign_in_factors" in ('multi', 'single'))
);
--> statement-breakpoint
CREATE TABLE "delegations" (
	"id" uuid PRIMARY KEY NOT NULL,
	"organization_id" uuid NOT NULL,
	"project_id" uuid NOT NULL,
	"from_actor_id" uuid NOT NULL,
	"to_actor_id" uuid NOT NULL,
	"requirement_kinds" text[] NOT NULL,
	"starts_at" timestamp with time zone NOT NULL,
	"ends_at" timestamp with time zone NOT NULL,
	"revoked_at" timestamp with time zone,
	"group_id" uuid,
	"time_zone" text,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"created_by_actor_id" uuid NOT NULL,
	CONSTRAINT "delegations_organization_id_id_unique" UNIQUE("organization_id","id"),
	CONSTRAINT "delegations_requirement_kinds_check" CHECK (cardinality("delegations"."requirement_kinds") > 0 and "delegations"."requirement_kinds" <@ array['review', 'approval', 'submission']::text[]),
	CONSTRAINT "delegations_period_check" CHECK ("delegations"."ends_at" > "delegations"."starts_at" and "delegations"."ends_at" <= "delegations"."starts_at" + interval '5 years'),
	CONSTRAINT "delegations_actors_check" CHECK ("delegations"."from_actor_id" <> "delegations"."to_actor_id"),
	CONSTRAINT "delegations_revoked_check" CHECK ("delegations"."revoked_at" >= "delegations"."created_at"),
	CONSTRAINT "delegations_time_zone_check" CHECK (length("delegations"."time_zone") between 1 and 64)
);
--> statement-breakpoint
CREATE TABLE "evidence" (
	"id" uuid PRIMARY KEY NOT NULL,
	"organization_id" uuid NOT NULL,
	"project_id" uuid NOT NULL,
	"case_id" uuid NOT NULL,
	"case_requirement_id" uuid,
	"kind" text NOT NULL,
	"document_version_id" uuid,
	"document_id" uuid,
	"form_response_id" uuid,
	"role" text,
	"supersedes_evidence_id" uuid,
	"type_source" text,
	"type_check_run_id" uuid,
	"upload_id" uuid,
	"channel" text NOT NULL,
	"history_id" uuid NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"created_by_actor_id" uuid NOT NULL,
	CONSTRAINT "evidence_organization_id_id_unique" UNIQUE("organization_id","id"),
	CONSTRAINT "evidence_kind_check" CHECK ("evidence"."kind" in ('document', 'form_response')),
	CONSTRAINT "evidence_type_source_check" CHECK ("evidence"."type_source" in ('only_type', 'file_name', 'check', 'person')),
	CONSTRAINT "evidence_type_check_run_check" CHECK ("evidence"."type_check_run_id" is null or "evidence"."type_source" = 'check'),
	CONSTRAINT "evidence_payload_check" CHECK (("evidence"."kind" = 'document' and "evidence"."document_version_id" is not null and "evidence"."document_id" is not null and "evidence"."form_response_id" is null) or ("evidence"."kind" = 'form_response' and "evidence"."form_response_id" is not null and "evidence"."document_version_id" is null and "evidence"."document_id" is null))
);
--> statement-breakpoint
CREATE TABLE "case_history" (
	"id" uuid PRIMARY KEY NOT NULL,
	"organization_id" uuid NOT NULL,
	"project_id" uuid NOT NULL,
	"case_id" uuid NOT NULL,
	"process_version_id" uuid NOT NULL,
	"sequence" bigint NOT NULL,
	"command" text NOT NULL,
	"case_requirement_id" uuid,
	"attribute_value_id" uuid,
	"actor_id" uuid NOT NULL,
	"authority" text NOT NULL,
	"on_behalf_of_actor_id" uuid,
	"channel" text NOT NULL,
	"reason" text,
	"enforcement" text,
	"requirement_statuses_before" jsonb NOT NULL,
	"requirement_statuses_after" jsonb NOT NULL,
	"milestones_before" text[] DEFAULT '{}'::text[] NOT NULL,
	"milestones_after" text[] DEFAULT '{}'::text[] NOT NULL,
	"stages_after" text[] NOT NULL,
	"evidence_ids" uuid[] DEFAULT '{}'::uuid[] NOT NULL,
	"policy_version_ids" uuid[] DEFAULT '{}'::uuid[] NOT NULL,
	"xid" text DEFAULT pg_current_xact_id()::text NOT NULL,
	"occurred_at" timestamp with time zone NOT NULL,
	"idempotency_key" text,
	"detail" jsonb DEFAULT '{}'::jsonb NOT NULL,
	"check_run_ids" uuid[] DEFAULT '{}'::uuid[] NOT NULL,
	"check_overrides" jsonb DEFAULT '[]'::jsonb NOT NULL,
	"subject_actor_id" uuid NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"created_by_actor_id" uuid NOT NULL,
	CONSTRAINT "case_history_organization_id_id_unique" UNIQUE("organization_id","id"),
	CONSTRAINT "case_history_case_id_sequence_unique" UNIQUE("case_id","sequence"),
	CONSTRAINT "case_history_command_check" CHECK ("case_history"."command" in ('start_case', 'decide', 'reconfirm', 'add_evidence', 'set_fact', 'reevaluate', 'add_requirement', 'remove_requirement', 'waive_requirement', 'override_veto', 'reassign', 'reopen_requirement', 'close_case', 'reopen_case', 'migrate_case', 'remind')),
	CONSTRAINT "case_history_sequence_check" CHECK ("case_history"."sequence" >= 1),
	CONSTRAINT "case_history_check_overrides_check" CHECK (jsonb_typeof("case_history"."check_overrides") = 'array')
);
--> statement-breakpoint
CREATE TABLE "case_participants" (
	"id" uuid PRIMARY KEY NOT NULL,
	"organization_id" uuid NOT NULL,
	"project_id" uuid NOT NULL,
	"case_id" uuid NOT NULL,
	"actor_id" uuid NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"created_by_actor_id" uuid NOT NULL,
	CONSTRAINT "case_participants_organization_id_id_unique" UNIQUE("organization_id","id"),
	CONSTRAINT "case_participants_case_id_actor_id_unique" UNIQUE("case_id","actor_id")
);
--> statement-breakpoint
CREATE TABLE "cases" (
	"id" uuid PRIMARY KEY NOT NULL,
	"organization_id" uuid NOT NULL,
	"project_id" uuid NOT NULL,
	"process_id" uuid NOT NULL,
	"process_version_id" uuid NOT NULL,
	"record_id" uuid NOT NULL,
	"intake_form_response_id" uuid,
	"number" integer NOT NULL,
	"title" text NOT NULL,
	"version" bigint DEFAULT 0 NOT NULL,
	"final_state" text,
	"started_at" timestamp with time zone NOT NULL,
	"ended_at" timestamp with time zone,
	"calendar" jsonb,
	"stage_ids" text[] DEFAULT '{}'::text[] NOT NULL,
	"external_source" text,
	"external_id" text,
	"external_url" text,
	"external_app" text,
	"requested_for_actor_id" uuid,
	"search_vector" "tsvector" GENERATED ALWAYS AS (to_tsvector('english'::regconfig, title)) STORED,
	"mailbox_token" text DEFAULT substr(md5(gen_random_uuid()::text), 1, 16) NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	"created_by_actor_id" uuid NOT NULL,
	CONSTRAINT "cases_organization_id_id_unique" UNIQUE("organization_id","id"),
	CONSTRAINT "cases_project_id_number_unique" UNIQUE("project_id","number"),
	CONSTRAINT "cases_final_state_check" CHECK ("cases"."final_state" in ('approved', 'closed', 'rejected')),
	CONSTRAINT "cases_ended_check" CHECK (("cases"."final_state" is null) = ("cases"."ended_at" is null)),
	CONSTRAINT "cases_external_ref_check" CHECK (("cases"."external_source" is null) = ("cases"."external_id" is null) and ("cases"."external_source" is not null or ("cases"."external_url" is null and "cases"."external_app" is null)))
);
--> statement-breakpoint
CREATE TABLE "chat_cards" (
	"id" uuid PRIMARY KEY NOT NULL,
	"organization_id" uuid NOT NULL,
	"project_id" uuid NOT NULL,
	"case_id" uuid NOT NULL,
	"assignment_id" uuid NOT NULL,
	"actor_id" uuid NOT NULL,
	"chat_identity_id" uuid NOT NULL,
	"platform" text NOT NULL,
	"state" text NOT NULL,
	"line" text,
	"shown_version" bigint NOT NULL,
	"evidence_ids" uuid[] DEFAULT '{}'::uuid[] NOT NULL,
	"service_url" text,
	"conversation_id" text,
	"message_id" text,
	"revision" integer DEFAULT 1 NOT NULL,
	"rendered_revision" integer DEFAULT 0 NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	"created_by_actor_id" uuid NOT NULL,
	CONSTRAINT "chat_cards_organization_id_id_unique" UNIQUE("organization_id","id"),
	CONSTRAINT "chat_cards_assignment_id_actor_id_platform_unique" UNIQUE("assignment_id","actor_id","platform"),
	CONSTRAINT "chat_cards_platform_check" CHECK ("chat_cards"."platform" in ('teams', 'slack')),
	CONSTRAINT "chat_cards_state_check" CHECK ("chat_cards"."state" in ('open', 'recording', 'decided', 'refused', 'failed', 'closed')),
	CONSTRAINT "chat_cards_message_check" CHECK ("chat_cards"."message_id" is null or "chat_cards"."conversation_id" is not null)
);
--> statement-breakpoint
CREATE TABLE "chat_identities" (
	"id" uuid PRIMARY KEY NOT NULL,
	"organization_id" uuid NOT NULL,
	"actor_id" uuid NOT NULL,
	"platform" text NOT NULL,
	"tenant_id" text NOT NULL,
	"user_id" text NOT NULL,
	"app_user_id" text,
	"display_name" text,
	"basis" text NOT NULL,
	"service_url" text,
	"conversation_id" text,
	"connect_nonce" text,
	"revoked_at" timestamp with time zone,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	"created_by_actor_id" uuid NOT NULL,
	CONSTRAINT "chat_identities_organization_id_id_unique" UNIQUE("organization_id","id"),
	CONSTRAINT "chat_identities_connect_nonce_unique" UNIQUE("connect_nonce"),
	CONSTRAINT "chat_identities_platform_check" CHECK ("chat_identities"."platform" in ('teams', 'slack')),
	CONSTRAINT "chat_identities_basis_check" CHECK ("chat_identities"."basis" in ('connected', 'entra_same_tenant')),
	CONSTRAINT "chat_identities_conversation_check" CHECK (("chat_identities"."service_url" is null) = ("chat_identities"."conversation_id" is null))
);
--> statement-breakpoint
CREATE TABLE "chat_interactions" (
	"id" uuid PRIMARY KEY NOT NULL,
	"organization_id" uuid NOT NULL,
	"project_id" uuid NOT NULL,
	"case_id" uuid NOT NULL,
	"chat_card_id" uuid NOT NULL,
	"platform" text NOT NULL,
	"interaction_id" text NOT NULL,
	"actor_id" uuid NOT NULL,
	"outcome" text NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"created_by_actor_id" uuid NOT NULL,
	CONSTRAINT "chat_interactions_organization_id_id_unique" UNIQUE("organization_id","id"),
	CONSTRAINT "chat_interactions_interaction_unique" UNIQUE("organization_id","platform","interaction_id"),
	CONSTRAINT "chat_interactions_platform_check" CHECK ("chat_interactions"."platform" in ('teams', 'slack'))
);
--> statement-breakpoint
CREATE TABLE "chat_workspaces" (
	"id" uuid PRIMARY KEY NOT NULL,
	"organization_id" uuid NOT NULL,
	"platform" text NOT NULL,
	"tenant_id" text NOT NULL,
	"team_id" text,
	"enterprise_id" text,
	"name" text NOT NULL,
	"scopes" text[] NOT NULL,
	"token_sealed" text,
	"state_nonce" text,
	"revoked_at" timestamp with time zone,
	"revoked_by_actor_id" uuid,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	"created_by_actor_id" uuid NOT NULL,
	CONSTRAINT "chat_workspaces_organization_id_id_unique" UNIQUE("organization_id","id"),
	CONSTRAINT "chat_workspaces_state_nonce_unique" UNIQUE("state_nonce"),
	CONSTRAINT "chat_workspaces_platform_check" CHECK ("chat_workspaces"."platform" in ('teams', 'slack')),
	CONSTRAINT "chat_workspaces_token_check" CHECK ("chat_workspaces"."revoked_at" is not null or "chat_workspaces"."token_sealed" is not null),
	CONSTRAINT "chat_workspaces_revoked_by_check" CHECK ("chat_workspaces"."revoked_by_actor_id" is null or "chat_workspaces"."revoked_at" is not null)
);
--> statement-breakpoint
CREATE TABLE "check_run_allowances" (
	"id" uuid PRIMARY KEY NOT NULL,
	"organization_id" uuid NOT NULL,
	"actor_id" uuid NOT NULL,
	"kind" text NOT NULL,
	"tokens" double precision NOT NULL,
	"refilled_at" timestamp with time zone NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"created_by_actor_id" uuid NOT NULL,
	CONSTRAINT "check_run_allowances_organization_id_id_unique" UNIQUE("organization_id","id"),
	CONSTRAINT "check_run_allowances_organization_id_actor_id_kind_unique" UNIQUE("organization_id","actor_id","kind"),
	CONSTRAINT "check_run_allowances_kind_check" CHECK ("check_run_allowances"."kind" in ('filling', 'return')),
	CONSTRAINT "check_run_allowances_owner_check" CHECK ("check_run_allowances"."actor_id" = "check_run_allowances"."created_by_actor_id"),
	CONSTRAINT "check_run_allowances_tokens_check" CHECK ("check_run_allowances"."tokens" >= 0)
);
--> statement-breakpoint
CREATE TABLE "check_runs" (
	"id" uuid PRIMARY KEY NOT NULL,
	"organization_id" uuid NOT NULL,
	"project_id" uuid NOT NULL,
	"process_id" uuid NOT NULL,
	"process_version_id" uuid NOT NULL,
	"check_id" text NOT NULL,
	"check_snapshot" jsonb NOT NULL,
	"attached_to" text NOT NULL,
	"moment" text NOT NULL,
	"case_id" uuid,
	"case_requirement_id" uuid,
	"decision_id" uuid,
	"ask_id" text,
	"inputs" jsonb NOT NULL,
	"input_hash" text NOT NULL,
	"questions" jsonb NOT NULL,
	"answers" jsonb,
	"result" text NOT NULL,
	"unavailable_reason" text,
	"confidence" double precision,
	"compared" jsonb,
	"steering_suspected" boolean DEFAULT false NOT NULL,
	"setting_authored" text NOT NULL,
	"setting_in_force" text NOT NULL,
	"threshold" double precision NOT NULL,
	"sampled" boolean DEFAULT false NOT NULL,
	"adapter" text NOT NULL,
	"model_name" text,
	"model_version" text,
	"input_units" integer,
	"output_units" integer,
	"latency_ms" integer,
	"channel" text NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"created_by_actor_id" uuid NOT NULL,
	CONSTRAINT "check_runs_organization_id_id_unique" UNIQUE("organization_id","id"),
	CONSTRAINT "check_runs_attached_to_check" CHECK ("check_runs"."attached_to" in ('form', 'document_type', 'requirement', 'return_ask')),
	CONSTRAINT "check_runs_moment_check" CHECK ("check_runs"."moment" in ('filling', 'upload', 'submit', 'return', 'decide')),
	CONSTRAINT "check_runs_result_check" CHECK ("check_runs"."result" in ('clear', 'concern', 'unsure', 'unavailable')),
	CONSTRAINT "check_runs_unavailable_reason_check" CHECK ("check_runs"."unavailable_reason" in ('timeout', 'model_error', 'no_text', 'input_missing', 'unsupported', 'refused')),
	CONSTRAINT "check_runs_setting_authored_check" CHECK ("check_runs"."setting_authored" in ('advise', 'require', 'decide')),
	CONSTRAINT "check_runs_setting_in_force_check" CHECK ("check_runs"."setting_in_force" in ('advise', 'require', 'decide')),
	CONSTRAINT "check_runs_input_hash_check" CHECK ("check_runs"."input_hash" ~ '^[0-9a-f]{64}$'),
	CONSTRAINT "check_runs_requirement_case_check" CHECK ("check_runs"."case_requirement_id" is null or "check_runs"."case_id" is not null),
	CONSTRAINT "check_runs_ask_check" CHECK (("check_runs"."decision_id" is null and "check_runs"."ask_id" is null) or "check_runs"."attached_to" = 'return_ask'),
	CONSTRAINT "check_runs_unavailable_check" CHECK (("check_runs"."result" = 'unavailable') = ("check_runs"."unavailable_reason" is not null)),
	CONSTRAINT "check_runs_confidence_check" CHECK ("check_runs"."confidence" between 0 and 1),
	CONSTRAINT "check_runs_threshold_check" CHECK ("check_runs"."threshold" between 0 and 1),
	CONSTRAINT "check_runs_counts_check" CHECK ("check_runs"."input_units" >= 0 and "check_runs"."output_units" >= 0 and "check_runs"."latency_ms" >= 0)
);
--> statement-breakpoint
CREATE TABLE "access_codes" (
	"id" uuid PRIMARY KEY NOT NULL,
	"organization_id" uuid NOT NULL,
	"project_id" uuid NOT NULL,
	"case_id" uuid NOT NULL,
	"actor_id" uuid NOT NULL,
	"code_hash" text NOT NULL,
	"failed_attempts" integer DEFAULT 0 NOT NULL,
	"locked_at" timestamp with time zone,
	"replaced_at" timestamp with time zone,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"created_by_actor_id" uuid NOT NULL,
	CONSTRAINT "access_codes_organization_id_id_unique" UNIQUE("organization_id","id"),
	CONSTRAINT "access_codes_attempts_check" CHECK ("access_codes"."failed_attempts" >= 0)
);
--> statement-breakpoint
CREATE TABLE "audit_events" (
	"id" uuid PRIMARY KEY NOT NULL,
	"organization_id" uuid NOT NULL,
	"kind" text NOT NULL,
	"actor_id" uuid,
	"channel" text NOT NULL,
	"subject_kind" text,
	"subject_id" uuid,
	"affected_actor_id" uuid,
	"detail" jsonb DEFAULT '{}'::jsonb NOT NULL,
	"occurred_at" timestamp with time zone NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"created_by_actor_id" uuid NOT NULL,
	CONSTRAINT "audit_events_organization_id_id_unique" UNIQUE("organization_id","id")
);
--> statement-breakpoint
CREATE TABLE "case_follows" (
	"id" uuid PRIMARY KEY NOT NULL,
	"organization_id" uuid NOT NULL,
	"project_id" uuid NOT NULL,
	"case_id" uuid NOT NULL,
	"actor_id" uuid NOT NULL,
	"following" boolean NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	"created_by_actor_id" uuid NOT NULL,
	CONSTRAINT "case_follows_organization_id_id_unique" UNIQUE("organization_id","id"),
	CONSTRAINT "case_follows_case_id_actor_id_unique" UNIQUE("case_id","actor_id")
);
--> statement-breakpoint
CREATE TABLE "case_reads" (
	"id" uuid PRIMARY KEY NOT NULL,
	"organization_id" uuid NOT NULL,
	"project_id" uuid NOT NULL,
	"case_id" uuid NOT NULL,
	"actor_id" uuid NOT NULL,
	"read_through" timestamp with time zone NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	"created_by_actor_id" uuid NOT NULL,
	CONSTRAINT "case_reads_organization_id_id_unique" UNIQUE("organization_id","id"),
	CONSTRAINT "case_reads_case_id_actor_id_unique" UNIQUE("case_id","actor_id")
);
--> statement-breakpoint
CREATE TABLE "case_reminders" (
	"id" uuid PRIMARY KEY NOT NULL,
	"organization_id" uuid NOT NULL,
	"project_id" uuid NOT NULL,
	"case_id" uuid NOT NULL,
	"actor_id" uuid NOT NULL,
	"remind_at" timestamp with time zone NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	"created_by_actor_id" uuid NOT NULL,
	CONSTRAINT "case_reminders_organization_id_id_unique" UNIQUE("organization_id","id"),
	CONSTRAINT "case_reminders_case_id_actor_id_unique" UNIQUE("case_id","actor_id")
);
--> statement-breakpoint
CREATE TABLE "comment_resolutions" (
	"id" uuid PRIMARY KEY NOT NULL,
	"organization_id" uuid NOT NULL,
	"project_id" uuid,
	"case_id" uuid,
	"record_id" uuid,
	"comment_id" uuid NOT NULL,
	"resolved" boolean NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"created_by_actor_id" uuid NOT NULL,
	CONSTRAINT "comment_resolutions_organization_id_id_unique" UNIQUE("organization_id","id"),
	CONSTRAINT "comment_resolutions_subject_check" CHECK (("comment_resolutions"."case_id" is not null) <> ("comment_resolutions"."record_id" is not null))
);
--> statement-breakpoint
CREATE TABLE "comment_versions" (
	"id" uuid PRIMARY KEY NOT NULL,
	"organization_id" uuid NOT NULL,
	"project_id" uuid,
	"case_id" uuid,
	"record_id" uuid,
	"comment_id" uuid NOT NULL,
	"body" text NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"created_by_actor_id" uuid NOT NULL,
	CONSTRAINT "comment_versions_organization_id_id_unique" UNIQUE("organization_id","id"),
	CONSTRAINT "comment_versions_subject_check" CHECK (("comment_versions"."case_id" is not null) <> ("comment_versions"."record_id" is not null))
);
--> statement-breakpoint
CREATE TABLE "comments" (
	"id" uuid PRIMARY KEY NOT NULL,
	"organization_id" uuid NOT NULL,
	"project_id" uuid,
	"case_id" uuid,
	"record_id" uuid,
	"parent_comment_id" uuid,
	"author_actor_id" uuid NOT NULL,
	"channel" text NOT NULL,
	"deleted_at" timestamp with time zone,
	"deleted_by_actor_id" uuid,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"created_by_actor_id" uuid NOT NULL,
	CONSTRAINT "comments_organization_id_id_unique" UNIQUE("organization_id","id"),
	CONSTRAINT "comments_subject_check" CHECK (("comments"."case_id" is not null) <> ("comments"."record_id" is not null)),
	CONSTRAINT "comments_deleted_check" CHECK (("comments"."deleted_at" is null) = ("comments"."deleted_by_actor_id" is null))
);
--> statement-breakpoint
CREATE TABLE "delivery_failures" (
	"id" uuid PRIMARY KEY NOT NULL,
	"organization_id" uuid NOT NULL,
	"project_id" uuid NOT NULL,
	"case_id" uuid NOT NULL,
	"assignment_id" uuid NOT NULL,
	"notification_id" uuid,
	"magic_link_id" uuid,
	"actor_id" uuid NOT NULL,
	"failure" text NOT NULL,
	"permanent" boolean NOT NULL,
	"raised_requirement_id" text,
	"said" text DEFAULT '' NOT NULL,
	"occurred_at" timestamp with time zone NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"created_by_actor_id" uuid NOT NULL,
	CONSTRAINT "delivery_failures_organization_id_id_unique" UNIQUE("organization_id","id"),
	CONSTRAINT "delivery_failures_failure_check" CHECK ("delivery_failures"."failure" in ('bounced', 'blocked', 'complained', 'unopened')),
	CONSTRAINT "delivery_failures_subject_check" CHECK (("delivery_failures"."failure" = 'unopened') = ("delivery_failures"."notification_id" is null)),
	CONSTRAINT "delivery_failures_said_check" CHECK (length("delivery_failures"."said") <= 500),
	CONSTRAINT "delivery_failures_unopened_check" CHECK ("delivery_failures"."failure" <> 'unopened' or not "delivery_failures"."permanent")
);
--> statement-breakpoint
CREATE TABLE "email_addresses" (
	"id" uuid PRIMARY KEY NOT NULL,
	"organization_id" uuid NOT NULL,
	"address" text NOT NULL,
	"state" text NOT NULL,
	"failed_at" timestamp with time zone NOT NULL,
	"permanent" boolean NOT NULL,
	"transient_failures" integer DEFAULT 0 NOT NULL,
	"notification_id" uuid,
	"cleared_at" timestamp with time zone,
	"cleared_by_actor_id" uuid,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	"created_by_actor_id" uuid NOT NULL,
	CONSTRAINT "email_addresses_organization_id_id_unique" UNIQUE("organization_id","id"),
	CONSTRAINT "email_addresses_address_unique" UNIQUE("organization_id","address"),
	CONSTRAINT "email_addresses_state_check" CHECK ("email_addresses"."state" in ('bounced', 'blocked', 'complained')),
	CONSTRAINT "email_addresses_address_check" CHECK ("email_addresses"."address" = lower("email_addresses"."address") and length("email_addresses"."address") <= 320),
	CONSTRAINT "email_addresses_transient_check" CHECK ("email_addresses"."transient_failures" >= 0),
	CONSTRAINT "email_addresses_cleared_check" CHECK (("email_addresses"."cleared_at" is null) = ("email_addresses"."cleared_by_actor_id" is null))
);
--> statement-breakpoint
CREATE TABLE "events" (
	"id" uuid PRIMARY KEY NOT NULL,
	"organization_id" uuid NOT NULL,
	"sequence" bigint GENERATED ALWAYS AS IDENTITY (sequence name "events_sequence_seq" INCREMENT BY 1 MINVALUE 1 MAXVALUE 9223372036854775807 START WITH 1 CACHE 1),
	"project_id" uuid,
	"type" text NOT NULL,
	"subject_id" uuid NOT NULL,
	"case_id" uuid,
	"payload" jsonb NOT NULL,
	"occurred_at" timestamp with time zone NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"created_by_actor_id" uuid NOT NULL,
	CONSTRAINT "events_organization_id_id_unique" UNIQUE("organization_id","id"),
	CONSTRAINT "events_case_check" CHECK (split_part("events"."type", '.', 1) not in ('case', 'assignment', 'evidence') or "events"."case_id" is not null)
);
--> statement-breakpoint
CREATE TABLE "idempotency_keys" (
	"id" uuid PRIMARY KEY NOT NULL,
	"organization_id" uuid NOT NULL,
	"actor_id" uuid NOT NULL,
	"key" text NOT NULL,
	"operation" text NOT NULL,
	"request_hash" text NOT NULL,
	"state" text DEFAULT 'in_flight' NOT NULL,
	"status" integer,
	"response" jsonb,
	"sync_id" bigint,
	"started_at" timestamp with time zone NOT NULL,
	"expires_at" timestamp with time zone NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"created_by_actor_id" uuid NOT NULL,
	CONSTRAINT "idempotency_keys_organization_id_id_unique" UNIQUE("organization_id","id"),
	CONSTRAINT "idempotency_keys_organization_id_actor_id_key_unique" UNIQUE("organization_id","actor_id","key"),
	CONSTRAINT "idempotency_keys_request_hash_check" CHECK ("idempotency_keys"."request_hash" ~ '^[0-9a-f]{64}$'),
	CONSTRAINT "idempotency_keys_state_check" CHECK ("idempotency_keys"."state" in ('in_flight', 'completed')),
	CONSTRAINT "idempotency_keys_key_check" CHECK (length("idempotency_keys"."key") between 1 and 255),
	CONSTRAINT "idempotency_keys_completed_check" CHECK (("idempotency_keys"."state" = 'completed') = ("idempotency_keys"."status" is not null and "idempotency_keys"."response" is not null))
);
--> statement-breakpoint
CREATE TABLE "inbox_states" (
	"id" uuid PRIMARY KEY NOT NULL,
	"organization_id" uuid NOT NULL,
	"project_id" uuid,
	"case_id" uuid,
	"actor_id" uuid NOT NULL,
	"group_key" text NOT NULL,
	"read_through" timestamp with time zone,
	"done_through" timestamp with time zone,
	"snoozed_until" timestamp with time zone,
	"snoozed_at" timestamp with time zone,
	"unsnoozed_at" timestamp with time zone,
	"marked_unread_at" timestamp with time zone,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	"created_by_actor_id" uuid NOT NULL,
	CONSTRAINT "inbox_states_organization_id_id_unique" UNIQUE("organization_id","id"),
	CONSTRAINT "inbox_states_organization_id_actor_id_group_key_unique" UNIQUE("organization_id","actor_id","group_key"),
	CONSTRAINT "inbox_states_group_key_check" CHECK ("inbox_states"."group_key" ~ '^(case|notice|reminders):[0-9a-f-]{36}$'),
	CONSTRAINT "inbox_states_case_check" CHECK (("inbox_states"."case_id" is null and "inbox_states"."group_key" not like 'case:%') or "inbox_states"."group_key" is not distinct from 'case:' || "inbox_states"."case_id"::text),
	CONSTRAINT "inbox_states_snooze_check" CHECK (("inbox_states"."snoozed_until" is null) = ("inbox_states"."snoozed_at" is null))
);
--> statement-breakpoint
CREATE TABLE "jobs" (
	"id" uuid PRIMARY KEY NOT NULL,
	"organization_id" uuid NOT NULL,
	"kind" text NOT NULL,
	"payload" jsonb NOT NULL,
	"key" text,
	"run_at" timestamp with time zone NOT NULL,
	"priority" smallint DEFAULT 0 NOT NULL,
	"locked_at" timestamp with time zone,
	"locked_by" text,
	"attempts" integer DEFAULT 0 NOT NULL,
	"last_error" text,
	"completed_at" timestamp with time zone,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	"created_by_actor_id" uuid NOT NULL,
	CONSTRAINT "jobs_organization_id_id_unique" UNIQUE("organization_id","id"),
	CONSTRAINT "jobs_key_check" CHECK ("jobs"."key" is null or length("jobs"."key") between 1 and 512)
);
--> statement-breakpoint
CREATE TABLE "magic_links" (
	"id" uuid PRIMARY KEY NOT NULL,
	"organization_id" uuid NOT NULL,
	"project_id" uuid NOT NULL,
	"token_hash" text NOT NULL,
	"actor_id" uuid NOT NULL,
	"assignment_id" uuid NOT NULL,
	"expires_at" timestamp with time zone NOT NULL,
	"used_at" timestamp with time zone,
	"opened_at" timestamp with time zone,
	"revoked_at" timestamp with time zone,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	"created_by_actor_id" uuid NOT NULL,
	CONSTRAINT "magic_links_organization_id_id_unique" UNIQUE("organization_id","id"),
	CONSTRAINT "magic_links_token_hash_unique" UNIQUE("token_hash"),
	CONSTRAINT "magic_links_token_hash_check" CHECK ("magic_links"."token_hash" ~ '^[0-9a-f]{64}$')
);
--> statement-breakpoint
CREATE TABLE "notification_preferences" (
	"id" uuid PRIMARY KEY NOT NULL,
	"organization_id" uuid NOT NULL,
	"actor_id" uuid NOT NULL,
	"kind" text NOT NULL,
	"mode" text NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	"created_by_actor_id" uuid NOT NULL,
	CONSTRAINT "notification_preferences_organization_id_id_unique" UNIQUE("organization_id","id"),
	CONSTRAINT "notification_preferences_organization_id_actor_id_kind_unique" UNIQUE("organization_id","actor_id","kind"),
	CONSTRAINT "notification_preferences_kind_check" CHECK ("notification_preferences"."kind" in ('mentioned', 'replied', 'decided', 'commented', 'checks_ceiling_raised', 'view_matched')),
	CONSTRAINT "notification_preferences_mode_check" CHECK ("notification_preferences"."mode" in ('immediate', 'daily', 'off'))
);
--> statement-breakpoint
CREATE TABLE "notifications" (
	"id" uuid PRIMARY KEY NOT NULL,
	"organization_id" uuid NOT NULL,
	"project_id" uuid,
	"case_id" uuid,
	"assignment_id" uuid,
	"actor_id" uuid NOT NULL,
	"kind" text NOT NULL,
	"key" text NOT NULL,
	"send_after" timestamp with time zone NOT NULL,
	"sent_at" timestamp with time zone,
	"dropped_at" timestamp with time zone,
	"drop_reason" text,
	"provider_message_id" text,
	"sealed_message" text,
	"subject" text,
	"held" boolean DEFAULT false NOT NULL,
	"detail" jsonb DEFAULT '{}'::jsonb NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	"created_by_actor_id" uuid NOT NULL,
	CONSTRAINT "notifications_organization_id_id_unique" UNIQUE("organization_id","id"),
	CONSTRAINT "notifications_organization_id_key_unique" UNIQUE("organization_id","key"),
	CONSTRAINT "notifications_kind_check" CHECK ("notifications"."kind" in ('assigned', 'reassigned', 'returned', 'overdue', 'resent', 'job_failed', 'invited', 'mentioned', 'replied', 'checks_ceiling_raised', 'digest', 'decided', 'commented', 'reminder', 'due_soon', 'meeting_invited', 'view_matched', 'no_one_able', 'export_ready', 'import_done', 'self_reminder', 'received', 'accepted', 'delegated', 'delegation_ended')),
	CONSTRAINT "notifications_drop_reason_check" CHECK ("notifications"."drop_reason" in ('closed', 'not_eligible', 'no_email', 'case_ended', 'comment_deleted', 'not_mentioned', 'read', 'preference', 'digested', 'external_off', 'undeliverable', 'address_suppressed', 'access_code_unset', 'inbox_only', 'withdrawn')),
	CONSTRAINT "notifications_key_check" CHECK (length("notifications"."key") between 1 and 512),
	CONSTRAINT "notifications_delivery_check" CHECK ("notifications"."sent_at" is null or "notifications"."dropped_at" is null),
	CONSTRAINT "notifications_drop_check" CHECK (("notifications"."dropped_at" is null) = ("notifications"."drop_reason" is null)),
	CONSTRAINT "notifications_provider_check" CHECK ("notifications"."provider_message_id" is null or "notifications"."sent_at" is not null),
	CONSTRAINT "notifications_sealed_check" CHECK ("notifications"."sealed_message" is null or ("notifications"."sent_at" is null and "notifications"."dropped_at" is null)),
	CONSTRAINT "notifications_subject_check" CHECK (("notifications"."kind" in ('job_failed', 'invited', 'mentioned', 'replied', 'checks_ceiling_raised', 'digest', 'decided', 'commented', 'view_matched', 'meeting_invited', 'no_one_able', 'export_ready', 'import_done', 'self_reminder', 'delegated', 'delegation_ended')) = ("notifications"."assignment_id" is null)),
	CONSTRAINT "notifications_held_check" CHECK (not "notifications"."held" or "notifications"."kind" in ('mentioned', 'replied', 'decided', 'commented', 'checks_ceiling_raised', 'view_matched')),
	CONSTRAINT "notifications_comment_check" CHECK (not "notifications"."kind" in ('mentioned', 'replied', 'decided', 'commented') or "notifications"."case_id" is not null),
	CONSTRAINT "notifications_case_check" CHECK ("notifications"."assignment_id" is null or "notifications"."case_id" is not null)
);
--> statement-breakpoint
CREATE TABLE "sessions" (
	"id" uuid PRIMARY KEY NOT NULL,
	"organization_id" uuid NOT NULL,
	"actor_id" uuid NOT NULL,
	"token_hash" text NOT NULL,
	"id_token_encrypted" text,
	"sign_in_methods" text[],
	"sign_in_context_class" text,
	"signed_in_at" timestamp with time zone,
	"last_seen_at" timestamp with time zone NOT NULL,
	"expires_at" timestamp with time zone NOT NULL,
	"revoked_at" timestamp with time zone,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	"created_by_actor_id" uuid NOT NULL,
	CONSTRAINT "sessions_organization_id_id_unique" UNIQUE("organization_id","id"),
	CONSTRAINT "sessions_token_hash_unique" UNIQUE("token_hash"),
	CONSTRAINT "sessions_token_hash_check" CHECK ("sessions"."token_hash" ~ '^[0-9a-f]{64}$')
);
--> statement-breakpoint
CREATE TABLE "unsent_texts" (
	"id" uuid PRIMARY KEY NOT NULL,
	"organization_id" uuid NOT NULL,
	"actor_id" uuid NOT NULL,
	"project_id" uuid,
	"case_id" uuid,
	"record_id" uuid,
	"process_id" uuid,
	"form_id" uuid,
	"policy_id" uuid,
	"object_id" uuid,
	"place" text NOT NULL,
	"body" text NOT NULL,
	"client_at" timestamp with time zone NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	"created_by_actor_id" uuid NOT NULL,
	CONSTRAINT "unsent_texts_organization_id_id_unique" UNIQUE("organization_id","id"),
	CONSTRAINT "unsent_texts_place_unique" UNIQUE NULLS NOT DISTINCT("organization_id","actor_id","case_id","record_id","process_id","form_id","policy_id","object_id","place"),
	CONSTRAINT "unsent_texts_subject_check" CHECK (num_nonnulls("unsent_texts"."case_id", "unsent_texts"."record_id", "unsent_texts"."process_id", "unsent_texts"."form_id", "unsent_texts"."policy_id", "unsent_texts"."object_id") = 1),
	CONSTRAINT "unsent_texts_place_check" CHECK ((("unsent_texts"."case_id" is not null or "unsent_texts"."record_id" is not null) and "unsent_texts"."place" ~ '^(comment|reply:[0-9a-f-]{36}|reason:[A-Za-z0-9_-]{1,100}|asks:[A-Za-z0-9_-]{1,100})$') or ("unsent_texts"."process_id" is not null and "unsent_texts"."place" in ('intake', 'version')) or (("unsent_texts"."form_id" is not null or "unsent_texts"."policy_id" is not null) and "unsent_texts"."place" = 'version') or ("unsent_texts"."object_id" is not null and "unsent_texts"."place" = 'new')),
	CONSTRAINT "unsent_texts_body_check" CHECK (length("unsent_texts"."body") between 0 and 20000 or ("unsent_texts"."place" = 'version' and length("unsent_texts"."body") <= 200000))
);
--> statement-breakpoint
CREATE TABLE "view_favorites" (
	"id" uuid PRIMARY KEY NOT NULL,
	"organization_id" uuid NOT NULL,
	"project_id" uuid NOT NULL,
	"actor_id" uuid NOT NULL,
	"view_id" uuid NOT NULL,
	"position" integer DEFAULT 0 NOT NULL,
	"folder" text,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	"created_by_actor_id" uuid NOT NULL,
	CONSTRAINT "view_favorites_organization_id_id_unique" UNIQUE("organization_id","id"),
	CONSTRAINT "view_favorites_reader_view_unique" UNIQUE("organization_id","actor_id","view_id"),
	CONSTRAINT "view_favorites_folder_check" CHECK ("view_favorites"."folder" is null or length("view_favorites"."folder") between 1 and 60)
);
--> statement-breakpoint
CREATE TABLE "view_preferences" (
	"id" uuid PRIMARY KEY NOT NULL,
	"organization_id" uuid NOT NULL,
	"project_id" uuid NOT NULL,
	"actor_id" uuid NOT NULL,
	"view_key" text NOT NULL,
	"display" jsonb DEFAULT '{}'::jsonb NOT NULL,
	"filter" jsonb,
	"insight" jsonb,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	"created_by_actor_id" uuid NOT NULL,
	CONSTRAINT "view_preferences_organization_id_id_unique" UNIQUE("organization_id","id"),
	CONSTRAINT "view_preferences_reader_list_unique" UNIQUE("organization_id","actor_id","project_id","view_key"),
	CONSTRAINT "view_preferences_view_key_check" CHECK ("view_preferences"."view_key" ~ '^(view:[0-9a-f-]{36}|builtin:[a-z_-]{1,40}|records:[0-9a-f-]{36})$')
);
--> statement-breakpoint
CREATE TABLE "view_subscriptions" (
	"id" uuid PRIMARY KEY NOT NULL,
	"organization_id" uuid NOT NULL,
	"project_id" uuid NOT NULL,
	"actor_id" uuid NOT NULL,
	"view_id" uuid NOT NULL,
	"status_changes" boolean DEFAULT false NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	"created_by_actor_id" uuid NOT NULL,
	CONSTRAINT "view_subscriptions_organization_id_id_unique" UNIQUE("organization_id","id"),
	CONSTRAINT "view_subscriptions_reader_view_unique" UNIQUE("organization_id","actor_id","view_id")
);
--> statement-breakpoint
CREATE TABLE "view_tabs" (
	"id" uuid PRIMARY KEY NOT NULL,
	"organization_id" uuid NOT NULL,
	"project_id" uuid NOT NULL,
	"view_id" uuid NOT NULL,
	"source" text NOT NULL,
	"process_id" uuid,
	"record_id" uuid,
	"position" integer DEFAULT 0 NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	"created_by_actor_id" uuid NOT NULL,
	CONSTRAINT "view_tabs_organization_id_id_unique" UNIQUE("organization_id","id"),
	CONSTRAINT "view_tabs_source_check" CHECK ("view_tabs"."source" in ('process', 'record')),
	CONSTRAINT "view_tabs_page_check" CHECK (("view_tabs"."source" = 'process' and "view_tabs"."process_id" is not null and "view_tabs"."record_id" is null) or ("view_tabs"."source" = 'record' and "view_tabs"."record_id" is not null and "view_tabs"."process_id" is null))
);
--> statement-breakpoint
CREATE TABLE "views" (
	"id" uuid PRIMARY KEY NOT NULL,
	"organization_id" uuid NOT NULL,
	"project_id" uuid,
	"name" text NOT NULL,
	"target" text NOT NULL,
	"process_id" uuid,
	"object_id" uuid,
	"definition" jsonb NOT NULL,
	"definition_schema_version" integer NOT NULL,
	"owner_actor_id" uuid NOT NULL,
	"is_shared" boolean DEFAULT false NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	"created_by_actor_id" uuid NOT NULL,
	CONSTRAINT "views_organization_id_id_unique" UNIQUE("organization_id","id"),
	CONSTRAINT "views_target_check" CHECK ("views"."target" in ('cases', 'records', 'audit_events')),
	CONSTRAINT "views_subject_check" CHECK (("views"."target" = 'cases' and "views"."object_id" is null) or ("views"."target" = 'records' and "views"."object_id" is not null and "views"."process_id" is null) or ("views"."target" = 'audit_events' and "views"."process_id" is null and "views"."object_id" is null)),
	CONSTRAINT "views_project_check" CHECK (("views"."target" = 'audit_events') = ("views"."project_id" is null))
);
--> statement-breakpoint
CREATE TABLE "account_connections" (
	"id" uuid PRIMARY KEY NOT NULL,
	"organization_id" uuid NOT NULL,
	"actor_id" uuid NOT NULL,
	"provider" text NOT NULL,
	"purpose" text NOT NULL,
	"account" text NOT NULL,
	"token_sealed" text,
	"scopes" text[] NOT NULL,
	"state_nonce" text NOT NULL,
	"subject" text,
	"tenant_id" text,
	"revoked_at" timestamp with time zone,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	"created_by_actor_id" uuid NOT NULL,
	CONSTRAINT "account_connections_organization_id_id_unique" UNIQUE("organization_id","id"),
	CONSTRAINT "account_connections_state_nonce_unique" UNIQUE("state_nonce"),
	CONSTRAINT "account_connections_provider_check" CHECK ("account_connections"."provider" in ('microsoft', 'google')),
	CONSTRAINT "account_connections_purpose_check" CHECK ("account_connections"."purpose" in ('calendar', 'context')),
	CONSTRAINT "account_connections_owner_check" CHECK ("account_connections"."actor_id" = "account_connections"."created_by_actor_id"),
	CONSTRAINT "account_connections_token_check" CHECK (("account_connections"."revoked_at" is null) = ("account_connections"."token_sealed" is not null)),
	CONSTRAINT "account_connections_account_length_check" CHECK (length("account_connections"."account") between 1 and 320)
);
--> statement-breakpoint
CREATE TABLE "context_items" (
	"id" uuid PRIMARY KEY NOT NULL,
	"organization_id" uuid NOT NULL,
	"project_id" uuid NOT NULL,
	"source" text NOT NULL,
	"kind" text NOT NULL,
	"external_id" text NOT NULL,
	"url" text,
	"title" text NOT NULL,
	"excerpt" text,
	"body" text,
	"content_hash" text NOT NULL,
	"author_actor_id" uuid,
	"author_name" text NOT NULL,
	"author_address" text,
	"author_party_id" uuid,
	"occurred_at" timestamp with time zone NOT NULL,
	"outside" boolean NOT NULL,
	"visibility" text DEFAULT 'case' NOT NULL,
	"connector" text NOT NULL,
	"source_account" text,
	"fetched_at" timestamp with time zone NOT NULL,
	"gone_at" timestamp with time zone,
	"search_vector" "tsvector" GENERATED ALWAYS AS (to_tsvector('english'::regconfig, title || ' ' || coalesce(body, ''))) STORED,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	"created_by_actor_id" uuid NOT NULL,
	CONSTRAINT "context_items_organization_id_id_unique" UNIQUE("organization_id","id"),
	CONSTRAINT "context_items_project_id_source_external_id_unique" UNIQUE("project_id","source","external_id"),
	CONSTRAINT "context_items_content_hash_check" CHECK ("context_items"."content_hash" ~ '^[0-9a-f]{64}$'),
	CONSTRAINT "context_items_source_check" CHECK ("context_items"."source" in ('teams', 'outlook', 'slack', 'sharepoint', 'onedrive', 'google_drive', 'box', 'docusign', 'servicenow', 'upload', 'ofrecord', 'local')),
	CONSTRAINT "context_items_kind_check" CHECK ("context_items"."kind" in ('meeting', 'mail_thread', 'chat_thread', 'document', 'request')),
	CONSTRAINT "context_items_visibility_check" CHECK ("context_items"."visibility" in ('case', 'title_only')),
	CONSTRAINT "context_items_external_id_length_check" CHECK (length("context_items"."external_id") between 1 and 500),
	CONSTRAINT "context_items_url_check" CHECK ("context_items"."url" is null or ("context_items"."url" like 'https://%' and length("context_items"."url") <= 2000)),
	CONSTRAINT "context_items_title_length_check" CHECK (length("context_items"."title") between 1 and 300),
	CONSTRAINT "context_items_excerpt_length_check" CHECK ("context_items"."excerpt" is null or length("context_items"."excerpt") <= 280),
	CONSTRAINT "context_items_body_length_check" CHECK ("context_items"."body" is null or length("context_items"."body") <= 100000),
	CONSTRAINT "context_items_author_name_length_check" CHECK (length("context_items"."author_name") between 1 and 200)
);
--> statement-breakpoint
CREATE TABLE "context_links" (
	"id" uuid PRIMARY KEY NOT NULL,
	"organization_id" uuid NOT NULL,
	"project_id" uuid NOT NULL,
	"context_item_id" uuid NOT NULL,
	"case_id" uuid NOT NULL,
	"linked_by" text NOT NULL,
	"rule" text,
	"linked_by_actor_id" uuid NOT NULL,
	"linked_at" timestamp with time zone NOT NULL,
	"confirmed_at" timestamp with time zone,
	"unlinked_at" timestamp with time zone,
	"unlinked_by_actor_id" uuid,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	"created_by_actor_id" uuid NOT NULL,
	CONSTRAINT "context_links_organization_id_id_unique" UNIQUE("organization_id","id"),
	CONSTRAINT "context_links_context_item_id_case_id_unique" UNIQUE("context_item_id","case_id"),
	CONSTRAINT "context_links_linked_by_check" CHECK ("context_links"."linked_by" in ('person', 'rule', 'suggestion')),
	CONSTRAINT "context_links_rule_check" CHECK (("context_links"."linked_by" = 'person') or "context_links"."rule" is not null),
	CONSTRAINT "context_links_rule_length_check" CHECK ("context_links"."rule" is null or length("context_links"."rule") between 1 and 200),
	CONSTRAINT "context_links_unlinked_check" CHECK (("context_links"."unlinked_at" is null) = ("context_links"."unlinked_by_actor_id" is null))
);
--> statement-breakpoint
CREATE TABLE "document_types" (
	"id" uuid PRIMARY KEY NOT NULL,
	"organization_id" uuid NOT NULL,
	"slug" text NOT NULL,
	"name" text NOT NULL,
	"outside" boolean DEFAULT false NOT NULL,
	"archived_at" timestamp with time zone,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"created_by_actor_id" uuid NOT NULL,
	CONSTRAINT "document_types_organization_id_id_unique" UNIQUE("organization_id","id"),
	CONSTRAINT "document_types_organization_id_slug_unique" UNIQUE("organization_id","slug")
);
--> statement-breakpoint
CREATE TABLE "document_versions" (
	"id" uuid PRIMARY KEY NOT NULL,
	"organization_id" uuid NOT NULL,
	"project_id" uuid,
	"document_id" uuid NOT NULL,
	"version_number" integer NOT NULL,
	"file_id" uuid NOT NULL,
	"status" text DEFAULT 'received' NOT NULL,
	"failure_reason" text,
	"source" text NOT NULL,
	"source_item_id" text,
	"source_version" text,
	"source_account" text,
	"source_changed_at" timestamp with time zone,
	"ready_at" timestamp with time zone,
	"channel" text NOT NULL,
	"note" text,
	"original_name" text NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"created_by_actor_id" uuid NOT NULL,
	CONSTRAINT "document_versions_organization_id_id_unique" UNIQUE("organization_id","id"),
	CONSTRAINT "document_versions_document_id_version_number_unique" UNIQUE("document_id","version_number"),
	CONSTRAINT "document_versions_organization_id_document_id_id_unique" UNIQUE("organization_id","document_id","id"),
	CONSTRAINT "document_versions_status_check" CHECK ("document_versions"."status" in ('received', 'processed', 'ready', 'failed')),
	CONSTRAINT "document_versions_failure_reason_check" CHECK (("document_versions"."status" = 'failed') = ("document_versions"."failure_reason" is not null)),
	CONSTRAINT "document_versions_source_changed_check" CHECK ("document_versions"."source_changed_at" is null or "document_versions"."source" <> 'upload')
);
--> statement-breakpoint
CREATE TABLE "documents" (
	"id" uuid PRIMARY KEY NOT NULL,
	"organization_id" uuid NOT NULL,
	"project_id" uuid,
	"document_type_slug" text NOT NULL,
	"name" text NOT NULL,
	"current_version_id" uuid,
	"archived_at" timestamp with time zone,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	"created_by_actor_id" uuid NOT NULL,
	CONSTRAINT "documents_organization_id_id_unique" UNIQUE("organization_id","id")
);
--> statement-breakpoint
CREATE TABLE "files" (
	"id" uuid PRIMARY KEY NOT NULL,
	"organization_id" uuid NOT NULL,
	"storage_key" text NOT NULL,
	"sha256" text NOT NULL,
	"size_bytes" bigint NOT NULL,
	"content_type" text NOT NULL,
	"original_name" text NOT NULL,
	"channel" text NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"created_by_actor_id" uuid NOT NULL,
	CONSTRAINT "files_organization_id_id_unique" UNIQUE("organization_id","id"),
	CONSTRAINT "files_storage_key_unique" UNIQUE("storage_key"),
	CONSTRAINT "files_sha256_check" CHECK ("files"."sha256" ~ '^[0-9a-f]{64}$')
);
--> statement-breakpoint
CREATE TABLE "pending_uploads" (
	"id" uuid PRIMARY KEY NOT NULL,
	"organization_id" uuid NOT NULL,
	"project_id" uuid,
	"document_id" uuid,
	"storage_key" text NOT NULL,
	"content_type" text NOT NULL,
	"size_bytes" bigint NOT NULL,
	"expires_at" timestamp with time zone NOT NULL,
	"confirmed_at" timestamp with time zone,
	"purpose" text,
	"original_name" text,
	"sha256" text,
	"read_size" bigint,
	"read_text" text,
	"read_at" timestamp with time zone,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	"created_by_actor_id" uuid NOT NULL,
	CONSTRAINT "pending_uploads_organization_id_id_unique" UNIQUE("organization_id","id"),
	CONSTRAINT "pending_uploads_storage_key_unique" UNIQUE("storage_key"),
	CONSTRAINT "pending_uploads_sha256_check" CHECK ("pending_uploads"."sha256" ~ '^[0-9a-f]{64}$'),
	CONSTRAINT "pending_uploads_purpose_check" CHECK ("pending_uploads"."purpose" in ('intake')),
	CONSTRAINT "pending_uploads_read_check" CHECK (("pending_uploads"."read_at" is null) = ("pending_uploads"."sha256" is null))
);
--> statement-breakpoint
CREATE TABLE "renditions" (
	"id" uuid PRIMARY KEY NOT NULL,
	"organization_id" uuid NOT NULL,
	"project_id" uuid,
	"document_version_id" uuid NOT NULL,
	"kind" text NOT NULL,
	"file_id" uuid,
	"content" text,
	"search_vector" "tsvector" GENERATED ALWAYS AS (to_tsvector('english'::regconfig, left(coalesce(content, ''), 200000))) STORED,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"created_by_actor_id" uuid NOT NULL,
	CONSTRAINT "renditions_organization_id_id_unique" UNIQUE("organization_id","id"),
	CONSTRAINT "renditions_document_version_id_kind_unique" UNIQUE("document_version_id","kind"),
	CONSTRAINT "renditions_kind_check" CHECK ("renditions"."kind" in ('text', 'pdf', 'thumbnail', 'accessible', 'embedding', 'summary')),
	CONSTRAINT "renditions_payload_check" CHECK (("renditions"."file_id" is not null) <> ("renditions"."content" is not null))
);
--> statement-breakpoint
CREATE TABLE "draft_events" (
	"id" uuid PRIMARY KEY NOT NULL,
	"organization_id" uuid NOT NULL,
	"draft_id" uuid NOT NULL,
	"kind" text NOT NULL,
	"actor_id" uuid NOT NULL,
	"channel" text NOT NULL,
	"reason" text,
	"detail" jsonb DEFAULT '{}'::jsonb NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"created_by_actor_id" uuid NOT NULL,
	CONSTRAINT "draft_events_organization_id_id_unique" UNIQUE("organization_id","id"),
	CONSTRAINT "draft_events_kind_check" CHECK ("draft_events"."kind" in ('made', 'edited', 'reviewed_again', 'sent', 'discarded', 'restored', 'superseded'))
);
--> statement-breakpoint
CREATE TABLE "draft_outcomes" (
	"id" uuid PRIMARY KEY NOT NULL,
	"organization_id" uuid NOT NULL,
	"project_id" uuid NOT NULL,
	"case_id" uuid NOT NULL,
	"draft_id" uuid NOT NULL,
	"outcome" text NOT NULL,
	"drafted_via" text NOT NULL,
	"drafted_at" timestamp with time zone NOT NULL,
	"resolved_at" timestamp with time zone NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"created_by_actor_id" uuid NOT NULL,
	CONSTRAINT "draft_outcomes_organization_id_id_unique" UNIQUE("organization_id","id"),
	CONSTRAINT "draft_outcomes_draft_id_unique" UNIQUE("draft_id"),
	CONSTRAINT "draft_outcomes_outcome_check" CHECK ("draft_outcomes"."outcome" in ('sent_as_is', 'sent_edited', 'discarded')),
	CONSTRAINT "draft_outcomes_resolved_check" CHECK ("draft_outcomes"."resolved_at" >= "draft_outcomes"."drafted_at")
);
--> statement-breakpoint
CREATE TABLE "drafts" (
	"id" uuid PRIMARY KEY NOT NULL,
	"organization_id" uuid NOT NULL,
	"project_id" uuid,
	"case_id" uuid,
	"owner_actor_id" uuid NOT NULL,
	"operation" text NOT NULL,
	"input" jsonb NOT NULL,
	"input_hash" text NOT NULL,
	"amended_input" jsonb,
	"provenance" jsonb DEFAULT '[]'::jsonb NOT NULL,
	"base_version" integer,
	"drafted_via" text NOT NULL,
	"why" text[] NOT NULL,
	"decision" jsonb NOT NULL,
	"confirmation" text NOT NULL,
	"changes" text[] DEFAULT '{}'::text[] NOT NULL,
	"status" text NOT NULL,
	"discard_reason" text,
	"resolved_at" timestamp with time zone,
	"resolved_by_actor_id" uuid,
	"sent_channel" text,
	"result" jsonb,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	"created_by_actor_id" uuid NOT NULL,
	CONSTRAINT "drafts_organization_id_id_unique" UNIQUE("organization_id","id"),
	CONSTRAINT "drafts_input_hash_check" CHECK ("drafts"."input_hash" ~ '^[0-9a-f]{64}$'),
	CONSTRAINT "drafts_status_check" CHECK ("drafts"."status" in ('open', 'sent', 'discarded', 'superseded')),
	CONSTRAINT "drafts_resolved_check" CHECK (("drafts"."status" = 'open') = ("drafts"."resolved_at" is null)),
	CONSTRAINT "drafts_reason_check" CHECK ("drafts"."discard_reason" is null or "drafts"."status" = 'discarded'),
	CONSTRAINT "drafts_discard_reason_length_check" CHECK (length("drafts"."discard_reason") <= 2000),
	CONSTRAINT "drafts_sent_check" CHECK (("drafts"."status" = 'sent') = ("drafts"."sent_channel" is not null))
);
--> statement-breakpoint
CREATE TABLE "permission_modes" (
	"id" uuid PRIMARY KEY NOT NULL,
	"organization_id" uuid NOT NULL,
	"layer" text NOT NULL,
	"project_id" uuid,
	"owner_actor_id" uuid,
	"channel_kind" text NOT NULL,
	"modes" text[] NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	"created_by_actor_id" uuid NOT NULL,
	CONSTRAINT "permission_modes_organization_id_id_unique" UNIQUE("organization_id","id"),
	CONSTRAINT "permission_modes_place_unique" UNIQUE NULLS NOT DISTINCT("organization_id","layer","project_id","owner_actor_id","channel_kind"),
	CONSTRAINT "permission_modes_layer_check" CHECK ("permission_modes"."layer" in ('organization', 'project', 'person')),
	CONSTRAINT "permission_modes_channel_kind_check" CHECK ("permission_modes"."channel_kind" in ('assistant', 'mcp', 'api', 'app')),
	CONSTRAINT "permission_modes_modes_check" CHECK (cardinality("permission_modes"."modes") > 0 and "permission_modes"."modes" <@ array['read_only', 'draft_all', 'default']::text[]),
	CONSTRAINT "permission_modes_project_check" CHECK (("permission_modes"."layer" = 'project') = ("permission_modes"."project_id" is not null)),
	CONSTRAINT "permission_modes_owner_check" CHECK (("permission_modes"."layer" = 'person') = ("permission_modes"."owner_actor_id" is not null)),
	CONSTRAINT "permission_modes_choice_check" CHECK ("permission_modes"."layer" = 'organization' or cardinality("permission_modes"."modes") = 1)
);
--> statement-breakpoint
CREATE TABLE "permission_rules" (
	"id" uuid PRIMARY KEY NOT NULL,
	"organization_id" uuid NOT NULL,
	"rule_id" uuid NOT NULL,
	"version" integer NOT NULL,
	"layer" text NOT NULL,
	"project_id" uuid,
	"owner_actor_id" uuid,
	"effect" text NOT NULL,
	"name" text NOT NULL,
	"operations" text[] NOT NULL,
	"channels" text[] DEFAULT '{}'::text[] NOT NULL,
	"processes" text[] DEFAULT '{}'::text[] NOT NULL,
	"fields" text[] DEFAULT '{}'::text[] NOT NULL,
	"judge_required" boolean DEFAULT false NOT NULL,
	"examples" jsonb NOT NULL,
	"removed" boolean DEFAULT false NOT NULL,
	"installation_id" uuid,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"created_by_actor_id" uuid NOT NULL,
	CONSTRAINT "permission_rules_organization_id_id_unique" UNIQUE("organization_id","id"),
	CONSTRAINT "permission_rules_rule_version_unique" UNIQUE("organization_id","rule_id","version"),
	CONSTRAINT "permission_rules_layer_check" CHECK ("permission_rules"."layer" in ('organization', 'project', 'person')),
	CONSTRAINT "permission_rules_effect_check" CHECK ("permission_rules"."effect" in ('act', 'draft', 'deny')),
	CONSTRAINT "permission_rules_project_check" CHECK (("permission_rules"."layer" = 'project') = ("permission_rules"."project_id" is not null)),
	CONSTRAINT "permission_rules_owner_check" CHECK (("permission_rules"."layer" = 'person') = ("permission_rules"."owner_actor_id" is not null)),
	CONSTRAINT "permission_rules_operations_check" CHECK (cardinality("permission_rules"."operations") > 0),
	CONSTRAINT "permission_rules_version_check" CHECK ("permission_rules"."version" > 0),
	CONSTRAINT "permission_rules_name_check" CHECK (length("permission_rules"."name") between 1 and 200),
	CONSTRAINT "permission_rules_installation_check" CHECK ("permission_rules"."installation_id" is null or ("permission_rules"."layer" = 'organization' and "permission_rules"."effect" = 'act'))
);
--> statement-breakpoint
CREATE TABLE "form_responses" (
	"id" uuid PRIMARY KEY NOT NULL,
	"organization_id" uuid NOT NULL,
	"project_id" uuid NOT NULL,
	"form_version_id" uuid NOT NULL,
	"values" jsonb NOT NULL,
	"value_sources" jsonb,
	"channel" text NOT NULL,
	"submitted_at" timestamp with time zone NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"created_by_actor_id" uuid NOT NULL,
	CONSTRAINT "form_responses_organization_id_id_unique" UNIQUE("organization_id","id")
);
--> statement-breakpoint
CREATE TABLE "form_versions" (
	"id" uuid PRIMARY KEY NOT NULL,
	"organization_id" uuid NOT NULL,
	"project_id" uuid,
	"form_id" uuid NOT NULL,
	"version_number" integer NOT NULL,
	"schema" jsonb NOT NULL,
	"schema_version" integer NOT NULL,
	"restored_from_version_id" uuid,
	"changes" jsonb DEFAULT '[]'::jsonb NOT NULL,
	"reason" text,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"created_by_actor_id" uuid NOT NULL,
	CONSTRAINT "form_versions_organization_id_id_unique" UNIQUE("organization_id","id"),
	CONSTRAINT "form_versions_form_id_id_unique" UNIQUE("form_id","id"),
	CONSTRAINT "form_versions_form_id_version_number_unique" UNIQUE("form_id","version_number"),
	CONSTRAINT "form_versions_reason_check" CHECK ("form_versions"."reason" is null or length("form_versions"."reason") between 1 and 500)
);
--> statement-breakpoint
CREATE TABLE "forms" (
	"id" uuid PRIMARY KEY NOT NULL,
	"organization_id" uuid NOT NULL,
	"project_id" uuid,
	"name" text NOT NULL,
	"slug" text NOT NULL,
	"current_version_id" uuid,
	"archived_at" timestamp with time zone,
	"archived_by_actor_id" uuid,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	"created_by_actor_id" uuid NOT NULL,
	CONSTRAINT "forms_organization_id_id_unique" UNIQUE("organization_id","id"),
	CONSTRAINT "forms_scope_slug_unique" UNIQUE NULLS NOT DISTINCT("organization_id","project_id","slug")
);
--> statement-breakpoint
CREATE TABLE "import_jobs" (
	"id" uuid PRIMARY KEY NOT NULL,
	"organization_id" uuid NOT NULL,
	"project_id" uuid,
	"target" text NOT NULL,
	"object_id" uuid NOT NULL,
	"file_name" text NOT NULL,
	"columns" jsonb NOT NULL,
	"rows" jsonb NOT NULL,
	"line_numbers" jsonb DEFAULT '[]'::jsonb NOT NULL,
	"row_count" integer NOT NULL,
	"mapping" jsonb NOT NULL,
	"overrides" jsonb DEFAULT '{}'::jsonb NOT NULL,
	"on_match" text DEFAULT 'skip' NOT NULL,
	"plan_version" integer DEFAULT 0 NOT NULL,
	"auto_mapping" jsonb DEFAULT '[]'::jsonb NOT NULL,
	"outcome" jsonb DEFAULT '{}'::jsonb NOT NULL,
	"status" text DEFAULT 'draft' NOT NULL,
	"applied_by_actor_id" uuid,
	"applied_at" timestamp with time zone,
	"undo_until" timestamp with time zone,
	"undone_by_actor_id" uuid,
	"undone_at" timestamp with time zone,
	"applying_at" timestamp with time zone,
	"apply_error" text,
	"undoing_at" timestamp with time zone,
	"undo_error" text,
	"discarded_at" timestamp with time zone,
	"discarded_by_actor_id" uuid,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	"created_by_actor_id" uuid NOT NULL,
	CONSTRAINT "import_jobs_organization_id_id_unique" UNIQUE("organization_id","id"),
	CONSTRAINT "import_jobs_target_check" CHECK ("import_jobs"."target" in ('records')),
	CONSTRAINT "import_jobs_status_check" CHECK ("import_jobs"."status" in ('draft', 'applied', 'undone')),
	CONSTRAINT "import_jobs_on_match_check" CHECK ("import_jobs"."on_match" in ('skip', 'update', 'create')),
	CONSTRAINT "import_jobs_applied_check" CHECK (("import_jobs"."status" = 'draft') = ("import_jobs"."applied_at" IS NULL AND "import_jobs"."applied_by_actor_id" IS NULL AND "import_jobs"."undo_until" IS NULL)),
	CONSTRAINT "import_jobs_undone_check" CHECK (("import_jobs"."status" = 'undone') = ("import_jobs"."undone_at" IS NOT NULL AND "import_jobs"."undone_by_actor_id" IS NOT NULL)),
	CONSTRAINT "import_jobs_discarded_check" CHECK (("import_jobs"."discarded_at" IS NULL) = ("import_jobs"."discarded_by_actor_id" IS NULL) AND ("import_jobs"."discarded_at" IS NULL OR "import_jobs"."status" = 'draft')),
	CONSTRAINT "import_jobs_applying_check" CHECK ("import_jobs"."applying_at" IS NULL OR "import_jobs"."status" = 'draft'),
	CONSTRAINT "import_jobs_undoing_check" CHECK ("import_jobs"."undoing_at" IS NULL OR "import_jobs"."status" = 'applied')
);
--> statement-breakpoint
CREATE TABLE "query_runs" (
	"id" uuid PRIMARY KEY NOT NULL,
	"organization_id" uuid NOT NULL,
	"project_id" uuid NOT NULL,
	"actor_id" uuid NOT NULL,
	"channel" text NOT NULL,
	"why" text NOT NULL,
	"spec" jsonb NOT NULL,
	"spec_hash" text NOT NULL,
	"as_of" timestamp with time zone NOT NULL,
	"basis" jsonb NOT NULL,
	"permission" jsonb,
	"row_ids" uuid[] NOT NULL,
	"result" jsonb NOT NULL,
	"result_hash" text NOT NULL,
	"code_version" text NOT NULL,
	"replays_run_id" uuid,
	"computed_at" timestamp with time zone NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"created_by_actor_id" uuid NOT NULL,
	CONSTRAINT "query_runs_organization_id_id_unique" UNIQUE("organization_id","id"),
	CONSTRAINT "query_runs_spec_hash_check" CHECK ("query_runs"."spec_hash" ~ '^[0-9a-f]{64}$'),
	CONSTRAINT "query_runs_result_hash_check" CHECK ("query_runs"."result_hash" ~ '^[0-9a-f]{64}$'),
	CONSTRAINT "query_runs_why_check" CHECK ("query_runs"."why" in ('kept', 'copied', 'exported', 'cited', 'agent'))
);
--> statement-breakpoint
CREATE TABLE "meeting_attendees" (
	"id" uuid PRIMARY KEY NOT NULL,
	"organization_id" uuid NOT NULL,
	"project_id" uuid NOT NULL,
	"meeting_id" uuid NOT NULL,
	"actor_id" uuid,
	"name" text NOT NULL,
	"email" text,
	"platform_identity" text,
	"kind" text NOT NULL,
	"attended" boolean DEFAULT false NOT NULL,
	"joined_at" timestamp with time zone,
	"left_at" timestamp with time zone,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	"created_by_actor_id" uuid NOT NULL,
	CONSTRAINT "meeting_attendees_organization_id_id_unique" UNIQUE("organization_id","id"),
	CONSTRAINT "meeting_attendees_kind_check" CHECK ("meeting_attendees"."kind" in ('member', 'external_participant', 'outside')),
	CONSTRAINT "meeting_attendees_known_check" CHECK (("meeting_attendees"."kind" = 'outside') = ("meeting_attendees"."actor_id" is null)),
	CONSTRAINT "meeting_attendees_name_length_check" CHECK (length("meeting_attendees"."name") between 1 and 200)
);
--> statement-breakpoint
CREATE TABLE "meeting_cases" (
	"id" uuid PRIMARY KEY NOT NULL,
	"organization_id" uuid NOT NULL,
	"project_id" uuid NOT NULL,
	"meeting_id" uuid NOT NULL,
	"case_id" uuid NOT NULL,
	"position" smallint DEFAULT 0 NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"created_by_actor_id" uuid NOT NULL,
	CONSTRAINT "meeting_cases_organization_id_id_unique" UNIQUE("organization_id","id"),
	CONSTRAINT "meeting_cases_meeting_id_case_id_unique" UNIQUE("meeting_id","case_id")
);
--> statement-breakpoint
CREATE TABLE "meeting_consent_events" (
	"id" uuid PRIMARY KEY NOT NULL,
	"organization_id" uuid NOT NULL,
	"project_id" uuid NOT NULL,
	"meeting_id" uuid NOT NULL,
	"kind" text NOT NULL,
	"attendee_id" uuid,
	"actor_id" uuid NOT NULL,
	"rule_ids" jsonb DEFAULT '[]'::jsonb NOT NULL,
	"segment_id" uuid,
	"detail" jsonb DEFAULT '{}'::jsonb NOT NULL,
	"occurred_at" timestamp with time zone NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"created_by_actor_id" uuid NOT NULL,
	CONSTRAINT "meeting_consent_events_organization_id_id_unique" UNIQUE("organization_id","id"),
	CONSTRAINT "meeting_consent_events_kind_check" CHECK ("meeting_consent_events"."kind" in ('notice_sent', 'gate_answered', 'notice_spoken', 'notice_repeated', 'acknowledged', 'notified_by_announcement', 'paused', 'resumed', 'stopped', 'objected', 'speaker_excluded', 'redacted'))
);
--> statement-breakpoint
CREATE TABLE "meetings" (
	"id" uuid PRIMARY KEY NOT NULL,
	"organization_id" uuid NOT NULL,
	"project_id" uuid NOT NULL,
	"title" text NOT NULL,
	"starts_at" timestamp with time zone NOT NULL,
	"ends_at" timestamp with time zone,
	"source" text NOT NULL,
	"platform_meeting" jsonb,
	"platform_state" text,
	"capture_state" text DEFAULT 'scheduled' NOT NULL,
	"capture_settings" jsonb,
	"capture_actor_id" uuid,
	"capture_degraded_at" timestamp with time zone,
	"minutes_sent_at" timestamp with time zone,
	"archived_at" timestamp with time zone,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	"created_by_actor_id" uuid NOT NULL,
	CONSTRAINT "meetings_organization_id_id_unique" UNIQUE("organization_id","id"),
	CONSTRAINT "meetings_source_check" CHECK ("meetings"."source" in ('ofrecord', 'teams', 'upload')),
	CONSTRAINT "meetings_platform_state_check" CHECK ("meetings"."platform_state" in ('waiting', 'fetched', 'blocked_by_policy', 'not_transcribed')),
	CONSTRAINT "meetings_capture_state_check" CHECK ("meetings"."capture_state" in ('scheduled', 'starting', 'capturing', 'paused', 'ended')),
	CONSTRAINT "meetings_title_length_check" CHECK (length("meetings"."title") between 1 and 200),
	CONSTRAINT "meetings_ends_check" CHECK ("meetings"."ends_at" is null or "meetings"."ends_at" >= "meetings"."starts_at"),
	CONSTRAINT "meetings_capture_check" CHECK ("meetings"."capture_state" = 'scheduled' or "meetings"."capture_actor_id" is not null)
);
--> statement-breakpoint
CREATE TABLE "personal_notes" (
	"id" uuid PRIMARY KEY NOT NULL,
	"organization_id" uuid NOT NULL,
	"project_id" uuid NOT NULL,
	"meeting_id" uuid NOT NULL,
	"owner_actor_id" uuid NOT NULL,
	"content" jsonb NOT NULL,
	"client_at" timestamp with time zone NOT NULL,
	"added_document_version_id" uuid,
	"deleted_at" timestamp with time zone,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	"created_by_actor_id" uuid NOT NULL,
	CONSTRAINT "personal_notes_organization_id_id_unique" UNIQUE("organization_id","id"),
	CONSTRAINT "personal_notes_meeting_id_owner_actor_id_unique" UNIQUE("meeting_id","owner_actor_id"),
	CONSTRAINT "personal_notes_owner_check" CHECK ("personal_notes"."owner_actor_id" = "personal_notes"."created_by_actor_id"),
	CONSTRAINT "personal_notes_size_check" CHECK (length("personal_notes"."content"::text) <= 500000)
);
--> statement-breakpoint
CREATE TABLE "platform_subscriptions" (
	"id" uuid PRIMARY KEY NOT NULL,
	"organization_id" uuid NOT NULL,
	"project_id" uuid NOT NULL,
	"platform" text NOT NULL,
	"meeting_id" uuid NOT NULL,
	"subscription_id" text NOT NULL,
	"expires_at" timestamp with time zone NOT NULL,
	"renewed_at" timestamp with time zone,
	"secret_hash" text NOT NULL,
	"ended_at" timestamp with time zone,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	"created_by_actor_id" uuid NOT NULL,
	CONSTRAINT "platform_subscriptions_organization_id_id_unique" UNIQUE("organization_id","id"),
	CONSTRAINT "platform_subscriptions_platform_subscription_id_unique" UNIQUE("platform","subscription_id"),
	CONSTRAINT "platform_subscriptions_secret_hash_check" CHECK ("platform_subscriptions"."secret_hash" ~ '^[0-9a-f]{64}$'),
	CONSTRAINT "platform_subscriptions_platform_check" CHECK ("platform_subscriptions"."platform" in ('teams'))
);
--> statement-breakpoint
CREATE TABLE "platform_summaries" (
	"id" uuid PRIMARY KEY NOT NULL,
	"organization_id" uuid NOT NULL,
	"project_id" uuid NOT NULL,
	"meeting_id" uuid NOT NULL,
	"platform" text NOT NULL,
	"product" text NOT NULL,
	"source_id" text NOT NULL,
	"content" jsonb NOT NULL,
	"content_hash" text NOT NULL,
	"fetched_at" timestamp with time zone NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"created_by_actor_id" uuid NOT NULL,
	CONSTRAINT "platform_summaries_organization_id_id_unique" UNIQUE("organization_id","id"),
	CONSTRAINT "platform_summaries_meeting_id_source_id_content_hash_unique" UNIQUE("meeting_id","source_id","content_hash"),
	CONSTRAINT "platform_summaries_content_hash_check" CHECK ("platform_summaries"."content_hash" ~ '^[0-9a-f]{64}$'),
	CONSTRAINT "platform_summaries_platform_check" CHECK ("platform_summaries"."platform" in ('teams'))
);
--> statement-breakpoint
CREATE TABLE "transcript_segments" (
	"id" uuid PRIMARY KEY NOT NULL,
	"organization_id" uuid NOT NULL,
	"project_id" uuid NOT NULL,
	"meeting_id" uuid NOT NULL,
	"sequence" integer NOT NULL,
	"starts_ms" integer NOT NULL,
	"ends_ms" integer NOT NULL,
	"text" text NOT NULL,
	"channel" smallint,
	"speaker_label" text,
	"speaker_source" text NOT NULL,
	"speaker_actor_id" uuid,
	"adapter" text NOT NULL,
	"model_name" text NOT NULL,
	"model_version" text NOT NULL,
	"redacted_at" timestamp with time zone,
	"excluded_attendee_id" uuid,
	"search_vector" "tsvector" GENERATED ALWAYS AS (to_tsvector('english'::regconfig, text)) STORED,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"created_by_actor_id" uuid NOT NULL,
	CONSTRAINT "transcript_segments_organization_id_id_unique" UNIQUE("organization_id","id"),
	CONSTRAINT "transcript_segments_meeting_id_sequence_unique" UNIQUE("meeting_id","sequence"),
	CONSTRAINT "transcript_segments_meeting_id_channel_starts_ms_unique" UNIQUE("meeting_id","channel","starts_ms"),
	CONSTRAINT "transcript_segments_speaker_source_check" CHECK ("transcript_segments"."speaker_source" in ('channel', 'platform', 'confirmed')),
	CONSTRAINT "transcript_segments_times_check" CHECK ("transcript_segments"."starts_ms" >= 0 and "transcript_segments"."ends_ms" >= "transcript_segments"."starts_ms"),
	CONSTRAINT "transcript_segments_text_length_check" CHECK (length("transcript_segments"."text") <= 10000),
	CONSTRAINT "transcript_segments_channel_check" CHECK ("transcript_segments"."channel" is null or "transcript_segments"."channel" in (0, 1)),
	CONSTRAINT "transcript_segments_excluded_check" CHECK ("transcript_segments"."excluded_attendee_id" is null or ("transcript_segments"."text" = '' and "transcript_segments"."speaker_label" is null and "transcript_segments"."speaker_actor_id" is null))
);
--> statement-breakpoint
CREATE TABLE "oauth_clients" (
	"id" uuid PRIMARY KEY NOT NULL,
	"organization_id" uuid NOT NULL,
	"client_id" text NOT NULL,
	"kind" text NOT NULL,
	"name" text NOT NULL,
	"slug" text NOT NULL,
	"redirect_uris" text[] NOT NULL,
	"access" text NOT NULL,
	"api_version" text NOT NULL,
	"revoked_at" timestamp with time zone,
	"revoked_by_actor_id" uuid,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	"created_by_actor_id" uuid NOT NULL,
	CONSTRAINT "oauth_clients_organization_id_id_unique" UNIQUE("organization_id","id"),
	CONSTRAINT "oauth_clients_kind_check" CHECK ("oauth_clients"."kind" in ('metadata_document', 'registered')),
	CONSTRAINT "oauth_clients_access_check" CHECK ("oauth_clients"."access" in ('read', 'write')),
	CONSTRAINT "oauth_clients_revoked_check" CHECK (("oauth_clients"."revoked_at" is null) = ("oauth_clients"."revoked_by_actor_id" is null))
);
--> statement-breakpoint
CREATE TABLE "oauth_grants" (
	"id" uuid PRIMARY KEY NOT NULL,
	"organization_id" uuid NOT NULL,
	"oauth_client_id" uuid NOT NULL,
	"actor_id" uuid NOT NULL,
	"scope" text NOT NULL,
	"resource" text NOT NULL,
	"redirect_uri" text NOT NULL,
	"code_hash" text NOT NULL,
	"code_challenge" text NOT NULL,
	"code_expires_at" timestamp with time zone NOT NULL,
	"code_used_at" timestamp with time zone,
	"access_hash" text,
	"access_expires_at" timestamp with time zone,
	"refresh_hash" text,
	"refresh_expires_at" timestamp with time zone,
	"grace_hash" text,
	"grace_answer" text,
	"grace_until" timestamp with time zone,
	"revoked_at" timestamp with time zone,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	"created_by_actor_id" uuid NOT NULL,
	CONSTRAINT "oauth_grants_organization_id_id_unique" UNIQUE("organization_id","id"),
	CONSTRAINT "oauth_grants_code_hash_unique" UNIQUE("code_hash"),
	CONSTRAINT "oauth_grants_access_hash_unique" UNIQUE("access_hash"),
	CONSTRAINT "oauth_grants_refresh_hash_unique" UNIQUE("refresh_hash"),
	CONSTRAINT "oauth_grants_code_hash_check" CHECK ("oauth_grants"."code_hash" ~ '^[0-9a-f]{64}$'),
	CONSTRAINT "oauth_grants_access_hash_check" CHECK ("oauth_grants"."access_hash" ~ '^[0-9a-f]{64}$'),
	CONSTRAINT "oauth_grants_refresh_hash_check" CHECK ("oauth_grants"."refresh_hash" ~ '^[0-9a-f]{64}$'),
	CONSTRAINT "oauth_grants_grace_hash_check" CHECK ("oauth_grants"."grace_hash" ~ '^[0-9a-f]{64}$'),
	CONSTRAINT "oauth_grants_scope_check" CHECK ("oauth_grants"."scope" in ('read', 'read write')),
	CONSTRAINT "oauth_grants_tokens_check" CHECK (("oauth_grants"."access_hash" is null) = ("oauth_grants"."code_used_at" is null) and ("oauth_grants"."access_hash" is null) = ("oauth_grants"."refresh_hash" is null)),
	CONSTRAINT "oauth_grants_grace_check" CHECK (("oauth_grants"."grace_hash" is null) = ("oauth_grants"."grace_answer" is null) and ("oauth_grants"."grace_hash" is null) = ("oauth_grants"."grace_until" is null) and ("oauth_grants"."revoked_at" is null or "oauth_grants"."grace_hash" is null))
);
--> statement-breakpoint
CREATE TABLE "oauth_retired_tokens" (
	"id" uuid PRIMARY KEY NOT NULL,
	"organization_id" uuid NOT NULL,
	"oauth_grant_id" uuid NOT NULL,
	"token_hash" text NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"created_by_actor_id" uuid NOT NULL,
	CONSTRAINT "oauth_retired_tokens_organization_id_id_unique" UNIQUE("organization_id","id"),
	CONSTRAINT "oauth_retired_tokens_token_hash_unique" UNIQUE("token_hash"),
	CONSTRAINT "oauth_retired_tokens_token_hash_check" CHECK ("oauth_retired_tokens"."token_hash" ~ '^[0-9a-f]{64}$')
);
--> statement-breakpoint
CREATE TABLE "external_participants" (
	"id" uuid PRIMARY KEY NOT NULL,
	"organization_id" uuid NOT NULL,
	"actor_id" uuid NOT NULL,
	"email" text NOT NULL,
	"party_record_id" uuid NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"created_by_actor_id" uuid NOT NULL,
	CONSTRAINT "external_participants_organization_id_id_unique" UNIQUE("organization_id","id"),
	CONSTRAINT "external_participants_actor_id_unique" UNIQUE("actor_id")
);
--> statement-breakpoint
CREATE TABLE "objects" (
	"id" uuid PRIMARY KEY NOT NULL,
	"organization_id" uuid NOT NULL,
	"project_id" uuid,
	"name" text NOT NULL,
	"plural_name" text NOT NULL,
	"slug" text NOT NULL,
	"is_builtin" boolean DEFAULT false NOT NULL,
	"archived_at" timestamp with time zone,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	"created_by_actor_id" uuid NOT NULL,
	CONSTRAINT "objects_organization_id_id_unique" UNIQUE("organization_id","id"),
	CONSTRAINT "objects_scope_slug_unique" UNIQUE NULLS NOT DISTINCT("organization_id","project_id","slug")
);
--> statement-breakpoint
CREATE TABLE "records" (
	"id" uuid PRIMARY KEY NOT NULL,
	"organization_id" uuid NOT NULL,
	"project_id" uuid,
	"object_id" uuid NOT NULL,
	"import_id" uuid,
	"archived_at" timestamp with time zone,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	"created_by_actor_id" uuid NOT NULL,
	CONSTRAINT "records_organization_id_id_unique" UNIQUE("organization_id","id")
);
--> statement-breakpoint
CREATE TABLE "page_revisions" (
	"id" uuid PRIMARY KEY NOT NULL,
	"organization_id" uuid NOT NULL,
	"project_id" uuid NOT NULL,
	"case_id" uuid NOT NULL,
	"page_id" uuid NOT NULL,
	"number" integer NOT NULL,
	"base_revision_id" uuid,
	"restored_from_revision_id" uuid,
	"content" jsonb NOT NULL,
	"text_hash" text NOT NULL,
	"previous_hash" text NOT NULL,
	"hash" text NOT NULL,
	"spans" jsonb NOT NULL,
	"draft_id" uuid,
	"channel" text NOT NULL,
	"search_vector" "tsvector" GENERATED ALWAYS AS (to_tsvector('english'::regconfig, jsonb_path_query_array(content, 'strict $.**.text'))) STORED,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"created_by_actor_id" uuid NOT NULL,
	CONSTRAINT "page_revisions_organization_id_id_unique" UNIQUE("organization_id","id"),
	CONSTRAINT "page_revisions_page_id_number_unique" UNIQUE("page_id","number"),
	CONSTRAINT "page_revisions_number_check" CHECK ("page_revisions"."number" > 0),
	CONSTRAINT "page_revisions_text_hash_check" CHECK ("page_revisions"."text_hash" ~ '^[0-9a-f]{64}$'),
	CONSTRAINT "page_revisions_hash_check" CHECK ("page_revisions"."hash" ~ '^[0-9a-f]{64}$'),
	CONSTRAINT "page_revisions_previous_hash_check" CHECK ("page_revisions"."previous_hash" = '' or "page_revisions"."previous_hash" ~ '^[0-9a-f]{64}$'),
	CONSTRAINT "page_revisions_first_check" CHECK (("page_revisions"."number" = 1) = ("page_revisions"."previous_hash" = ''))
);
--> statement-breakpoint
CREATE TABLE "pages" (
	"id" uuid PRIMARY KEY NOT NULL,
	"organization_id" uuid NOT NULL,
	"project_id" uuid NOT NULL,
	"case_id" uuid NOT NULL,
	"kind" text NOT NULL,
	"title" text NOT NULL,
	"outline_id" text,
	"meeting_id" uuid,
	"head_revision_id" uuid,
	"writer_actor_id" uuid,
	"writer_until" timestamp with time zone,
	"ready_to_freeze_at" timestamp with time zone,
	"document_id" uuid,
	"archived_at" timestamp with time zone,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	"created_by_actor_id" uuid NOT NULL,
	CONSTRAINT "pages_organization_id_id_unique" UNIQUE("organization_id","id"),
	CONSTRAINT "pages_kind_check" CHECK ("pages"."kind" in ('minutes', 'determination', 'memo', 'analysis')),
	CONSTRAINT "pages_title_check" CHECK (length("pages"."title") between 1 and 200),
	CONSTRAINT "pages_writer_check" CHECK (("pages"."writer_actor_id" is null) = ("pages"."writer_until" is null))
);
--> statement-breakpoint
CREATE TABLE "text_references" (
	"id" uuid PRIMARY KEY NOT NULL,
	"organization_id" uuid NOT NULL,
	"project_id" uuid,
	"case_id" uuid,
	"record_id" uuid,
	"source_kind" text NOT NULL,
	"source_id" uuid NOT NULL,
	"block_id" text,
	"source_start" integer NOT NULL,
	"source_end" integer NOT NULL,
	"target_kind" text NOT NULL,
	"target_id" uuid NOT NULL,
	"target_version" integer,
	"target_block_id" text,
	"target_start" integer,
	"target_end" integer,
	"quote_hash" text,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"created_by_actor_id" uuid NOT NULL,
	CONSTRAINT "text_references_organization_id_id_unique" UNIQUE("organization_id","id"),
	CONSTRAINT "text_references_source_kind_check" CHECK ("text_references"."source_kind" in ('page_revision', 'comment_version', 'case_history', 'draft')),
	CONSTRAINT "text_references_target_kind_check" CHECK ("text_references"."target_kind" in ('policy_version', 'document_version', 'decision', 'case_requirement', 'transcript_segment', 'page_block', 'record', 'case', 'evidence', 'comment', 'case_history', 'context_item')),
	CONSTRAINT "text_references_subject_check" CHECK (("text_references"."case_id" is not null) <> ("text_references"."record_id" is not null)),
	CONSTRAINT "text_references_source_span_check" CHECK ("text_references"."source_start" >= 0 and "text_references"."source_end" >= "text_references"."source_start"),
	CONSTRAINT "text_references_target_span_check" CHECK (("text_references"."target_start" is null) = ("text_references"."target_end" is null) and ("text_references"."target_start" is null or ("text_references"."target_start" >= 0 and "text_references"."target_end" > "text_references"."target_start"))),
	CONSTRAINT "text_references_quote_hash_check" CHECK ("text_references"."quote_hash" ~ '^[0-9a-f]{64}$'),
	CONSTRAINT "text_references_block_check" CHECK (("text_references"."target_kind" = 'page_block') = ("text_references"."target_block_id" is not null))
);
--> statement-breakpoint
CREATE TABLE "policies" (
	"id" uuid PRIMARY KEY NOT NULL,
	"organization_id" uuid NOT NULL,
	"project_id" uuid,
	"name" text NOT NULL,
	"slug" text NOT NULL,
	"citation" text,
	"current_version_id" uuid,
	"archived_at" timestamp with time zone,
	"archived_by_actor_id" uuid,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	"created_by_actor_id" uuid NOT NULL,
	CONSTRAINT "policies_organization_id_id_unique" UNIQUE("organization_id","id"),
	CONSTRAINT "policies_scope_slug_unique" UNIQUE NULLS NOT DISTINCT("organization_id","project_id","slug")
);
--> statement-breakpoint
CREATE TABLE "policy_versions" (
	"id" uuid PRIMARY KEY NOT NULL,
	"organization_id" uuid NOT NULL,
	"project_id" uuid,
	"policy_id" uuid NOT NULL,
	"version_number" integer NOT NULL,
	"text" text NOT NULL,
	"effective_from" date NOT NULL,
	"effective_until" date,
	"source_url" text,
	"search_vector" "tsvector" GENERATED ALWAYS AS (to_tsvector('english'::regconfig, text)) STORED,
	"restored_from_version_id" uuid,
	"reason" text,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"created_by_actor_id" uuid NOT NULL,
	CONSTRAINT "policy_versions_organization_id_id_unique" UNIQUE("organization_id","id"),
	CONSTRAINT "policy_versions_policy_id_id_unique" UNIQUE("policy_id","id"),
	CONSTRAINT "policy_versions_policy_id_version_number_unique" UNIQUE("policy_id","version_number"),
	CONSTRAINT "policy_versions_reason_check" CHECK ("policy_versions"."reason" is null or length("policy_versions"."reason") between 1 and 500),
	CONSTRAINT "policy_versions_effective_range_check" CHECK ("policy_versions"."effective_until" is null or "policy_versions"."effective_until" > "policy_versions"."effective_from")
);
--> statement-breakpoint
CREATE TABLE "process_versions" (
	"id" uuid PRIMARY KEY NOT NULL,
	"organization_id" uuid NOT NULL,
	"project_id" uuid NOT NULL,
	"process_id" uuid NOT NULL,
	"version_number" integer NOT NULL,
	"definition" jsonb NOT NULL,
	"definition_schema_version" integer NOT NULL,
	"verification_report" jsonb NOT NULL,
	"sentences" jsonb NOT NULL,
	"changes" jsonb NOT NULL,
	"source" jsonb,
	"restored_from_version_id" uuid,
	"reason" text,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"created_by_actor_id" uuid NOT NULL,
	CONSTRAINT "process_versions_organization_id_id_unique" UNIQUE("organization_id","id"),
	CONSTRAINT "process_versions_process_id_id_unique" UNIQUE("process_id","id"),
	CONSTRAINT "process_versions_process_id_version_number_unique" UNIQUE("process_id","version_number"),
	CONSTRAINT "process_versions_reason_check" CHECK ("process_versions"."reason" is null or length("process_versions"."reason") between 1 and 500)
);
--> statement-breakpoint
CREATE TABLE "processes" (
	"id" uuid PRIMARY KEY NOT NULL,
	"organization_id" uuid NOT NULL,
	"project_id" uuid NOT NULL,
	"object_id" uuid NOT NULL,
	"name" text NOT NULL,
	"slug" text NOT NULL,
	"current_version_id" uuid,
	"archived_at" timestamp with time zone,
	"archived_by_actor_id" uuid,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	"created_by_actor_id" uuid NOT NULL,
	CONSTRAINT "processes_organization_id_id_unique" UNIQUE("organization_id","id"),
	CONSTRAINT "processes_project_id_slug_unique" UNIQUE("project_id","slug")
);
--> statement-breakpoint
CREATE TABLE "project_audit_watches" (
	"id" uuid PRIMARY KEY NOT NULL,
	"organization_id" uuid NOT NULL,
	"project_id" uuid NOT NULL,
	"process_id" uuid NOT NULL,
	"starts_cases" boolean DEFAULT false NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	"created_by_actor_id" uuid NOT NULL,
	CONSTRAINT "project_audit_watches_organization_id_id_unique" UNIQUE("organization_id","id"),
	CONSTRAINT "project_audit_watches_project_id_unique" UNIQUE("project_id")
);
--> statement-breakpoint
CREATE TABLE "disposals" (
	"id" uuid PRIMARY KEY NOT NULL,
	"organization_id" uuid NOT NULL,
	"subject_kind" text NOT NULL,
	"meeting_id" uuid NOT NULL,
	"retention_class" text NOT NULL,
	"citation" text NOT NULL,
	"count" integer NOT NULL,
	"subject_ids" uuid[] NOT NULL,
	"hashes" text[] NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"created_by_actor_id" uuid NOT NULL,
	CONSTRAINT "disposals_organization_id_id_unique" UNIQUE("organization_id","id"),
	CONSTRAINT "disposals_subject_kind_check" CHECK ("disposals"."subject_kind" in ('transcript_segments', 'personal_notes')),
	CONSTRAINT "disposals_retention_class_check" CHECK ("disposals"."retention_class" in ('case_file', 'intermediary_transcript', 'personal_notes', 'brief', 'page_revision', 'context_item', 'lead')),
	CONSTRAINT "disposals_citation_length_check" CHECK (length("disposals"."citation") between 1 and 200),
	CONSTRAINT "disposals_count_check" CHECK ("disposals"."count" = cardinality("disposals"."subject_ids") and "disposals"."count" = cardinality("disposals"."hashes") and "disposals"."count" > 0)
);
--> statement-breakpoint
CREATE TABLE "held_copies" (
	"id" uuid PRIMARY KEY NOT NULL,
	"organization_id" uuid NOT NULL,
	"subject_kind" text NOT NULL,
	"subject_id" uuid NOT NULL,
	"legal_hold_ids" uuid[] NOT NULL,
	"content" jsonb NOT NULL,
	"content_hash" text NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"created_by_actor_id" uuid NOT NULL,
	CONSTRAINT "held_copies_organization_id_id_unique" UNIQUE("organization_id","id"),
	CONSTRAINT "held_copies_content_hash_check" CHECK ("held_copies"."content_hash" ~ '^[0-9a-f]{64}$'),
	CONSTRAINT "held_copies_subject_kind_check" CHECK ("held_copies"."subject_kind" in ('transcript_segment', 'personal_notes', 'unsent_text', 'context_item', 'page_revision', 'held_copy')),
	CONSTRAINT "held_copies_holds_check" CHECK (cardinality("held_copies"."legal_hold_ids") > 0)
);
--> statement-breakpoint
CREATE TABLE "hold_exports" (
	"id" uuid PRIMARY KEY NOT NULL,
	"organization_id" uuid NOT NULL,
	"legal_hold_id" uuid NOT NULL,
	"items" jsonb NOT NULL,
	"counts" jsonb NOT NULL,
	"file_id" uuid,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"created_by_actor_id" uuid NOT NULL,
	CONSTRAINT "hold_exports_organization_id_id_unique" UNIQUE("organization_id","id"),
	CONSTRAINT "hold_exports_items_check" CHECK (jsonb_typeof("hold_exports"."items") = 'array')
);
--> statement-breakpoint
CREATE TABLE "legal_holds" (
	"id" uuid PRIMARY KEY NOT NULL,
	"organization_id" uuid NOT NULL,
	"name" text NOT NULL,
	"kind" text NOT NULL,
	"reason" text NOT NULL,
	"case_ids" uuid[] DEFAULT '{}'::uuid[] NOT NULL,
	"meeting_ids" uuid[] DEFAULT '{}'::uuid[] NOT NULL,
	"custodian_actor_ids" uuid[] DEFAULT '{}'::uuid[] NOT NULL,
	"whole_organization" boolean DEFAULT false NOT NULL,
	"search_terms" text,
	"starts_on" date,
	"ends_on" date,
	"released_at" timestamp with time zone,
	"released_by_actor_id" uuid,
	"protection_ended_at" timestamp with time zone,
	"protection_ended_by_actor_id" uuid,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	"created_by_actor_id" uuid NOT NULL,
	CONSTRAINT "legal_holds_organization_id_id_unique" UNIQUE("organization_id","id"),
	CONSTRAINT "legal_holds_kind_check" CHECK ("legal_holds"."kind" in ('litigation', 'records_request')),
	CONSTRAINT "legal_holds_name_length_check" CHECK (length("legal_holds"."name") between 1 and 200),
	CONSTRAINT "legal_holds_reason_length_check" CHECK (length("legal_holds"."reason") between 1 and 2000),
	CONSTRAINT "legal_holds_search_terms_length_check" CHECK ("legal_holds"."search_terms" is null or length("legal_holds"."search_terms") between 1 and 500),
	CONSTRAINT "legal_holds_scope_check" CHECK (case when "legal_holds"."whole_organization" then cardinality("legal_holds"."case_ids") + cardinality("legal_holds"."meeting_ids") + cardinality("legal_holds"."custodian_actor_ids") = 0 when "legal_holds"."search_terms" is not null then cardinality("legal_holds"."case_ids") + cardinality("legal_holds"."meeting_ids") + cardinality("legal_holds"."custodian_actor_ids") between 0 and 300 else cardinality("legal_holds"."case_ids") + cardinality("legal_holds"."meeting_ids") + cardinality("legal_holds"."custodian_actor_ids") between 1 and 300 end),
	CONSTRAINT "legal_holds_dates_check" CHECK ("legal_holds"."starts_on" is null or "legal_holds"."ends_on" is null or "legal_holds"."ends_on" >= "legal_holds"."starts_on"),
	CONSTRAINT "legal_holds_released_check" CHECK (("legal_holds"."released_at" is null) = ("legal_holds"."released_by_actor_id" is null)),
	CONSTRAINT "legal_holds_protection_ended_check" CHECK (("legal_holds"."protection_ended_at" is null) = ("legal_holds"."protection_ended_by_actor_id" is null) and ("legal_holds"."protection_ended_at" is null or "legal_holds"."released_at" is not null))
);
--> statement-breakpoint
CREATE TABLE "actor_grants" (
	"id" uuid PRIMARY KEY NOT NULL,
	"organization_id" uuid NOT NULL,
	"actor_id" uuid NOT NULL,
	"permission" text NOT NULL,
	"project_id" uuid NOT NULL,
	"revoked_at" timestamp with time zone,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"created_by_actor_id" uuid NOT NULL,
	CONSTRAINT "actor_grants_organization_id_id_unique" UNIQUE("organization_id","id")
);
--> statement-breakpoint
CREATE TABLE "actors" (
	"id" uuid PRIMARY KEY NOT NULL,
	"organization_id" uuid NOT NULL,
	"kind" text NOT NULL,
	"display_name" text NOT NULL,
	"disabled_at" timestamp with time zone,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"created_by_actor_id" uuid NOT NULL,
	CONSTRAINT "actors_organization_id_id_unique" UNIQUE("organization_id","id"),
	CONSTRAINT "actors_kind_check" CHECK ("actors"."kind" in ('member', 'external_participant', 'agent', 'automation', 'api_token', 'system', 'check', 'app'))
);
--> statement-breakpoint
CREATE TABLE "join_domains" (
	"id" uuid PRIMARY KEY NOT NULL,
	"organization_id" uuid NOT NULL,
	"domain" text NOT NULL,
	"dns_token" text NOT NULL,
	"verified_by" text,
	"verified_at" timestamp with time zone,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	"created_by_actor_id" uuid NOT NULL,
	CONSTRAINT "join_domains_organization_id_id_unique" UNIQUE("organization_id","id"),
	CONSTRAINT "join_domains_organization_id_domain_unique" UNIQUE("organization_id","domain"),
	CONSTRAINT "join_domains_verified_by_check" CHECK ("join_domains"."verified_by" in ('address', 'dns')),
	CONSTRAINT "join_domains_domain_check" CHECK ("join_domains"."domain" = lower("join_domains"."domain") AND "join_domains"."domain" LIKE '%.%'),
	CONSTRAINT "join_domains_verified_check" CHECK (("join_domains"."verified_by" IS NULL) = ("join_domains"."verified_at" IS NULL))
);
--> statement-breakpoint
CREATE TABLE "members" (
	"id" uuid PRIMARY KEY NOT NULL,
	"organization_id" uuid NOT NULL,
	"actor_id" uuid NOT NULL,
	"email" text NOT NULL,
	"idp_issuer" text NOT NULL,
	"idp_subject" text NOT NULL,
	"status" text DEFAULT 'invited' NOT NULL,
	"time_zone" text,
	"time_zone_chosen" boolean DEFAULT false NOT NULL,
	"home_view" text,
	"home_view_target_id" uuid,
	"work_seen_at" timestamp with time zone,
	"single_key_shortcuts" boolean DEFAULT true NOT NULL,
	"time_format" text DEFAULT '24h' NOT NULL,
	"theme" text DEFAULT 'system' NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	"created_by_actor_id" uuid NOT NULL,
	CONSTRAINT "members_organization_id_id_unique" UNIQUE("organization_id","id"),
	CONSTRAINT "members_actor_id_unique" UNIQUE("actor_id"),
	CONSTRAINT "members_organization_id_idp_unique" UNIQUE("organization_id","idp_issuer","idp_subject"),
	CONSTRAINT "members_status_check" CHECK ("members"."status" in ('invited', 'active', 'removed')),
	CONSTRAINT "members_time_zone_check" CHECK (length("members"."time_zone") between 1 and 64),
	CONSTRAINT "members_home_view_check" CHECK ("members"."home_view" in ('inbox', 'work', 'project', 'view')),
	CONSTRAINT "members_time_format_check" CHECK ("members"."time_format" in ('24h', '12h')),
	CONSTRAINT "members_theme_check" CHECK ("members"."theme" in ('system', 'light', 'dark')),
	CONSTRAINT "members_home_view_target_check" CHECK (("members"."home_view" IN ('project', 'view')) = ("members"."home_view_target_id" IS NOT NULL))
);
--> statement-breakpoint
CREATE TABLE "organization_settings" (
	"id" uuid PRIMARY KEY NOT NULL,
	"organization_id" uuid NOT NULL,
	"checks_ceiling" text,
	"profile_ceiling_seen" text,
	"calendar_time_zone" text DEFAULT 'UTC' NOT NULL,
	"calendar_working_days" smallint[] DEFAULT '{1,2,3,4,5}'::smallint[] NOT NULL,
	"calendar_holidays" text DEFAULT 'none' NOT NULL,
	"calendar_closed_days" date[] DEFAULT '{}'::date[] NOT NULL,
	"reminder_first_after_days" integer,
	"reminder_every_days" integer,
	"reminder_warn_before_days" integer,
	"reminder_max" integer,
	"meeting_capture" text,
	"meeting_ai" text,
	"meeting_capture_rules" jsonb,
	"meeting_notice_text" text,
	"meeting_acknowledgement" text,
	"assistant_enabled" boolean,
	"calendar_reading" boolean,
	"teams_tenant_id" text,
	"teams_tenant_claimed_at" timestamp with time zone,
	"teams_tenant_claimed_by_actor_id" uuid,
	"teams_tenant_state_nonce" text,
	"case_mailbox" text,
	"government_entity" boolean DEFAULT false NOT NULL,
	"default_home_view" text,
	"default_home_view_target_id" uuid,
	"sign_up_id" uuid,
	"sign_up_identity" text,
	"sign_up_mailbox" text,
	"sign_up_domain" text,
	"join_role_id" uuid,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	"created_by_actor_id" uuid NOT NULL,
	CONSTRAINT "organization_settings_organization_id_id_unique" UNIQUE("organization_id","id"),
	CONSTRAINT "organization_settings_organization_id_unique" UNIQUE("organization_id"),
	CONSTRAINT "organization_settings_sign_up_id_unique" UNIQUE("sign_up_id"),
	CONSTRAINT "organization_settings_teams_tenant_state_nonce_unique" UNIQUE("teams_tenant_state_nonce"),
	CONSTRAINT "organization_settings_sign_up_check" CHECK (("organization_settings"."sign_up_id" IS NULL) = ("organization_settings"."sign_up_identity" IS NULL) AND ("organization_settings"."sign_up_id" IS NULL) = ("organization_settings"."sign_up_mailbox" IS NULL)),
	CONSTRAINT "organization_settings_checks_ceiling_check" CHECK ("organization_settings"."checks_ceiling" in ('off', 'advise', 'require', 'decide')),
	CONSTRAINT "organization_settings_profile_ceiling_seen_check" CHECK ("organization_settings"."profile_ceiling_seen" in ('off', 'advise', 'require', 'decide')),
	CONSTRAINT "organization_settings_calendar_holidays_check" CHECK ("organization_settings"."calendar_holidays" in ('us_federal', 'us_federal_dc', 'none')),
	CONSTRAINT "organization_settings_meeting_capture_check" CHECK ("organization_settings"."meeting_capture" in ('off', 'notes', 'transcript')),
	CONSTRAINT "organization_settings_meeting_ai_check" CHECK ("organization_settings"."meeting_ai" in ('off', 'on')),
	CONSTRAINT "organization_settings_meeting_acknowledgement_check" CHECK ("organization_settings"."meeting_acknowledgement" in ('announcement', 'members_click', 'all_explicit')),
	CONSTRAINT "organization_settings_default_home_view_check" CHECK ("organization_settings"."default_home_view" in ('inbox', 'work', 'project', 'view')),
	CONSTRAINT "organization_settings_default_home_view_target_check" CHECK (("organization_settings"."default_home_view" IN ('project', 'view')) = ("organization_settings"."default_home_view_target_id" IS NOT NULL)),
	CONSTRAINT "organization_settings_meeting_notice_length_check" CHECK (length("organization_settings"."meeting_notice_text") <= 2000),
	CONSTRAINT "organization_settings_calendar_working_days_check" CHECK ("organization_settings"."calendar_working_days" <@ '{0,1,2,3,4,5,6}'::smallint[] and cardinality("organization_settings"."calendar_working_days") between 1 and 7),
	CONSTRAINT "organization_settings_calendar_time_zone_check" CHECK (length("organization_settings"."calendar_time_zone") between 1 and 64),
	CONSTRAINT "organization_settings_reminders_check" CHECK ("organization_settings"."reminder_first_after_days" between 1 and 365 and "organization_settings"."reminder_every_days" between 1 and 365 and "organization_settings"."reminder_warn_before_days" between 0 and 365 and "organization_settings"."reminder_max" between 0 and 20),
	CONSTRAINT "organization_settings_case_mailbox_check" CHECK ("organization_settings"."case_mailbox" ~ '^[a-z0-9._%-]{1,64}@[a-z0-9.-]{1,253}$'),
	CONSTRAINT "organization_settings_teams_tenant_check" CHECK ("organization_settings"."teams_tenant_id" ~ '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$'),
	CONSTRAINT "organization_settings_teams_tenant_claim_check" CHECK (("organization_settings"."teams_tenant_id" IS NULL) = ("organization_settings"."teams_tenant_claimed_at" IS NULL) AND ("organization_settings"."teams_tenant_id" IS NULL) = ("organization_settings"."teams_tenant_claimed_by_actor_id" IS NULL)),
	CONSTRAINT "organization_settings_reminders_together" CHECK (num_nulls("organization_settings"."reminder_first_after_days", "organization_settings"."reminder_every_days", "organization_settings"."reminder_warn_before_days", "organization_settings"."reminder_max") IN (0, 4))
);
--> statement-breakpoint
CREATE TABLE "organizations" (
	"id" uuid PRIMARY KEY NOT NULL,
	"name" text NOT NULL,
	"short_name" text,
	"slug" text NOT NULL,
	"system_actor_id" uuid NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"created_by_actor_id" uuid NOT NULL,
	CONSTRAINT "organizations_slug_unique" UNIQUE("slug")
);
--> statement-breakpoint
CREATE TABLE "projects" (
	"id" uuid PRIMARY KEY NOT NULL,
	"organization_id" uuid NOT NULL,
	"name" text NOT NULL,
	"slug" text NOT NULL,
	"next_case_number" integer DEFAULT 1 NOT NULL,
	"archived_at" timestamp with time zone,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	"created_by_actor_id" uuid NOT NULL,
	CONSTRAINT "projects_organization_id_id_unique" UNIQUE("organization_id","id"),
	CONSTRAINT "projects_organization_id_slug_unique" UNIQUE("organization_id","slug")
);
--> statement-breakpoint
CREATE TABLE "role_grants" (
	"id" uuid PRIMARY KEY NOT NULL,
	"organization_id" uuid NOT NULL,
	"member_id" uuid NOT NULL,
	"role_id" uuid NOT NULL,
	"project_id" uuid,
	"revoked_at" timestamp with time zone,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	"created_by_actor_id" uuid NOT NULL,
	CONSTRAINT "role_grants_organization_id_id_unique" UNIQUE("organization_id","id")
);
--> statement-breakpoint
CREATE TABLE "roles" (
	"id" uuid PRIMARY KEY NOT NULL,
	"organization_id" uuid NOT NULL,
	"name" text NOT NULL,
	"permissions" text[] DEFAULT '{}'::text[] NOT NULL,
	"is_builtin" boolean DEFAULT false NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"created_by_actor_id" uuid NOT NULL,
	CONSTRAINT "roles_organization_id_id_unique" UNIQUE("organization_id","id"),
	CONSTRAINT "roles_organization_id_name_unique" UNIQUE("organization_id","name")
);
--> statement-breakpoint
ALTER TABLE "case_callbacks" ADD CONSTRAINT "case_callbacks_organization_id_organizations_id_fk" FOREIGN KEY ("organization_id") REFERENCES "public"."organizations"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "case_callbacks" ADD CONSTRAINT "case_callbacks_created_by_actor_id_fk" FOREIGN KEY ("organization_id","created_by_actor_id") REFERENCES "public"."actors"("organization_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "case_callbacks" ADD CONSTRAINT "case_callbacks_project_fk" FOREIGN KEY ("organization_id","project_id") REFERENCES "public"."projects"("organization_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "case_callbacks" ADD CONSTRAINT "case_callbacks_case_id_fk" FOREIGN KEY ("organization_id","case_id") REFERENCES "public"."cases"("organization_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "case_callbacks" ADD CONSTRAINT "case_callbacks_installation_id_fk" FOREIGN KEY ("organization_id","installation_id") REFERENCES "public"."installations"("organization_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "installation_tokens" ADD CONSTRAINT "installation_tokens_organization_id_organizations_id_fk" FOREIGN KEY ("organization_id") REFERENCES "public"."organizations"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "installation_tokens" ADD CONSTRAINT "installation_tokens_created_by_actor_id_fk" FOREIGN KEY ("organization_id","created_by_actor_id") REFERENCES "public"."actors"("organization_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "installation_tokens" ADD CONSTRAINT "installation_tokens_installation_id_fk" FOREIGN KEY ("organization_id","installation_id") REFERENCES "public"."installations"("organization_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "installations" ADD CONSTRAINT "installations_organization_id_organizations_id_fk" FOREIGN KEY ("organization_id") REFERENCES "public"."organizations"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "installations" ADD CONSTRAINT "installations_created_by_actor_id_fk" FOREIGN KEY ("organization_id","created_by_actor_id") REFERENCES "public"."actors"("organization_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "installations" ADD CONSTRAINT "installations_actor_id_fk" FOREIGN KEY ("organization_id","actor_id") REFERENCES "public"."actors"("organization_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "installations" ADD CONSTRAINT "installations_approved_by_actor_id_fk" FOREIGN KEY ("organization_id","approved_by_actor_id") REFERENCES "public"."actors"("organization_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "installations" ADD CONSTRAINT "installations_uninstalled_by_actor_id_fk" FOREIGN KEY ("organization_id","uninstalled_by_actor_id") REFERENCES "public"."actors"("organization_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "signing_secrets" ADD CONSTRAINT "signing_secrets_organization_id_organizations_id_fk" FOREIGN KEY ("organization_id") REFERENCES "public"."organizations"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "signing_secrets" ADD CONSTRAINT "signing_secrets_created_by_actor_id_fk" FOREIGN KEY ("organization_id","created_by_actor_id") REFERENCES "public"."actors"("organization_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "signing_secrets" ADD CONSTRAINT "signing_secrets_webhook_id_fk" FOREIGN KEY ("organization_id","webhook_id") REFERENCES "public"."webhooks"("organization_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "signing_secrets" ADD CONSTRAINT "signing_secrets_installation_id_fk" FOREIGN KEY ("organization_id","installation_id") REFERENCES "public"."installations"("organization_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "webhook_deliveries" ADD CONSTRAINT "webhook_deliveries_organization_id_organizations_id_fk" FOREIGN KEY ("organization_id") REFERENCES "public"."organizations"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "webhook_deliveries" ADD CONSTRAINT "webhook_deliveries_created_by_actor_id_fk" FOREIGN KEY ("organization_id","created_by_actor_id") REFERENCES "public"."actors"("organization_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "webhook_deliveries" ADD CONSTRAINT "webhook_deliveries_webhook_id_fk" FOREIGN KEY ("organization_id","webhook_id") REFERENCES "public"."webhooks"("organization_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "webhook_deliveries" ADD CONSTRAINT "webhook_deliveries_case_callback_id_fk" FOREIGN KEY ("organization_id","case_callback_id") REFERENCES "public"."case_callbacks"("organization_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "webhook_delivery_attempts" ADD CONSTRAINT "webhook_delivery_attempts_organization_id_organizations_id_fk" FOREIGN KEY ("organization_id") REFERENCES "public"."organizations"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "webhook_delivery_attempts" ADD CONSTRAINT "webhook_delivery_attempts_created_by_actor_id_fk" FOREIGN KEY ("organization_id","created_by_actor_id") REFERENCES "public"."actors"("organization_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "webhook_delivery_attempts" ADD CONSTRAINT "webhook_delivery_attempts_delivery_id_fk" FOREIGN KEY ("organization_id","delivery_id") REFERENCES "public"."webhook_deliveries"("organization_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "webhook_delivery_attempts" ADD CONSTRAINT "webhook_delivery_attempts_requested_by_actor_id_fk" FOREIGN KEY ("organization_id","requested_by_actor_id") REFERENCES "public"."actors"("organization_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "webhooks" ADD CONSTRAINT "webhooks_organization_id_organizations_id_fk" FOREIGN KEY ("organization_id") REFERENCES "public"."organizations"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "webhooks" ADD CONSTRAINT "webhooks_created_by_actor_id_fk" FOREIGN KEY ("organization_id","created_by_actor_id") REFERENCES "public"."actors"("organization_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "webhooks" ADD CONSTRAINT "webhooks_owner_actor_id_fk" FOREIGN KEY ("organization_id","owner_actor_id") REFERENCES "public"."actors"("organization_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "webhooks" ADD CONSTRAINT "webhooks_deleted_by_actor_id_fk" FOREIGN KEY ("organization_id","deleted_by_actor_id") REFERENCES "public"."actors"("organization_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "webhooks" ADD CONSTRAINT "webhooks_installation_id_fk" FOREIGN KEY ("organization_id","installation_id") REFERENCES "public"."installations"("organization_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "case_briefs" ADD CONSTRAINT "case_briefs_organization_id_organizations_id_fk" FOREIGN KEY ("organization_id") REFERENCES "public"."organizations"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "case_briefs" ADD CONSTRAINT "case_briefs_created_by_actor_id_fk" FOREIGN KEY ("organization_id","created_by_actor_id") REFERENCES "public"."actors"("organization_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "case_briefs" ADD CONSTRAINT "case_briefs_project_fk" FOREIGN KEY ("organization_id","project_id") REFERENCES "public"."projects"("organization_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "case_briefs" ADD CONSTRAINT "case_briefs_case_id_fk" FOREIGN KEY ("organization_id","case_id") REFERENCES "public"."cases"("organization_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "case_briefs" ADD CONSTRAINT "case_briefs_draft_id_fk" FOREIGN KEY ("organization_id","draft_id") REFERENCES "public"."drafts"("organization_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "case_briefs" ADD CONSTRAINT "case_briefs_meeting_id_fk" FOREIGN KEY ("organization_id","meeting_id") REFERENCES "public"."meetings"("organization_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "case_briefs" ADD CONSTRAINT "case_briefs_source_meeting_id_fk" FOREIGN KEY ("organization_id","source_meeting_id") REFERENCES "public"."meetings"("organization_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "case_briefs" ADD CONSTRAINT "case_briefs_owner_actor_id_fk" FOREIGN KEY ("organization_id","owner_actor_id") REFERENCES "public"."actors"("organization_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "conversation_turns" ADD CONSTRAINT "conversation_turns_organization_id_organizations_id_fk" FOREIGN KEY ("organization_id") REFERENCES "public"."organizations"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "conversation_turns" ADD CONSTRAINT "conversation_turns_created_by_actor_id_fk" FOREIGN KEY ("organization_id","created_by_actor_id") REFERENCES "public"."actors"("organization_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "conversation_turns" ADD CONSTRAINT "conversation_turns_conversation_id_fk" FOREIGN KEY ("organization_id","conversation_id") REFERENCES "public"."conversations"("organization_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "conversations" ADD CONSTRAINT "conversations_organization_id_organizations_id_fk" FOREIGN KEY ("organization_id") REFERENCES "public"."organizations"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "conversations" ADD CONSTRAINT "conversations_created_by_actor_id_fk" FOREIGN KEY ("organization_id","created_by_actor_id") REFERENCES "public"."actors"("organization_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "conversations" ADD CONSTRAINT "conversations_owner_actor_id_fk" FOREIGN KEY ("organization_id","owner_actor_id") REFERENCES "public"."actors"("organization_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "attribute_archive_periods" ADD CONSTRAINT "attribute_archive_periods_organization_id_organizations_id_fk" FOREIGN KEY ("organization_id") REFERENCES "public"."organizations"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "attribute_archive_periods" ADD CONSTRAINT "attribute_archive_periods_created_by_actor_id_fk" FOREIGN KEY ("organization_id","created_by_actor_id") REFERENCES "public"."actors"("organization_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "attribute_archive_periods" ADD CONSTRAINT "attribute_archive_periods_project_fk" FOREIGN KEY ("organization_id","project_id") REFERENCES "public"."projects"("organization_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "attribute_archive_periods" ADD CONSTRAINT "attribute_archive_periods_attribute_id_fk" FOREIGN KEY ("organization_id","attribute_id") REFERENCES "public"."attributes"("organization_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "attributes" ADD CONSTRAINT "attributes_organization_id_organizations_id_fk" FOREIGN KEY ("organization_id") REFERENCES "public"."organizations"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "attributes" ADD CONSTRAINT "attributes_created_by_actor_id_fk" FOREIGN KEY ("organization_id","created_by_actor_id") REFERENCES "public"."actors"("organization_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "attributes" ADD CONSTRAINT "attributes_project_fk" FOREIGN KEY ("organization_id","project_id") REFERENCES "public"."projects"("organization_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "attributes" ADD CONSTRAINT "attributes_object_id_fk" FOREIGN KEY ("organization_id","object_id") REFERENCES "public"."objects"("organization_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "attributes" ADD CONSTRAINT "attributes_process_id_fk" FOREIGN KEY ("organization_id","process_id") REFERENCES "public"."processes"("organization_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "object_namings" ADD CONSTRAINT "object_namings_organization_id_organizations_id_fk" FOREIGN KEY ("organization_id") REFERENCES "public"."organizations"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "object_namings" ADD CONSTRAINT "object_namings_created_by_actor_id_fk" FOREIGN KEY ("organization_id","created_by_actor_id") REFERENCES "public"."actors"("organization_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "object_namings" ADD CONSTRAINT "object_namings_project_fk" FOREIGN KEY ("organization_id","project_id") REFERENCES "public"."projects"("organization_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "object_namings" ADD CONSTRAINT "object_namings_object_id_fk" FOREIGN KEY ("organization_id","object_id") REFERENCES "public"."objects"("organization_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "object_namings" ADD CONSTRAINT "object_namings_object_attribute_fk" FOREIGN KEY ("object_id","attribute_id") REFERENCES "public"."attributes"("object_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "audit_package_cases" ADD CONSTRAINT "audit_package_cases_organization_id_organizations_id_fk" FOREIGN KEY ("organization_id") REFERENCES "public"."organizations"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "audit_package_cases" ADD CONSTRAINT "audit_package_cases_created_by_actor_id_fk" FOREIGN KEY ("organization_id","created_by_actor_id") REFERENCES "public"."actors"("organization_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "audit_package_cases" ADD CONSTRAINT "audit_package_cases_project_fk" FOREIGN KEY ("organization_id","project_id") REFERENCES "public"."projects"("organization_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "audit_package_cases" ADD CONSTRAINT "audit_package_cases_audit_package_id_fk" FOREIGN KEY ("organization_id","audit_package_id") REFERENCES "public"."audit_packages"("organization_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "audit_package_cases" ADD CONSTRAINT "audit_package_cases_case_id_fk" FOREIGN KEY ("organization_id","case_id") REFERENCES "public"."cases"("organization_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "audit_package_renewals" ADD CONSTRAINT "audit_package_renewals_organization_id_organizations_id_fk" FOREIGN KEY ("organization_id") REFERENCES "public"."organizations"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "audit_package_renewals" ADD CONSTRAINT "audit_package_renewals_created_by_actor_id_fk" FOREIGN KEY ("organization_id","created_by_actor_id") REFERENCES "public"."actors"("organization_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "audit_package_renewals" ADD CONSTRAINT "audit_package_renewals_project_fk" FOREIGN KEY ("organization_id","project_id") REFERENCES "public"."projects"("organization_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "audit_package_renewals" ADD CONSTRAINT "audit_package_renewals_audit_package_id_fk" FOREIGN KEY ("organization_id","audit_package_id") REFERENCES "public"."audit_packages"("organization_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "audit_package_renewals" ADD CONSTRAINT "audit_package_renewals_file_id_fk" FOREIGN KEY ("organization_id","file_id") REFERENCES "public"."files"("organization_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "audit_packages" ADD CONSTRAINT "audit_packages_organization_id_organizations_id_fk" FOREIGN KEY ("organization_id") REFERENCES "public"."organizations"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "audit_packages" ADD CONSTRAINT "audit_packages_created_by_actor_id_fk" FOREIGN KEY ("organization_id","created_by_actor_id") REFERENCES "public"."actors"("organization_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "audit_packages" ADD CONSTRAINT "audit_packages_project_fk" FOREIGN KEY ("organization_id","project_id") REFERENCES "public"."projects"("organization_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "audit_packages" ADD CONSTRAINT "audit_packages_case_id_fk" FOREIGN KEY ("organization_id","case_id") REFERENCES "public"."cases"("organization_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "audit_packages" ADD CONSTRAINT "audit_packages_file_id_fk" FOREIGN KEY ("organization_id","file_id") REFERENCES "public"."files"("organization_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "audit_packages" ADD CONSTRAINT "audit_packages_export_id_fk" FOREIGN KEY ("organization_id","export_id") REFERENCES "public"."exports"("organization_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "exports" ADD CONSTRAINT "exports_organization_id_organizations_id_fk" FOREIGN KEY ("organization_id") REFERENCES "public"."organizations"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "exports" ADD CONSTRAINT "exports_created_by_actor_id_fk" FOREIGN KEY ("organization_id","created_by_actor_id") REFERENCES "public"."actors"("organization_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "exports" ADD CONSTRAINT "exports_file_id_fk" FOREIGN KEY ("organization_id","file_id") REFERENCES "public"."files"("organization_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "assignment_notices" ADD CONSTRAINT "assignment_notices_organization_id_organizations_id_fk" FOREIGN KEY ("organization_id") REFERENCES "public"."organizations"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "assignment_notices" ADD CONSTRAINT "assignment_notices_created_by_actor_id_fk" FOREIGN KEY ("organization_id","created_by_actor_id") REFERENCES "public"."actors"("organization_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "assignment_notices" ADD CONSTRAINT "assignment_notices_project_fk" FOREIGN KEY ("organization_id","project_id") REFERENCES "public"."projects"("organization_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "assignment_notices" ADD CONSTRAINT "assignment_notices_case_id_fk" FOREIGN KEY ("organization_id","case_id") REFERENCES "public"."cases"("organization_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "assignment_notices" ADD CONSTRAINT "assignment_notices_assignment_id_fk" FOREIGN KEY ("organization_id","assignment_id") REFERENCES "public"."assignments"("organization_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "assignments" ADD CONSTRAINT "assignments_organization_id_organizations_id_fk" FOREIGN KEY ("organization_id") REFERENCES "public"."organizations"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "assignments" ADD CONSTRAINT "assignments_created_by_actor_id_fk" FOREIGN KEY ("organization_id","created_by_actor_id") REFERENCES "public"."actors"("organization_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "assignments" ADD CONSTRAINT "assignments_project_fk" FOREIGN KEY ("organization_id","project_id") REFERENCES "public"."projects"("organization_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "assignments" ADD CONSTRAINT "assignments_case_id_fk" FOREIGN KEY ("organization_id","case_id") REFERENCES "public"."cases"("organization_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "assignments" ADD CONSTRAINT "assignments_case_requirement_id_fk" FOREIGN KEY ("organization_id","case_requirement_id") REFERENCES "public"."case_requirements"("organization_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "assignments" ADD CONSTRAINT "assignments_assignee_actor_id_fk" FOREIGN KEY ("organization_id","assignee_actor_id") REFERENCES "public"."actors"("organization_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "assignments" ADD CONSTRAINT "assignments_completed_by_history_id_fk" FOREIGN KEY ("organization_id","completed_by_history_id") REFERENCES "public"."case_history"("organization_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "attribute_values" ADD CONSTRAINT "attribute_values_organization_id_organizations_id_fk" FOREIGN KEY ("organization_id") REFERENCES "public"."organizations"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "attribute_values" ADD CONSTRAINT "attribute_values_created_by_actor_id_fk" FOREIGN KEY ("organization_id","created_by_actor_id") REFERENCES "public"."actors"("organization_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "attribute_values" ADD CONSTRAINT "attribute_values_project_fk" FOREIGN KEY ("organization_id","project_id") REFERENCES "public"."projects"("organization_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "attribute_values" ADD CONSTRAINT "attribute_values_attribute_id_fk" FOREIGN KEY ("organization_id","attribute_id") REFERENCES "public"."attributes"("organization_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "attribute_values" ADD CONSTRAINT "attribute_values_record_id_fk" FOREIGN KEY ("organization_id","record_id") REFERENCES "public"."records"("organization_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "attribute_values" ADD CONSTRAINT "attribute_values_case_id_fk" FOREIGN KEY ("organization_id","case_id") REFERENCES "public"."cases"("organization_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "attribute_values" ADD CONSTRAINT "attribute_values_history_id_fk" FOREIGN KEY ("organization_id","history_id") REFERENCES "public"."case_history"("organization_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "case_opens" ADD CONSTRAINT "case_opens_organization_id_organizations_id_fk" FOREIGN KEY ("organization_id") REFERENCES "public"."organizations"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "case_opens" ADD CONSTRAINT "case_opens_created_by_actor_id_fk" FOREIGN KEY ("organization_id","created_by_actor_id") REFERENCES "public"."actors"("organization_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "case_opens" ADD CONSTRAINT "case_opens_project_fk" FOREIGN KEY ("organization_id","project_id") REFERENCES "public"."projects"("organization_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "case_opens" ADD CONSTRAINT "case_opens_case_id_fk" FOREIGN KEY ("organization_id","case_id") REFERENCES "public"."cases"("organization_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "case_opens" ADD CONSTRAINT "case_opens_assignment_id_fk" FOREIGN KEY ("organization_id","assignment_id") REFERENCES "public"."assignments"("organization_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "case_opens" ADD CONSTRAINT "case_opens_document_version_id_fk" FOREIGN KEY ("organization_id","document_id","document_version_id") REFERENCES "public"."document_versions"("organization_id","document_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "case_opens" ADD CONSTRAINT "case_opens_actor_id_fk" FOREIGN KEY ("organization_id","actor_id") REFERENCES "public"."actors"("organization_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "case_requirements" ADD CONSTRAINT "case_requirements_organization_id_organizations_id_fk" FOREIGN KEY ("organization_id") REFERENCES "public"."organizations"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "case_requirements" ADD CONSTRAINT "case_requirements_created_by_actor_id_fk" FOREIGN KEY ("organization_id","created_by_actor_id") REFERENCES "public"."actors"("organization_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "case_requirements" ADD CONSTRAINT "case_requirements_project_fk" FOREIGN KEY ("organization_id","project_id") REFERENCES "public"."projects"("organization_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "case_requirements" ADD CONSTRAINT "case_requirements_case_id_fk" FOREIGN KEY ("organization_id","case_id") REFERENCES "public"."cases"("organization_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "case_requirements" ADD CONSTRAINT "case_requirements_created_by_history_id_fk" FOREIGN KEY ("organization_id","created_by_history_id") REFERENCES "public"."case_history"("organization_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "case_requirements" ADD CONSTRAINT "case_requirements_closed_by_history_id_fk" FOREIGN KEY ("organization_id","closed_by_history_id") REFERENCES "public"."case_history"("organization_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "decisions" ADD CONSTRAINT "decisions_organization_id_organizations_id_fk" FOREIGN KEY ("organization_id") REFERENCES "public"."organizations"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "decisions" ADD CONSTRAINT "decisions_created_by_actor_id_fk" FOREIGN KEY ("organization_id","created_by_actor_id") REFERENCES "public"."actors"("organization_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "decisions" ADD CONSTRAINT "decisions_project_fk" FOREIGN KEY ("organization_id","project_id") REFERENCES "public"."projects"("organization_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "decisions" ADD CONSTRAINT "decisions_case_id_fk" FOREIGN KEY ("organization_id","case_id") REFERENCES "public"."cases"("organization_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "decisions" ADD CONSTRAINT "decisions_case_requirement_id_fk" FOREIGN KEY ("organization_id","case_requirement_id") REFERENCES "public"."case_requirements"("organization_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "decisions" ADD CONSTRAINT "decisions_history_id_fk" FOREIGN KEY ("organization_id","history_id") REFERENCES "public"."case_history"("organization_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "decisions" ADD CONSTRAINT "decisions_actor_id_fk" FOREIGN KEY ("organization_id","actor_id") REFERENCES "public"."actors"("organization_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "decisions" ADD CONSTRAINT "decisions_on_behalf_of_actor_id_fk" FOREIGN KEY ("organization_id","on_behalf_of_actor_id") REFERENCES "public"."actors"("organization_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "decisions" ADD CONSTRAINT "decisions_superseded_by_history_id_fk" FOREIGN KEY ("organization_id","superseded_by_history_id") REFERENCES "public"."case_history"("organization_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "decisions" ADD CONSTRAINT "decisions_reconfirms_decision_id_fk" FOREIGN KEY ("organization_id","reconfirms_decision_id") REFERENCES "public"."decisions"("organization_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "delegations" ADD CONSTRAINT "delegations_organization_id_organizations_id_fk" FOREIGN KEY ("organization_id") REFERENCES "public"."organizations"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "delegations" ADD CONSTRAINT "delegations_created_by_actor_id_fk" FOREIGN KEY ("organization_id","created_by_actor_id") REFERENCES "public"."actors"("organization_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "delegations" ADD CONSTRAINT "delegations_project_fk" FOREIGN KEY ("organization_id","project_id") REFERENCES "public"."projects"("organization_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "delegations" ADD CONSTRAINT "delegations_from_actor_id_fk" FOREIGN KEY ("organization_id","from_actor_id") REFERENCES "public"."actors"("organization_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "delegations" ADD CONSTRAINT "delegations_to_actor_id_fk" FOREIGN KEY ("organization_id","to_actor_id") REFERENCES "public"."actors"("organization_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "evidence" ADD CONSTRAINT "evidence_organization_id_organizations_id_fk" FOREIGN KEY ("organization_id") REFERENCES "public"."organizations"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "evidence" ADD CONSTRAINT "evidence_created_by_actor_id_fk" FOREIGN KEY ("organization_id","created_by_actor_id") REFERENCES "public"."actors"("organization_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "evidence" ADD CONSTRAINT "evidence_project_fk" FOREIGN KEY ("organization_id","project_id") REFERENCES "public"."projects"("organization_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "evidence" ADD CONSTRAINT "evidence_case_id_fk" FOREIGN KEY ("organization_id","case_id") REFERENCES "public"."cases"("organization_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "evidence" ADD CONSTRAINT "evidence_case_requirement_id_fk" FOREIGN KEY ("organization_id","case_requirement_id") REFERENCES "public"."case_requirements"("organization_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "evidence" ADD CONSTRAINT "evidence_document_version_id_fk" FOREIGN KEY ("organization_id","document_id","document_version_id") REFERENCES "public"."document_versions"("organization_id","document_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "evidence" ADD CONSTRAINT "evidence_form_response_id_fk" FOREIGN KEY ("organization_id","form_response_id") REFERENCES "public"."form_responses"("organization_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "evidence" ADD CONSTRAINT "evidence_supersedes_evidence_id_fk" FOREIGN KEY ("organization_id","supersedes_evidence_id") REFERENCES "public"."evidence"("organization_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "evidence" ADD CONSTRAINT "evidence_history_id_fk" FOREIGN KEY ("organization_id","history_id") REFERENCES "public"."case_history"("organization_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "case_history" ADD CONSTRAINT "case_history_organization_id_organizations_id_fk" FOREIGN KEY ("organization_id") REFERENCES "public"."organizations"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "case_history" ADD CONSTRAINT "case_history_created_by_actor_id_fk" FOREIGN KEY ("organization_id","created_by_actor_id") REFERENCES "public"."actors"("organization_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "case_history" ADD CONSTRAINT "case_history_project_fk" FOREIGN KEY ("organization_id","project_id") REFERENCES "public"."projects"("organization_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "case_history" ADD CONSTRAINT "case_history_case_id_fk" FOREIGN KEY ("organization_id","case_id") REFERENCES "public"."cases"("organization_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "case_history" ADD CONSTRAINT "case_history_process_version_id_fk" FOREIGN KEY ("organization_id","process_version_id") REFERENCES "public"."process_versions"("organization_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "case_history" ADD CONSTRAINT "case_history_actor_id_fk" FOREIGN KEY ("organization_id","actor_id") REFERENCES "public"."actors"("organization_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "case_history" ADD CONSTRAINT "case_history_on_behalf_of_actor_id_fk" FOREIGN KEY ("organization_id","on_behalf_of_actor_id") REFERENCES "public"."actors"("organization_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "case_history" ADD CONSTRAINT "case_history_subject_actor_id_fk" FOREIGN KEY ("organization_id","subject_actor_id") REFERENCES "public"."actors"("organization_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "case_participants" ADD CONSTRAINT "case_participants_organization_id_organizations_id_fk" FOREIGN KEY ("organization_id") REFERENCES "public"."organizations"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "case_participants" ADD CONSTRAINT "case_participants_created_by_actor_id_fk" FOREIGN KEY ("organization_id","created_by_actor_id") REFERENCES "public"."actors"("organization_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "case_participants" ADD CONSTRAINT "case_participants_project_fk" FOREIGN KEY ("organization_id","project_id") REFERENCES "public"."projects"("organization_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "case_participants" ADD CONSTRAINT "case_participants_case_id_fk" FOREIGN KEY ("organization_id","case_id") REFERENCES "public"."cases"("organization_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "case_participants" ADD CONSTRAINT "case_participants_actor_id_fk" FOREIGN KEY ("organization_id","actor_id") REFERENCES "public"."actors"("organization_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "cases" ADD CONSTRAINT "cases_organization_id_organizations_id_fk" FOREIGN KEY ("organization_id") REFERENCES "public"."organizations"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "cases" ADD CONSTRAINT "cases_created_by_actor_id_fk" FOREIGN KEY ("organization_id","created_by_actor_id") REFERENCES "public"."actors"("organization_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "cases" ADD CONSTRAINT "cases_project_fk" FOREIGN KEY ("organization_id","project_id") REFERENCES "public"."projects"("organization_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "cases" ADD CONSTRAINT "cases_process_id_fk" FOREIGN KEY ("organization_id","process_id") REFERENCES "public"."processes"("organization_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "cases" ADD CONSTRAINT "cases_process_version_id_fk" FOREIGN KEY ("organization_id","process_version_id") REFERENCES "public"."process_versions"("organization_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "cases" ADD CONSTRAINT "cases_record_id_fk" FOREIGN KEY ("organization_id","record_id") REFERENCES "public"."records"("organization_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "cases" ADD CONSTRAINT "cases_intake_form_response_id_fk" FOREIGN KEY ("organization_id","intake_form_response_id") REFERENCES "public"."form_responses"("organization_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "cases" ADD CONSTRAINT "cases_requested_for_actor_id_fk" FOREIGN KEY ("organization_id","requested_for_actor_id") REFERENCES "public"."actors"("organization_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "chat_cards" ADD CONSTRAINT "chat_cards_organization_id_organizations_id_fk" FOREIGN KEY ("organization_id") REFERENCES "public"."organizations"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "chat_cards" ADD CONSTRAINT "chat_cards_created_by_actor_id_fk" FOREIGN KEY ("organization_id","created_by_actor_id") REFERENCES "public"."actors"("organization_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "chat_cards" ADD CONSTRAINT "chat_cards_project_fk" FOREIGN KEY ("organization_id","project_id") REFERENCES "public"."projects"("organization_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "chat_cards" ADD CONSTRAINT "chat_cards_case_id_fk" FOREIGN KEY ("organization_id","case_id") REFERENCES "public"."cases"("organization_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "chat_cards" ADD CONSTRAINT "chat_cards_assignment_id_fk" FOREIGN KEY ("organization_id","assignment_id") REFERENCES "public"."assignments"("organization_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "chat_cards" ADD CONSTRAINT "chat_cards_chat_identity_id_fk" FOREIGN KEY ("organization_id","chat_identity_id") REFERENCES "public"."chat_identities"("organization_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "chat_cards" ADD CONSTRAINT "chat_cards_actor_id_fk" FOREIGN KEY ("organization_id","actor_id") REFERENCES "public"."actors"("organization_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "chat_identities" ADD CONSTRAINT "chat_identities_organization_id_organizations_id_fk" FOREIGN KEY ("organization_id") REFERENCES "public"."organizations"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "chat_identities" ADD CONSTRAINT "chat_identities_created_by_actor_id_fk" FOREIGN KEY ("organization_id","created_by_actor_id") REFERENCES "public"."actors"("organization_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "chat_identities" ADD CONSTRAINT "chat_identities_actor_id_fk" FOREIGN KEY ("organization_id","actor_id") REFERENCES "public"."actors"("organization_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "chat_interactions" ADD CONSTRAINT "chat_interactions_organization_id_organizations_id_fk" FOREIGN KEY ("organization_id") REFERENCES "public"."organizations"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "chat_interactions" ADD CONSTRAINT "chat_interactions_created_by_actor_id_fk" FOREIGN KEY ("organization_id","created_by_actor_id") REFERENCES "public"."actors"("organization_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "chat_interactions" ADD CONSTRAINT "chat_interactions_project_fk" FOREIGN KEY ("organization_id","project_id") REFERENCES "public"."projects"("organization_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "chat_interactions" ADD CONSTRAINT "chat_interactions_case_id_fk" FOREIGN KEY ("organization_id","case_id") REFERENCES "public"."cases"("organization_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "chat_interactions" ADD CONSTRAINT "chat_interactions_chat_card_id_fk" FOREIGN KEY ("organization_id","chat_card_id") REFERENCES "public"."chat_cards"("organization_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "chat_interactions" ADD CONSTRAINT "chat_interactions_actor_id_fk" FOREIGN KEY ("organization_id","actor_id") REFERENCES "public"."actors"("organization_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "chat_workspaces" ADD CONSTRAINT "chat_workspaces_organization_id_organizations_id_fk" FOREIGN KEY ("organization_id") REFERENCES "public"."organizations"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "chat_workspaces" ADD CONSTRAINT "chat_workspaces_created_by_actor_id_fk" FOREIGN KEY ("organization_id","created_by_actor_id") REFERENCES "public"."actors"("organization_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "chat_workspaces" ADD CONSTRAINT "chat_workspaces_revoked_by_actor_id_fk" FOREIGN KEY ("organization_id","revoked_by_actor_id") REFERENCES "public"."actors"("organization_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "check_run_allowances" ADD CONSTRAINT "check_run_allowances_organization_id_organizations_id_fk" FOREIGN KEY ("organization_id") REFERENCES "public"."organizations"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "check_run_allowances" ADD CONSTRAINT "check_run_allowances_created_by_actor_id_fk" FOREIGN KEY ("organization_id","created_by_actor_id") REFERENCES "public"."actors"("organization_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "check_run_allowances" ADD CONSTRAINT "check_run_allowances_actor_id_fk" FOREIGN KEY ("organization_id","actor_id") REFERENCES "public"."actors"("organization_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "check_runs" ADD CONSTRAINT "check_runs_organization_id_organizations_id_fk" FOREIGN KEY ("organization_id") REFERENCES "public"."organizations"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "check_runs" ADD CONSTRAINT "check_runs_created_by_actor_id_fk" FOREIGN KEY ("organization_id","created_by_actor_id") REFERENCES "public"."actors"("organization_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "check_runs" ADD CONSTRAINT "check_runs_project_fk" FOREIGN KEY ("organization_id","project_id") REFERENCES "public"."projects"("organization_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "check_runs" ADD CONSTRAINT "check_runs_process_id_fk" FOREIGN KEY ("organization_id","process_id") REFERENCES "public"."processes"("organization_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "check_runs" ADD CONSTRAINT "check_runs_process_version_id_fk" FOREIGN KEY ("organization_id","process_version_id") REFERENCES "public"."process_versions"("organization_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "check_runs" ADD CONSTRAINT "check_runs_case_id_fk" FOREIGN KEY ("organization_id","case_id") REFERENCES "public"."cases"("organization_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "check_runs" ADD CONSTRAINT "check_runs_case_requirement_id_fk" FOREIGN KEY ("organization_id","case_requirement_id") REFERENCES "public"."case_requirements"("organization_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "check_runs" ADD CONSTRAINT "check_runs_decision_id_fk" FOREIGN KEY ("organization_id","decision_id") REFERENCES "public"."decisions"("organization_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "access_codes" ADD CONSTRAINT "access_codes_organization_id_organizations_id_fk" FOREIGN KEY ("organization_id") REFERENCES "public"."organizations"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "access_codes" ADD CONSTRAINT "access_codes_created_by_actor_id_fk" FOREIGN KEY ("organization_id","created_by_actor_id") REFERENCES "public"."actors"("organization_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "access_codes" ADD CONSTRAINT "access_codes_project_fk" FOREIGN KEY ("organization_id","project_id") REFERENCES "public"."projects"("organization_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "access_codes" ADD CONSTRAINT "access_codes_case_id_fk" FOREIGN KEY ("organization_id","case_id") REFERENCES "public"."cases"("organization_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "access_codes" ADD CONSTRAINT "access_codes_actor_id_fk" FOREIGN KEY ("organization_id","actor_id") REFERENCES "public"."actors"("organization_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "audit_events" ADD CONSTRAINT "audit_events_organization_id_organizations_id_fk" FOREIGN KEY ("organization_id") REFERENCES "public"."organizations"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "audit_events" ADD CONSTRAINT "audit_events_created_by_actor_id_fk" FOREIGN KEY ("organization_id","created_by_actor_id") REFERENCES "public"."actors"("organization_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "audit_events" ADD CONSTRAINT "audit_events_actor_id_fk" FOREIGN KEY ("organization_id","actor_id") REFERENCES "public"."actors"("organization_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "audit_events" ADD CONSTRAINT "audit_events_affected_fk" FOREIGN KEY ("organization_id","affected_actor_id") REFERENCES "public"."actors"("organization_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "case_follows" ADD CONSTRAINT "case_follows_organization_id_organizations_id_fk" FOREIGN KEY ("organization_id") REFERENCES "public"."organizations"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "case_follows" ADD CONSTRAINT "case_follows_created_by_actor_id_fk" FOREIGN KEY ("organization_id","created_by_actor_id") REFERENCES "public"."actors"("organization_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "case_follows" ADD CONSTRAINT "case_follows_project_fk" FOREIGN KEY ("organization_id","project_id") REFERENCES "public"."projects"("organization_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "case_follows" ADD CONSTRAINT "case_follows_case_id_fk" FOREIGN KEY ("organization_id","case_id") REFERENCES "public"."cases"("organization_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "case_follows" ADD CONSTRAINT "case_follows_actor_id_fk" FOREIGN KEY ("organization_id","actor_id") REFERENCES "public"."actors"("organization_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "case_reads" ADD CONSTRAINT "case_reads_organization_id_organizations_id_fk" FOREIGN KEY ("organization_id") REFERENCES "public"."organizations"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "case_reads" ADD CONSTRAINT "case_reads_created_by_actor_id_fk" FOREIGN KEY ("organization_id","created_by_actor_id") REFERENCES "public"."actors"("organization_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "case_reads" ADD CONSTRAINT "case_reads_project_fk" FOREIGN KEY ("organization_id","project_id") REFERENCES "public"."projects"("organization_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "case_reads" ADD CONSTRAINT "case_reads_case_id_fk" FOREIGN KEY ("organization_id","case_id") REFERENCES "public"."cases"("organization_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "case_reads" ADD CONSTRAINT "case_reads_actor_id_fk" FOREIGN KEY ("organization_id","actor_id") REFERENCES "public"."actors"("organization_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "case_reminders" ADD CONSTRAINT "case_reminders_organization_id_organizations_id_fk" FOREIGN KEY ("organization_id") REFERENCES "public"."organizations"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "case_reminders" ADD CONSTRAINT "case_reminders_created_by_actor_id_fk" FOREIGN KEY ("organization_id","created_by_actor_id") REFERENCES "public"."actors"("organization_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "case_reminders" ADD CONSTRAINT "case_reminders_project_fk" FOREIGN KEY ("organization_id","project_id") REFERENCES "public"."projects"("organization_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "case_reminders" ADD CONSTRAINT "case_reminders_case_id_fk" FOREIGN KEY ("organization_id","case_id") REFERENCES "public"."cases"("organization_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "case_reminders" ADD CONSTRAINT "case_reminders_actor_id_fk" FOREIGN KEY ("organization_id","actor_id") REFERENCES "public"."actors"("organization_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "comment_resolutions" ADD CONSTRAINT "comment_resolutions_organization_id_organizations_id_fk" FOREIGN KEY ("organization_id") REFERENCES "public"."organizations"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "comment_resolutions" ADD CONSTRAINT "comment_resolutions_created_by_actor_id_fk" FOREIGN KEY ("organization_id","created_by_actor_id") REFERENCES "public"."actors"("organization_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "comment_resolutions" ADD CONSTRAINT "comment_resolutions_project_fk" FOREIGN KEY ("organization_id","project_id") REFERENCES "public"."projects"("organization_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "comment_resolutions" ADD CONSTRAINT "comment_resolutions_comment_id_fk" FOREIGN KEY ("organization_id","comment_id") REFERENCES "public"."comments"("organization_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "comment_resolutions" ADD CONSTRAINT "comment_resolutions_case_id_fk" FOREIGN KEY ("organization_id","case_id") REFERENCES "public"."cases"("organization_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "comment_resolutions" ADD CONSTRAINT "comment_resolutions_record_id_fk" FOREIGN KEY ("organization_id","record_id") REFERENCES "public"."records"("organization_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "comment_versions" ADD CONSTRAINT "comment_versions_organization_id_organizations_id_fk" FOREIGN KEY ("organization_id") REFERENCES "public"."organizations"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "comment_versions" ADD CONSTRAINT "comment_versions_created_by_actor_id_fk" FOREIGN KEY ("organization_id","created_by_actor_id") REFERENCES "public"."actors"("organization_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "comment_versions" ADD CONSTRAINT "comment_versions_project_fk" FOREIGN KEY ("organization_id","project_id") REFERENCES "public"."projects"("organization_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "comment_versions" ADD CONSTRAINT "comment_versions_comment_id_fk" FOREIGN KEY ("organization_id","comment_id") REFERENCES "public"."comments"("organization_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "comment_versions" ADD CONSTRAINT "comment_versions_case_id_fk" FOREIGN KEY ("organization_id","case_id") REFERENCES "public"."cases"("organization_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "comment_versions" ADD CONSTRAINT "comment_versions_record_id_fk" FOREIGN KEY ("organization_id","record_id") REFERENCES "public"."records"("organization_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "comments" ADD CONSTRAINT "comments_organization_id_organizations_id_fk" FOREIGN KEY ("organization_id") REFERENCES "public"."organizations"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "comments" ADD CONSTRAINT "comments_created_by_actor_id_fk" FOREIGN KEY ("organization_id","created_by_actor_id") REFERENCES "public"."actors"("organization_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "comments" ADD CONSTRAINT "comments_project_fk" FOREIGN KEY ("organization_id","project_id") REFERENCES "public"."projects"("organization_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "comments" ADD CONSTRAINT "comments_case_id_fk" FOREIGN KEY ("organization_id","case_id") REFERENCES "public"."cases"("organization_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "comments" ADD CONSTRAINT "comments_record_id_fk" FOREIGN KEY ("organization_id","record_id") REFERENCES "public"."records"("organization_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "comments" ADD CONSTRAINT "comments_parent_comment_id_fk" FOREIGN KEY ("organization_id","parent_comment_id") REFERENCES "public"."comments"("organization_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "comments" ADD CONSTRAINT "comments_author_actor_id_fk" FOREIGN KEY ("organization_id","author_actor_id") REFERENCES "public"."actors"("organization_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "comments" ADD CONSTRAINT "comments_deleted_by_actor_id_fk" FOREIGN KEY ("organization_id","deleted_by_actor_id") REFERENCES "public"."actors"("organization_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "delivery_failures" ADD CONSTRAINT "delivery_failures_organization_id_organizations_id_fk" FOREIGN KEY ("organization_id") REFERENCES "public"."organizations"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "delivery_failures" ADD CONSTRAINT "delivery_failures_created_by_actor_id_fk" FOREIGN KEY ("organization_id","created_by_actor_id") REFERENCES "public"."actors"("organization_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "delivery_failures" ADD CONSTRAINT "delivery_failures_project_fk" FOREIGN KEY ("organization_id","project_id") REFERENCES "public"."projects"("organization_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "delivery_failures" ADD CONSTRAINT "delivery_failures_case_id_fk" FOREIGN KEY ("organization_id","case_id") REFERENCES "public"."cases"("organization_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "delivery_failures" ADD CONSTRAINT "delivery_failures_assignment_id_fk" FOREIGN KEY ("organization_id","assignment_id") REFERENCES "public"."assignments"("organization_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "delivery_failures" ADD CONSTRAINT "delivery_failures_notification_id_fk" FOREIGN KEY ("organization_id","notification_id") REFERENCES "public"."notifications"("organization_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "delivery_failures" ADD CONSTRAINT "delivery_failures_actor_id_fk" FOREIGN KEY ("organization_id","actor_id") REFERENCES "public"."actors"("organization_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "email_addresses" ADD CONSTRAINT "email_addresses_organization_id_organizations_id_fk" FOREIGN KEY ("organization_id") REFERENCES "public"."organizations"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "email_addresses" ADD CONSTRAINT "email_addresses_created_by_actor_id_fk" FOREIGN KEY ("organization_id","created_by_actor_id") REFERENCES "public"."actors"("organization_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "email_addresses" ADD CONSTRAINT "email_addresses_notification_id_fk" FOREIGN KEY ("organization_id","notification_id") REFERENCES "public"."notifications"("organization_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "email_addresses" ADD CONSTRAINT "email_addresses_cleared_by_actor_id_fk" FOREIGN KEY ("organization_id","cleared_by_actor_id") REFERENCES "public"."actors"("organization_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "events" ADD CONSTRAINT "events_organization_id_organizations_id_fk" FOREIGN KEY ("organization_id") REFERENCES "public"."organizations"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "events" ADD CONSTRAINT "events_created_by_actor_id_fk" FOREIGN KEY ("organization_id","created_by_actor_id") REFERENCES "public"."actors"("organization_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "events" ADD CONSTRAINT "events_project_fk" FOREIGN KEY ("organization_id","project_id") REFERENCES "public"."projects"("organization_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "events" ADD CONSTRAINT "events_case_id_fk" FOREIGN KEY ("organization_id","case_id") REFERENCES "public"."cases"("organization_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "idempotency_keys" ADD CONSTRAINT "idempotency_keys_organization_id_organizations_id_fk" FOREIGN KEY ("organization_id") REFERENCES "public"."organizations"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "idempotency_keys" ADD CONSTRAINT "idempotency_keys_created_by_actor_id_fk" FOREIGN KEY ("organization_id","created_by_actor_id") REFERENCES "public"."actors"("organization_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "idempotency_keys" ADD CONSTRAINT "idempotency_keys_actor_id_fk" FOREIGN KEY ("organization_id","actor_id") REFERENCES "public"."actors"("organization_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "inbox_states" ADD CONSTRAINT "inbox_states_organization_id_organizations_id_fk" FOREIGN KEY ("organization_id") REFERENCES "public"."organizations"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "inbox_states" ADD CONSTRAINT "inbox_states_created_by_actor_id_fk" FOREIGN KEY ("organization_id","created_by_actor_id") REFERENCES "public"."actors"("organization_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "inbox_states" ADD CONSTRAINT "inbox_states_project_fk" FOREIGN KEY ("organization_id","project_id") REFERENCES "public"."projects"("organization_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "inbox_states" ADD CONSTRAINT "inbox_states_case_id_fk" FOREIGN KEY ("organization_id","case_id") REFERENCES "public"."cases"("organization_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "inbox_states" ADD CONSTRAINT "inbox_states_actor_id_fk" FOREIGN KEY ("organization_id","actor_id") REFERENCES "public"."actors"("organization_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "jobs" ADD CONSTRAINT "jobs_organization_id_organizations_id_fk" FOREIGN KEY ("organization_id") REFERENCES "public"."organizations"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "jobs" ADD CONSTRAINT "jobs_created_by_actor_id_fk" FOREIGN KEY ("organization_id","created_by_actor_id") REFERENCES "public"."actors"("organization_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "magic_links" ADD CONSTRAINT "magic_links_organization_id_organizations_id_fk" FOREIGN KEY ("organization_id") REFERENCES "public"."organizations"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "magic_links" ADD CONSTRAINT "magic_links_created_by_actor_id_fk" FOREIGN KEY ("organization_id","created_by_actor_id") REFERENCES "public"."actors"("organization_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "magic_links" ADD CONSTRAINT "magic_links_project_fk" FOREIGN KEY ("organization_id","project_id") REFERENCES "public"."projects"("organization_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "magic_links" ADD CONSTRAINT "magic_links_actor_id_fk" FOREIGN KEY ("organization_id","actor_id") REFERENCES "public"."actors"("organization_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "magic_links" ADD CONSTRAINT "magic_links_assignment_id_fk" FOREIGN KEY ("organization_id","assignment_id") REFERENCES "public"."assignments"("organization_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "notification_preferences" ADD CONSTRAINT "notification_preferences_organization_id_organizations_id_fk" FOREIGN KEY ("organization_id") REFERENCES "public"."organizations"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "notification_preferences" ADD CONSTRAINT "notification_preferences_created_by_actor_id_fk" FOREIGN KEY ("organization_id","created_by_actor_id") REFERENCES "public"."actors"("organization_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "notification_preferences" ADD CONSTRAINT "notification_preferences_actor_id_fk" FOREIGN KEY ("organization_id","actor_id") REFERENCES "public"."actors"("organization_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "notifications" ADD CONSTRAINT "notifications_organization_id_organizations_id_fk" FOREIGN KEY ("organization_id") REFERENCES "public"."organizations"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "notifications" ADD CONSTRAINT "notifications_created_by_actor_id_fk" FOREIGN KEY ("organization_id","created_by_actor_id") REFERENCES "public"."actors"("organization_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "notifications" ADD CONSTRAINT "notifications_project_fk" FOREIGN KEY ("organization_id","project_id") REFERENCES "public"."projects"("organization_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "notifications" ADD CONSTRAINT "notifications_case_id_fk" FOREIGN KEY ("organization_id","case_id") REFERENCES "public"."cases"("organization_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "notifications" ADD CONSTRAINT "notifications_assignment_id_fk" FOREIGN KEY ("organization_id","assignment_id") REFERENCES "public"."assignments"("organization_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "notifications" ADD CONSTRAINT "notifications_actor_id_fk" FOREIGN KEY ("organization_id","actor_id") REFERENCES "public"."actors"("organization_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "sessions" ADD CONSTRAINT "sessions_organization_id_organizations_id_fk" FOREIGN KEY ("organization_id") REFERENCES "public"."organizations"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "sessions" ADD CONSTRAINT "sessions_created_by_actor_id_fk" FOREIGN KEY ("organization_id","created_by_actor_id") REFERENCES "public"."actors"("organization_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "sessions" ADD CONSTRAINT "sessions_actor_id_fk" FOREIGN KEY ("organization_id","actor_id") REFERENCES "public"."actors"("organization_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "unsent_texts" ADD CONSTRAINT "unsent_texts_organization_id_organizations_id_fk" FOREIGN KEY ("organization_id") REFERENCES "public"."organizations"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "unsent_texts" ADD CONSTRAINT "unsent_texts_created_by_actor_id_fk" FOREIGN KEY ("organization_id","created_by_actor_id") REFERENCES "public"."actors"("organization_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "unsent_texts" ADD CONSTRAINT "unsent_texts_project_fk" FOREIGN KEY ("organization_id","project_id") REFERENCES "public"."projects"("organization_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "unsent_texts" ADD CONSTRAINT "unsent_texts_case_id_fk" FOREIGN KEY ("organization_id","case_id") REFERENCES "public"."cases"("organization_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "unsent_texts" ADD CONSTRAINT "unsent_texts_record_id_fk" FOREIGN KEY ("organization_id","record_id") REFERENCES "public"."records"("organization_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "unsent_texts" ADD CONSTRAINT "unsent_texts_actor_id_fk" FOREIGN KEY ("organization_id","actor_id") REFERENCES "public"."actors"("organization_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "unsent_texts" ADD CONSTRAINT "unsent_texts_process_id_fk" FOREIGN KEY ("organization_id","process_id") REFERENCES "public"."processes"("organization_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "unsent_texts" ADD CONSTRAINT "unsent_texts_form_id_fk" FOREIGN KEY ("organization_id","form_id") REFERENCES "public"."forms"("organization_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "unsent_texts" ADD CONSTRAINT "unsent_texts_policy_id_fk" FOREIGN KEY ("organization_id","policy_id") REFERENCES "public"."policies"("organization_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "unsent_texts" ADD CONSTRAINT "unsent_texts_object_id_fk" FOREIGN KEY ("organization_id","object_id") REFERENCES "public"."objects"("organization_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "view_favorites" ADD CONSTRAINT "view_favorites_organization_id_organizations_id_fk" FOREIGN KEY ("organization_id") REFERENCES "public"."organizations"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "view_favorites" ADD CONSTRAINT "view_favorites_created_by_actor_id_fk" FOREIGN KEY ("organization_id","created_by_actor_id") REFERENCES "public"."actors"("organization_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "view_favorites" ADD CONSTRAINT "view_favorites_project_fk" FOREIGN KEY ("organization_id","project_id") REFERENCES "public"."projects"("organization_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "view_favorites" ADD CONSTRAINT "view_favorites_view_id_fk" FOREIGN KEY ("organization_id","view_id") REFERENCES "public"."views"("organization_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "view_favorites" ADD CONSTRAINT "view_favorites_actor_id_fk" FOREIGN KEY ("organization_id","actor_id") REFERENCES "public"."actors"("organization_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "view_preferences" ADD CONSTRAINT "view_preferences_organization_id_organizations_id_fk" FOREIGN KEY ("organization_id") REFERENCES "public"."organizations"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "view_preferences" ADD CONSTRAINT "view_preferences_created_by_actor_id_fk" FOREIGN KEY ("organization_id","created_by_actor_id") REFERENCES "public"."actors"("organization_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "view_preferences" ADD CONSTRAINT "view_preferences_project_fk" FOREIGN KEY ("organization_id","project_id") REFERENCES "public"."projects"("organization_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "view_preferences" ADD CONSTRAINT "view_preferences_actor_id_fk" FOREIGN KEY ("organization_id","actor_id") REFERENCES "public"."actors"("organization_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "view_subscriptions" ADD CONSTRAINT "view_subscriptions_organization_id_organizations_id_fk" FOREIGN KEY ("organization_id") REFERENCES "public"."organizations"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "view_subscriptions" ADD CONSTRAINT "view_subscriptions_created_by_actor_id_fk" FOREIGN KEY ("organization_id","created_by_actor_id") REFERENCES "public"."actors"("organization_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "view_subscriptions" ADD CONSTRAINT "view_subscriptions_project_fk" FOREIGN KEY ("organization_id","project_id") REFERENCES "public"."projects"("organization_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "view_subscriptions" ADD CONSTRAINT "view_subscriptions_view_id_fk" FOREIGN KEY ("organization_id","view_id") REFERENCES "public"."views"("organization_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "view_subscriptions" ADD CONSTRAINT "view_subscriptions_actor_id_fk" FOREIGN KEY ("organization_id","actor_id") REFERENCES "public"."actors"("organization_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "view_tabs" ADD CONSTRAINT "view_tabs_organization_id_organizations_id_fk" FOREIGN KEY ("organization_id") REFERENCES "public"."organizations"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "view_tabs" ADD CONSTRAINT "view_tabs_created_by_actor_id_fk" FOREIGN KEY ("organization_id","created_by_actor_id") REFERENCES "public"."actors"("organization_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "view_tabs" ADD CONSTRAINT "view_tabs_project_fk" FOREIGN KEY ("organization_id","project_id") REFERENCES "public"."projects"("organization_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "view_tabs" ADD CONSTRAINT "view_tabs_view_id_fk" FOREIGN KEY ("organization_id","view_id") REFERENCES "public"."views"("organization_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "view_tabs" ADD CONSTRAINT "view_tabs_process_id_fk" FOREIGN KEY ("organization_id","process_id") REFERENCES "public"."processes"("organization_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "view_tabs" ADD CONSTRAINT "view_tabs_record_id_fk" FOREIGN KEY ("organization_id","record_id") REFERENCES "public"."records"("organization_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "views" ADD CONSTRAINT "views_organization_id_organizations_id_fk" FOREIGN KEY ("organization_id") REFERENCES "public"."organizations"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "views" ADD CONSTRAINT "views_created_by_actor_id_fk" FOREIGN KEY ("organization_id","created_by_actor_id") REFERENCES "public"."actors"("organization_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "views" ADD CONSTRAINT "views_project_fk" FOREIGN KEY ("organization_id","project_id") REFERENCES "public"."projects"("organization_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "views" ADD CONSTRAINT "views_process_id_fk" FOREIGN KEY ("organization_id","process_id") REFERENCES "public"."processes"("organization_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "views" ADD CONSTRAINT "views_object_id_fk" FOREIGN KEY ("organization_id","object_id") REFERENCES "public"."objects"("organization_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "views" ADD CONSTRAINT "views_owner_actor_id_fk" FOREIGN KEY ("organization_id","owner_actor_id") REFERENCES "public"."actors"("organization_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "account_connections" ADD CONSTRAINT "account_connections_organization_id_organizations_id_fk" FOREIGN KEY ("organization_id") REFERENCES "public"."organizations"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "account_connections" ADD CONSTRAINT "account_connections_created_by_actor_id_fk" FOREIGN KEY ("organization_id","created_by_actor_id") REFERENCES "public"."actors"("organization_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "account_connections" ADD CONSTRAINT "account_connections_actor_id_fk" FOREIGN KEY ("organization_id","actor_id") REFERENCES "public"."actors"("organization_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "context_items" ADD CONSTRAINT "context_items_organization_id_organizations_id_fk" FOREIGN KEY ("organization_id") REFERENCES "public"."organizations"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "context_items" ADD CONSTRAINT "context_items_created_by_actor_id_fk" FOREIGN KEY ("organization_id","created_by_actor_id") REFERENCES "public"."actors"("organization_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "context_items" ADD CONSTRAINT "context_items_project_fk" FOREIGN KEY ("organization_id","project_id") REFERENCES "public"."projects"("organization_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "context_items" ADD CONSTRAINT "context_items_author_actor_id_fk" FOREIGN KEY ("organization_id","author_actor_id") REFERENCES "public"."actors"("organization_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "context_items" ADD CONSTRAINT "context_items_author_party_id_fk" FOREIGN KEY ("organization_id","author_party_id") REFERENCES "public"."records"("organization_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "context_links" ADD CONSTRAINT "context_links_organization_id_organizations_id_fk" FOREIGN KEY ("organization_id") REFERENCES "public"."organizations"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "context_links" ADD CONSTRAINT "context_links_created_by_actor_id_fk" FOREIGN KEY ("organization_id","created_by_actor_id") REFERENCES "public"."actors"("organization_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "context_links" ADD CONSTRAINT "context_links_project_fk" FOREIGN KEY ("organization_id","project_id") REFERENCES "public"."projects"("organization_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "context_links" ADD CONSTRAINT "context_links_context_item_id_fk" FOREIGN KEY ("organization_id","context_item_id") REFERENCES "public"."context_items"("organization_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "context_links" ADD CONSTRAINT "context_links_case_id_fk" FOREIGN KEY ("organization_id","case_id") REFERENCES "public"."cases"("organization_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "context_links" ADD CONSTRAINT "context_links_linked_by_actor_id_fk" FOREIGN KEY ("organization_id","linked_by_actor_id") REFERENCES "public"."actors"("organization_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "context_links" ADD CONSTRAINT "context_links_unlinked_by_actor_id_fk" FOREIGN KEY ("organization_id","unlinked_by_actor_id") REFERENCES "public"."actors"("organization_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "document_types" ADD CONSTRAINT "document_types_organization_id_organizations_id_fk" FOREIGN KEY ("organization_id") REFERENCES "public"."organizations"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "document_types" ADD CONSTRAINT "document_types_created_by_actor_id_fk" FOREIGN KEY ("organization_id","created_by_actor_id") REFERENCES "public"."actors"("organization_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "document_versions" ADD CONSTRAINT "document_versions_organization_id_organizations_id_fk" FOREIGN KEY ("organization_id") REFERENCES "public"."organizations"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "document_versions" ADD CONSTRAINT "document_versions_created_by_actor_id_fk" FOREIGN KEY ("organization_id","created_by_actor_id") REFERENCES "public"."actors"("organization_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "document_versions" ADD CONSTRAINT "document_versions_project_fk" FOREIGN KEY ("organization_id","project_id") REFERENCES "public"."projects"("organization_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "document_versions" ADD CONSTRAINT "document_versions_document_id_fk" FOREIGN KEY ("organization_id","document_id") REFERENCES "public"."documents"("organization_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "document_versions" ADD CONSTRAINT "document_versions_file_id_fk" FOREIGN KEY ("organization_id","file_id") REFERENCES "public"."files"("organization_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "documents" ADD CONSTRAINT "documents_organization_id_organizations_id_fk" FOREIGN KEY ("organization_id") REFERENCES "public"."organizations"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "documents" ADD CONSTRAINT "documents_created_by_actor_id_fk" FOREIGN KEY ("organization_id","created_by_actor_id") REFERENCES "public"."actors"("organization_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "documents" ADD CONSTRAINT "documents_project_fk" FOREIGN KEY ("organization_id","project_id") REFERENCES "public"."projects"("organization_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "documents" ADD CONSTRAINT "documents_current_version_id_fk" FOREIGN KEY ("organization_id","current_version_id") REFERENCES "public"."document_versions"("organization_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "documents" ADD CONSTRAINT "documents_document_type_fk" FOREIGN KEY ("organization_id","document_type_slug") REFERENCES "public"."document_types"("organization_id","slug") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "files" ADD CONSTRAINT "files_organization_id_organizations_id_fk" FOREIGN KEY ("organization_id") REFERENCES "public"."organizations"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "files" ADD CONSTRAINT "files_created_by_actor_id_fk" FOREIGN KEY ("organization_id","created_by_actor_id") REFERENCES "public"."actors"("organization_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "pending_uploads" ADD CONSTRAINT "pending_uploads_organization_id_organizations_id_fk" FOREIGN KEY ("organization_id") REFERENCES "public"."organizations"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "pending_uploads" ADD CONSTRAINT "pending_uploads_created_by_actor_id_fk" FOREIGN KEY ("organization_id","created_by_actor_id") REFERENCES "public"."actors"("organization_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "pending_uploads" ADD CONSTRAINT "pending_uploads_project_fk" FOREIGN KEY ("organization_id","project_id") REFERENCES "public"."projects"("organization_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "pending_uploads" ADD CONSTRAINT "pending_uploads_document_id_fk" FOREIGN KEY ("organization_id","document_id") REFERENCES "public"."documents"("organization_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "renditions" ADD CONSTRAINT "renditions_organization_id_organizations_id_fk" FOREIGN KEY ("organization_id") REFERENCES "public"."organizations"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "renditions" ADD CONSTRAINT "renditions_created_by_actor_id_fk" FOREIGN KEY ("organization_id","created_by_actor_id") REFERENCES "public"."actors"("organization_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "renditions" ADD CONSTRAINT "renditions_project_fk" FOREIGN KEY ("organization_id","project_id") REFERENCES "public"."projects"("organization_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "renditions" ADD CONSTRAINT "renditions_document_version_id_fk" FOREIGN KEY ("organization_id","document_version_id") REFERENCES "public"."document_versions"("organization_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "renditions" ADD CONSTRAINT "renditions_file_id_fk" FOREIGN KEY ("organization_id","file_id") REFERENCES "public"."files"("organization_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "draft_events" ADD CONSTRAINT "draft_events_organization_id_organizations_id_fk" FOREIGN KEY ("organization_id") REFERENCES "public"."organizations"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "draft_events" ADD CONSTRAINT "draft_events_created_by_actor_id_fk" FOREIGN KEY ("organization_id","created_by_actor_id") REFERENCES "public"."actors"("organization_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "draft_events" ADD CONSTRAINT "draft_events_draft_id_fk" FOREIGN KEY ("organization_id","draft_id") REFERENCES "public"."drafts"("organization_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "draft_events" ADD CONSTRAINT "draft_events_actor_id_fk" FOREIGN KEY ("organization_id","actor_id") REFERENCES "public"."actors"("organization_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "draft_outcomes" ADD CONSTRAINT "draft_outcomes_organization_id_organizations_id_fk" FOREIGN KEY ("organization_id") REFERENCES "public"."organizations"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "draft_outcomes" ADD CONSTRAINT "draft_outcomes_created_by_actor_id_fk" FOREIGN KEY ("organization_id","created_by_actor_id") REFERENCES "public"."actors"("organization_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "draft_outcomes" ADD CONSTRAINT "draft_outcomes_project_fk" FOREIGN KEY ("organization_id","project_id") REFERENCES "public"."projects"("organization_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "draft_outcomes" ADD CONSTRAINT "draft_outcomes_case_id_fk" FOREIGN KEY ("organization_id","case_id") REFERENCES "public"."cases"("organization_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "draft_outcomes" ADD CONSTRAINT "draft_outcomes_draft_id_fk" FOREIGN KEY ("organization_id","draft_id") REFERENCES "public"."drafts"("organization_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "drafts" ADD CONSTRAINT "drafts_organization_id_organizations_id_fk" FOREIGN KEY ("organization_id") REFERENCES "public"."organizations"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "drafts" ADD CONSTRAINT "drafts_created_by_actor_id_fk" FOREIGN KEY ("organization_id","created_by_actor_id") REFERENCES "public"."actors"("organization_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "drafts" ADD CONSTRAINT "drafts_project_fk" FOREIGN KEY ("organization_id","project_id") REFERENCES "public"."projects"("organization_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "drafts" ADD CONSTRAINT "drafts_case_id_fk" FOREIGN KEY ("organization_id","case_id") REFERENCES "public"."cases"("organization_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "drafts" ADD CONSTRAINT "drafts_owner_actor_id_fk" FOREIGN KEY ("organization_id","owner_actor_id") REFERENCES "public"."actors"("organization_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "drafts" ADD CONSTRAINT "drafts_resolved_by_actor_id_fk" FOREIGN KEY ("organization_id","resolved_by_actor_id") REFERENCES "public"."actors"("organization_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "permission_modes" ADD CONSTRAINT "permission_modes_organization_id_organizations_id_fk" FOREIGN KEY ("organization_id") REFERENCES "public"."organizations"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "permission_modes" ADD CONSTRAINT "permission_modes_created_by_actor_id_fk" FOREIGN KEY ("organization_id","created_by_actor_id") REFERENCES "public"."actors"("organization_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "permission_modes" ADD CONSTRAINT "permission_modes_project_fk" FOREIGN KEY ("organization_id","project_id") REFERENCES "public"."projects"("organization_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "permission_modes" ADD CONSTRAINT "permission_modes_owner_actor_id_fk" FOREIGN KEY ("organization_id","owner_actor_id") REFERENCES "public"."actors"("organization_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "permission_rules" ADD CONSTRAINT "permission_rules_organization_id_organizations_id_fk" FOREIGN KEY ("organization_id") REFERENCES "public"."organizations"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "permission_rules" ADD CONSTRAINT "permission_rules_created_by_actor_id_fk" FOREIGN KEY ("organization_id","created_by_actor_id") REFERENCES "public"."actors"("organization_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "permission_rules" ADD CONSTRAINT "permission_rules_project_fk" FOREIGN KEY ("organization_id","project_id") REFERENCES "public"."projects"("organization_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "permission_rules" ADD CONSTRAINT "permission_rules_owner_actor_id_fk" FOREIGN KEY ("organization_id","owner_actor_id") REFERENCES "public"."actors"("organization_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "permission_rules" ADD CONSTRAINT "permission_rules_installation_id_fk" FOREIGN KEY ("organization_id","installation_id") REFERENCES "public"."installations"("organization_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "form_responses" ADD CONSTRAINT "form_responses_organization_id_organizations_id_fk" FOREIGN KEY ("organization_id") REFERENCES "public"."organizations"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "form_responses" ADD CONSTRAINT "form_responses_created_by_actor_id_fk" FOREIGN KEY ("organization_id","created_by_actor_id") REFERENCES "public"."actors"("organization_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "form_responses" ADD CONSTRAINT "form_responses_project_fk" FOREIGN KEY ("organization_id","project_id") REFERENCES "public"."projects"("organization_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "form_responses" ADD CONSTRAINT "form_responses_form_version_id_fk" FOREIGN KEY ("organization_id","form_version_id") REFERENCES "public"."form_versions"("organization_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "form_versions" ADD CONSTRAINT "form_versions_organization_id_organizations_id_fk" FOREIGN KEY ("organization_id") REFERENCES "public"."organizations"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "form_versions" ADD CONSTRAINT "form_versions_created_by_actor_id_fk" FOREIGN KEY ("organization_id","created_by_actor_id") REFERENCES "public"."actors"("organization_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "form_versions" ADD CONSTRAINT "form_versions_project_fk" FOREIGN KEY ("organization_id","project_id") REFERENCES "public"."projects"("organization_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "form_versions" ADD CONSTRAINT "form_versions_form_id_fk" FOREIGN KEY ("organization_id","form_id") REFERENCES "public"."forms"("organization_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "form_versions" ADD CONSTRAINT "form_versions_restored_from_fk" FOREIGN KEY ("form_id","restored_from_version_id") REFERENCES "public"."form_versions"("form_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "forms" ADD CONSTRAINT "forms_organization_id_organizations_id_fk" FOREIGN KEY ("organization_id") REFERENCES "public"."organizations"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "forms" ADD CONSTRAINT "forms_created_by_actor_id_fk" FOREIGN KEY ("organization_id","created_by_actor_id") REFERENCES "public"."actors"("organization_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "forms" ADD CONSTRAINT "forms_project_fk" FOREIGN KEY ("organization_id","project_id") REFERENCES "public"."projects"("organization_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "forms" ADD CONSTRAINT "forms_current_version_id_fk" FOREIGN KEY ("organization_id","current_version_id") REFERENCES "public"."form_versions"("organization_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "forms" ADD CONSTRAINT "forms_archived_by_fk" FOREIGN KEY ("organization_id","archived_by_actor_id") REFERENCES "public"."actors"("organization_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "import_jobs" ADD CONSTRAINT "import_jobs_organization_id_organizations_id_fk" FOREIGN KEY ("organization_id") REFERENCES "public"."organizations"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "import_jobs" ADD CONSTRAINT "import_jobs_created_by_actor_id_fk" FOREIGN KEY ("organization_id","created_by_actor_id") REFERENCES "public"."actors"("organization_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "import_jobs" ADD CONSTRAINT "import_jobs_project_fk" FOREIGN KEY ("organization_id","project_id") REFERENCES "public"."projects"("organization_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "import_jobs" ADD CONSTRAINT "import_jobs_object_id_fk" FOREIGN KEY ("organization_id","object_id") REFERENCES "public"."objects"("organization_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "import_jobs" ADD CONSTRAINT "import_jobs_applied_by_actor_id_fk" FOREIGN KEY ("organization_id","applied_by_actor_id") REFERENCES "public"."actors"("organization_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "import_jobs" ADD CONSTRAINT "import_jobs_undone_by_actor_id_fk" FOREIGN KEY ("organization_id","undone_by_actor_id") REFERENCES "public"."actors"("organization_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "import_jobs" ADD CONSTRAINT "import_jobs_discarded_by_actor_id_fk" FOREIGN KEY ("organization_id","discarded_by_actor_id") REFERENCES "public"."actors"("organization_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "query_runs" ADD CONSTRAINT "query_runs_organization_id_organizations_id_fk" FOREIGN KEY ("organization_id") REFERENCES "public"."organizations"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "query_runs" ADD CONSTRAINT "query_runs_created_by_actor_id_fk" FOREIGN KEY ("organization_id","created_by_actor_id") REFERENCES "public"."actors"("organization_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "query_runs" ADD CONSTRAINT "query_runs_project_fk" FOREIGN KEY ("organization_id","project_id") REFERENCES "public"."projects"("organization_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "query_runs" ADD CONSTRAINT "query_runs_actor_id_fk" FOREIGN KEY ("organization_id","actor_id") REFERENCES "public"."actors"("organization_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "query_runs" ADD CONSTRAINT "query_runs_replays_run_id_fk" FOREIGN KEY ("organization_id","replays_run_id") REFERENCES "public"."query_runs"("organization_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "meeting_attendees" ADD CONSTRAINT "meeting_attendees_organization_id_organizations_id_fk" FOREIGN KEY ("organization_id") REFERENCES "public"."organizations"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "meeting_attendees" ADD CONSTRAINT "meeting_attendees_created_by_actor_id_fk" FOREIGN KEY ("organization_id","created_by_actor_id") REFERENCES "public"."actors"("organization_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "meeting_attendees" ADD CONSTRAINT "meeting_attendees_project_fk" FOREIGN KEY ("organization_id","project_id") REFERENCES "public"."projects"("organization_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "meeting_attendees" ADD CONSTRAINT "meeting_attendees_meeting_id_fk" FOREIGN KEY ("organization_id","meeting_id") REFERENCES "public"."meetings"("organization_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "meeting_attendees" ADD CONSTRAINT "meeting_attendees_actor_id_fk" FOREIGN KEY ("organization_id","actor_id") REFERENCES "public"."actors"("organization_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "meeting_cases" ADD CONSTRAINT "meeting_cases_organization_id_organizations_id_fk" FOREIGN KEY ("organization_id") REFERENCES "public"."organizations"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "meeting_cases" ADD CONSTRAINT "meeting_cases_created_by_actor_id_fk" FOREIGN KEY ("organization_id","created_by_actor_id") REFERENCES "public"."actors"("organization_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "meeting_cases" ADD CONSTRAINT "meeting_cases_project_fk" FOREIGN KEY ("organization_id","project_id") REFERENCES "public"."projects"("organization_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "meeting_cases" ADD CONSTRAINT "meeting_cases_meeting_id_fk" FOREIGN KEY ("organization_id","meeting_id") REFERENCES "public"."meetings"("organization_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "meeting_cases" ADD CONSTRAINT "meeting_cases_case_id_fk" FOREIGN KEY ("organization_id","case_id") REFERENCES "public"."cases"("organization_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "meeting_consent_events" ADD CONSTRAINT "meeting_consent_events_organization_id_organizations_id_fk" FOREIGN KEY ("organization_id") REFERENCES "public"."organizations"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "meeting_consent_events" ADD CONSTRAINT "meeting_consent_events_created_by_actor_id_fk" FOREIGN KEY ("organization_id","created_by_actor_id") REFERENCES "public"."actors"("organization_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "meeting_consent_events" ADD CONSTRAINT "meeting_consent_events_project_fk" FOREIGN KEY ("organization_id","project_id") REFERENCES "public"."projects"("organization_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "meeting_consent_events" ADD CONSTRAINT "meeting_consent_events_meeting_id_fk" FOREIGN KEY ("organization_id","meeting_id") REFERENCES "public"."meetings"("organization_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "meeting_consent_events" ADD CONSTRAINT "meeting_consent_events_attendee_id_fk" FOREIGN KEY ("organization_id","attendee_id") REFERENCES "public"."meeting_attendees"("organization_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "meeting_consent_events" ADD CONSTRAINT "meeting_consent_events_actor_id_fk" FOREIGN KEY ("organization_id","actor_id") REFERENCES "public"."actors"("organization_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "meetings" ADD CONSTRAINT "meetings_organization_id_organizations_id_fk" FOREIGN KEY ("organization_id") REFERENCES "public"."organizations"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "meetings" ADD CONSTRAINT "meetings_created_by_actor_id_fk" FOREIGN KEY ("organization_id","created_by_actor_id") REFERENCES "public"."actors"("organization_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "meetings" ADD CONSTRAINT "meetings_project_fk" FOREIGN KEY ("organization_id","project_id") REFERENCES "public"."projects"("organization_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "meetings" ADD CONSTRAINT "meetings_capture_actor_id_fk" FOREIGN KEY ("organization_id","capture_actor_id") REFERENCES "public"."actors"("organization_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "personal_notes" ADD CONSTRAINT "personal_notes_organization_id_organizations_id_fk" FOREIGN KEY ("organization_id") REFERENCES "public"."organizations"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "personal_notes" ADD CONSTRAINT "personal_notes_created_by_actor_id_fk" FOREIGN KEY ("organization_id","created_by_actor_id") REFERENCES "public"."actors"("organization_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "personal_notes" ADD CONSTRAINT "personal_notes_project_fk" FOREIGN KEY ("organization_id","project_id") REFERENCES "public"."projects"("organization_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "personal_notes" ADD CONSTRAINT "personal_notes_meeting_id_fk" FOREIGN KEY ("organization_id","meeting_id") REFERENCES "public"."meetings"("organization_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "personal_notes" ADD CONSTRAINT "personal_notes_owner_actor_id_fk" FOREIGN KEY ("organization_id","owner_actor_id") REFERENCES "public"."actors"("organization_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "platform_subscriptions" ADD CONSTRAINT "platform_subscriptions_organization_id_organizations_id_fk" FOREIGN KEY ("organization_id") REFERENCES "public"."organizations"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "platform_subscriptions" ADD CONSTRAINT "platform_subscriptions_created_by_actor_id_fk" FOREIGN KEY ("organization_id","created_by_actor_id") REFERENCES "public"."actors"("organization_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "platform_subscriptions" ADD CONSTRAINT "platform_subscriptions_project_fk" FOREIGN KEY ("organization_id","project_id") REFERENCES "public"."projects"("organization_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "platform_subscriptions" ADD CONSTRAINT "platform_subscriptions_meeting_id_fk" FOREIGN KEY ("organization_id","meeting_id") REFERENCES "public"."meetings"("organization_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "platform_summaries" ADD CONSTRAINT "platform_summaries_organization_id_organizations_id_fk" FOREIGN KEY ("organization_id") REFERENCES "public"."organizations"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "platform_summaries" ADD CONSTRAINT "platform_summaries_created_by_actor_id_fk" FOREIGN KEY ("organization_id","created_by_actor_id") REFERENCES "public"."actors"("organization_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "platform_summaries" ADD CONSTRAINT "platform_summaries_project_fk" FOREIGN KEY ("organization_id","project_id") REFERENCES "public"."projects"("organization_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "platform_summaries" ADD CONSTRAINT "platform_summaries_meeting_id_fk" FOREIGN KEY ("organization_id","meeting_id") REFERENCES "public"."meetings"("organization_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "transcript_segments" ADD CONSTRAINT "transcript_segments_organization_id_organizations_id_fk" FOREIGN KEY ("organization_id") REFERENCES "public"."organizations"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "transcript_segments" ADD CONSTRAINT "transcript_segments_created_by_actor_id_fk" FOREIGN KEY ("organization_id","created_by_actor_id") REFERENCES "public"."actors"("organization_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "transcript_segments" ADD CONSTRAINT "transcript_segments_project_fk" FOREIGN KEY ("organization_id","project_id") REFERENCES "public"."projects"("organization_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "transcript_segments" ADD CONSTRAINT "transcript_segments_meeting_id_fk" FOREIGN KEY ("organization_id","meeting_id") REFERENCES "public"."meetings"("organization_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "transcript_segments" ADD CONSTRAINT "transcript_segments_speaker_actor_id_fk" FOREIGN KEY ("organization_id","speaker_actor_id") REFERENCES "public"."actors"("organization_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "transcript_segments" ADD CONSTRAINT "transcript_segments_excluded_attendee_id_fk" FOREIGN KEY ("organization_id","excluded_attendee_id") REFERENCES "public"."meeting_attendees"("organization_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "oauth_clients" ADD CONSTRAINT "oauth_clients_organization_id_organizations_id_fk" FOREIGN KEY ("organization_id") REFERENCES "public"."organizations"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "oauth_clients" ADD CONSTRAINT "oauth_clients_created_by_actor_id_fk" FOREIGN KEY ("organization_id","created_by_actor_id") REFERENCES "public"."actors"("organization_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "oauth_clients" ADD CONSTRAINT "oauth_clients_revoked_by_actor_id_fk" FOREIGN KEY ("organization_id","revoked_by_actor_id") REFERENCES "public"."actors"("organization_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "oauth_grants" ADD CONSTRAINT "oauth_grants_organization_id_organizations_id_fk" FOREIGN KEY ("organization_id") REFERENCES "public"."organizations"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "oauth_grants" ADD CONSTRAINT "oauth_grants_created_by_actor_id_fk" FOREIGN KEY ("organization_id","created_by_actor_id") REFERENCES "public"."actors"("organization_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "oauth_grants" ADD CONSTRAINT "oauth_grants_oauth_client_id_fk" FOREIGN KEY ("organization_id","oauth_client_id") REFERENCES "public"."oauth_clients"("organization_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "oauth_grants" ADD CONSTRAINT "oauth_grants_actor_id_fk" FOREIGN KEY ("organization_id","actor_id") REFERENCES "public"."actors"("organization_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "oauth_retired_tokens" ADD CONSTRAINT "oauth_retired_tokens_organization_id_organizations_id_fk" FOREIGN KEY ("organization_id") REFERENCES "public"."organizations"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "oauth_retired_tokens" ADD CONSTRAINT "oauth_retired_tokens_created_by_actor_id_fk" FOREIGN KEY ("organization_id","created_by_actor_id") REFERENCES "public"."actors"("organization_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "oauth_retired_tokens" ADD CONSTRAINT "oauth_retired_tokens_oauth_grant_id_fk" FOREIGN KEY ("organization_id","oauth_grant_id") REFERENCES "public"."oauth_grants"("organization_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "external_participants" ADD CONSTRAINT "external_participants_organization_id_organizations_id_fk" FOREIGN KEY ("organization_id") REFERENCES "public"."organizations"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "external_participants" ADD CONSTRAINT "external_participants_created_by_actor_id_fk" FOREIGN KEY ("organization_id","created_by_actor_id") REFERENCES "public"."actors"("organization_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "external_participants" ADD CONSTRAINT "external_participants_actor_id_fk" FOREIGN KEY ("organization_id","actor_id") REFERENCES "public"."actors"("organization_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "external_participants" ADD CONSTRAINT "external_participants_party_record_id_fk" FOREIGN KEY ("organization_id","party_record_id") REFERENCES "public"."records"("organization_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "objects" ADD CONSTRAINT "objects_organization_id_organizations_id_fk" FOREIGN KEY ("organization_id") REFERENCES "public"."organizations"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "objects" ADD CONSTRAINT "objects_created_by_actor_id_fk" FOREIGN KEY ("organization_id","created_by_actor_id") REFERENCES "public"."actors"("organization_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "objects" ADD CONSTRAINT "objects_project_fk" FOREIGN KEY ("organization_id","project_id") REFERENCES "public"."projects"("organization_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "records" ADD CONSTRAINT "records_organization_id_organizations_id_fk" FOREIGN KEY ("organization_id") REFERENCES "public"."organizations"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "records" ADD CONSTRAINT "records_created_by_actor_id_fk" FOREIGN KEY ("organization_id","created_by_actor_id") REFERENCES "public"."actors"("organization_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "records" ADD CONSTRAINT "records_project_fk" FOREIGN KEY ("organization_id","project_id") REFERENCES "public"."projects"("organization_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "records" ADD CONSTRAINT "records_object_id_fk" FOREIGN KEY ("organization_id","object_id") REFERENCES "public"."objects"("organization_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "page_revisions" ADD CONSTRAINT "page_revisions_organization_id_organizations_id_fk" FOREIGN KEY ("organization_id") REFERENCES "public"."organizations"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "page_revisions" ADD CONSTRAINT "page_revisions_created_by_actor_id_fk" FOREIGN KEY ("organization_id","created_by_actor_id") REFERENCES "public"."actors"("organization_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "page_revisions" ADD CONSTRAINT "page_revisions_project_fk" FOREIGN KEY ("organization_id","project_id") REFERENCES "public"."projects"("organization_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "page_revisions" ADD CONSTRAINT "page_revisions_case_id_fk" FOREIGN KEY ("organization_id","case_id") REFERENCES "public"."cases"("organization_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "page_revisions" ADD CONSTRAINT "page_revisions_page_id_fk" FOREIGN KEY ("organization_id","page_id") REFERENCES "public"."pages"("organization_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "page_revisions" ADD CONSTRAINT "page_revisions_base_revision_id_fk" FOREIGN KEY ("organization_id","base_revision_id") REFERENCES "public"."page_revisions"("organization_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "page_revisions" ADD CONSTRAINT "page_revisions_restored_from_revision_id_fk" FOREIGN KEY ("organization_id","restored_from_revision_id") REFERENCES "public"."page_revisions"("organization_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "page_revisions" ADD CONSTRAINT "page_revisions_draft_id_fk" FOREIGN KEY ("organization_id","draft_id") REFERENCES "public"."drafts"("organization_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "pages" ADD CONSTRAINT "pages_organization_id_organizations_id_fk" FOREIGN KEY ("organization_id") REFERENCES "public"."organizations"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "pages" ADD CONSTRAINT "pages_created_by_actor_id_fk" FOREIGN KEY ("organization_id","created_by_actor_id") REFERENCES "public"."actors"("organization_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "pages" ADD CONSTRAINT "pages_project_fk" FOREIGN KEY ("organization_id","project_id") REFERENCES "public"."projects"("organization_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "pages" ADD CONSTRAINT "pages_case_id_fk" FOREIGN KEY ("organization_id","case_id") REFERENCES "public"."cases"("organization_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "pages" ADD CONSTRAINT "pages_head_revision_id_fk" FOREIGN KEY ("organization_id","head_revision_id") REFERENCES "public"."page_revisions"("organization_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "pages" ADD CONSTRAINT "pages_document_id_fk" FOREIGN KEY ("organization_id","document_id") REFERENCES "public"."documents"("organization_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "pages" ADD CONSTRAINT "pages_meeting_id_fk" FOREIGN KEY ("organization_id","meeting_id") REFERENCES "public"."meetings"("organization_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "pages" ADD CONSTRAINT "pages_writer_actor_id_fk" FOREIGN KEY ("organization_id","writer_actor_id") REFERENCES "public"."actors"("organization_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "text_references" ADD CONSTRAINT "text_references_organization_id_organizations_id_fk" FOREIGN KEY ("organization_id") REFERENCES "public"."organizations"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "text_references" ADD CONSTRAINT "text_references_created_by_actor_id_fk" FOREIGN KEY ("organization_id","created_by_actor_id") REFERENCES "public"."actors"("organization_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "text_references" ADD CONSTRAINT "text_references_project_fk" FOREIGN KEY ("organization_id","project_id") REFERENCES "public"."projects"("organization_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "text_references" ADD CONSTRAINT "text_references_case_id_fk" FOREIGN KEY ("organization_id","case_id") REFERENCES "public"."cases"("organization_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "text_references" ADD CONSTRAINT "text_references_record_id_fk" FOREIGN KEY ("organization_id","record_id") REFERENCES "public"."records"("organization_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "policies" ADD CONSTRAINT "policies_organization_id_organizations_id_fk" FOREIGN KEY ("organization_id") REFERENCES "public"."organizations"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "policies" ADD CONSTRAINT "policies_created_by_actor_id_fk" FOREIGN KEY ("organization_id","created_by_actor_id") REFERENCES "public"."actors"("organization_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "policies" ADD CONSTRAINT "policies_project_fk" FOREIGN KEY ("organization_id","project_id") REFERENCES "public"."projects"("organization_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "policies" ADD CONSTRAINT "policies_current_version_id_fk" FOREIGN KEY ("organization_id","current_version_id") REFERENCES "public"."policy_versions"("organization_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "policies" ADD CONSTRAINT "policies_archived_by_fk" FOREIGN KEY ("organization_id","archived_by_actor_id") REFERENCES "public"."actors"("organization_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "policy_versions" ADD CONSTRAINT "policy_versions_organization_id_organizations_id_fk" FOREIGN KEY ("organization_id") REFERENCES "public"."organizations"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "policy_versions" ADD CONSTRAINT "policy_versions_created_by_actor_id_fk" FOREIGN KEY ("organization_id","created_by_actor_id") REFERENCES "public"."actors"("organization_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "policy_versions" ADD CONSTRAINT "policy_versions_project_fk" FOREIGN KEY ("organization_id","project_id") REFERENCES "public"."projects"("organization_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "policy_versions" ADD CONSTRAINT "policy_versions_policy_id_fk" FOREIGN KEY ("organization_id","policy_id") REFERENCES "public"."policies"("organization_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "policy_versions" ADD CONSTRAINT "policy_versions_restored_from_fk" FOREIGN KEY ("policy_id","restored_from_version_id") REFERENCES "public"."policy_versions"("policy_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "process_versions" ADD CONSTRAINT "process_versions_organization_id_organizations_id_fk" FOREIGN KEY ("organization_id") REFERENCES "public"."organizations"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "process_versions" ADD CONSTRAINT "process_versions_created_by_actor_id_fk" FOREIGN KEY ("organization_id","created_by_actor_id") REFERENCES "public"."actors"("organization_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "process_versions" ADD CONSTRAINT "process_versions_project_fk" FOREIGN KEY ("organization_id","project_id") REFERENCES "public"."projects"("organization_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "process_versions" ADD CONSTRAINT "process_versions_process_id_fk" FOREIGN KEY ("organization_id","process_id") REFERENCES "public"."processes"("organization_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "process_versions" ADD CONSTRAINT "process_versions_restored_from_fk" FOREIGN KEY ("process_id","restored_from_version_id") REFERENCES "public"."process_versions"("process_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "processes" ADD CONSTRAINT "processes_organization_id_organizations_id_fk" FOREIGN KEY ("organization_id") REFERENCES "public"."organizations"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "processes" ADD CONSTRAINT "processes_created_by_actor_id_fk" FOREIGN KEY ("organization_id","created_by_actor_id") REFERENCES "public"."actors"("organization_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "processes" ADD CONSTRAINT "processes_project_fk" FOREIGN KEY ("organization_id","project_id") REFERENCES "public"."projects"("organization_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "processes" ADD CONSTRAINT "processes_object_id_fk" FOREIGN KEY ("organization_id","object_id") REFERENCES "public"."objects"("organization_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "processes" ADD CONSTRAINT "processes_current_version_id_fk" FOREIGN KEY ("organization_id","current_version_id") REFERENCES "public"."process_versions"("organization_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "processes" ADD CONSTRAINT "processes_archived_by_fk" FOREIGN KEY ("organization_id","archived_by_actor_id") REFERENCES "public"."actors"("organization_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "project_audit_watches" ADD CONSTRAINT "project_audit_watches_organization_id_organizations_id_fk" FOREIGN KEY ("organization_id") REFERENCES "public"."organizations"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "project_audit_watches" ADD CONSTRAINT "project_audit_watches_created_by_actor_id_fk" FOREIGN KEY ("organization_id","created_by_actor_id") REFERENCES "public"."actors"("organization_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "project_audit_watches" ADD CONSTRAINT "project_audit_watches_project_fk" FOREIGN KEY ("organization_id","project_id") REFERENCES "public"."projects"("organization_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "project_audit_watches" ADD CONSTRAINT "project_audit_watches_process_id_fk" FOREIGN KEY ("organization_id","process_id") REFERENCES "public"."processes"("organization_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "disposals" ADD CONSTRAINT "disposals_organization_id_organizations_id_fk" FOREIGN KEY ("organization_id") REFERENCES "public"."organizations"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "disposals" ADD CONSTRAINT "disposals_created_by_actor_id_fk" FOREIGN KEY ("organization_id","created_by_actor_id") REFERENCES "public"."actors"("organization_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "disposals" ADD CONSTRAINT "disposals_meeting_id_fk" FOREIGN KEY ("organization_id","meeting_id") REFERENCES "public"."meetings"("organization_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "held_copies" ADD CONSTRAINT "held_copies_organization_id_organizations_id_fk" FOREIGN KEY ("organization_id") REFERENCES "public"."organizations"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "held_copies" ADD CONSTRAINT "held_copies_created_by_actor_id_fk" FOREIGN KEY ("organization_id","created_by_actor_id") REFERENCES "public"."actors"("organization_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "hold_exports" ADD CONSTRAINT "hold_exports_organization_id_organizations_id_fk" FOREIGN KEY ("organization_id") REFERENCES "public"."organizations"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "hold_exports" ADD CONSTRAINT "hold_exports_created_by_actor_id_fk" FOREIGN KEY ("organization_id","created_by_actor_id") REFERENCES "public"."actors"("organization_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "hold_exports" ADD CONSTRAINT "hold_exports_legal_hold_id_fk" FOREIGN KEY ("organization_id","legal_hold_id") REFERENCES "public"."legal_holds"("organization_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "hold_exports" ADD CONSTRAINT "hold_exports_file_id_fk" FOREIGN KEY ("organization_id","file_id") REFERENCES "public"."files"("organization_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "legal_holds" ADD CONSTRAINT "legal_holds_organization_id_organizations_id_fk" FOREIGN KEY ("organization_id") REFERENCES "public"."organizations"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "legal_holds" ADD CONSTRAINT "legal_holds_created_by_actor_id_fk" FOREIGN KEY ("organization_id","created_by_actor_id") REFERENCES "public"."actors"("organization_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "legal_holds" ADD CONSTRAINT "legal_holds_released_by_actor_id_fk" FOREIGN KEY ("organization_id","released_by_actor_id") REFERENCES "public"."actors"("organization_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "legal_holds" ADD CONSTRAINT "legal_holds_protection_ended_by_actor_id_fk" FOREIGN KEY ("organization_id","protection_ended_by_actor_id") REFERENCES "public"."actors"("organization_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "actor_grants" ADD CONSTRAINT "actor_grants_organization_id_organizations_id_fk" FOREIGN KEY ("organization_id") REFERENCES "public"."organizations"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "actor_grants" ADD CONSTRAINT "actor_grants_created_by_actor_id_fk" FOREIGN KEY ("organization_id","created_by_actor_id") REFERENCES "public"."actors"("organization_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "actor_grants" ADD CONSTRAINT "actor_grants_project_fk" FOREIGN KEY ("organization_id","project_id") REFERENCES "public"."projects"("organization_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "actor_grants" ADD CONSTRAINT "actor_grants_actor_id_fk" FOREIGN KEY ("organization_id","actor_id") REFERENCES "public"."actors"("organization_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "actors" ADD CONSTRAINT "actors_organization_id_organizations_id_fk" FOREIGN KEY ("organization_id") REFERENCES "public"."organizations"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "join_domains" ADD CONSTRAINT "join_domains_organization_id_organizations_id_fk" FOREIGN KEY ("organization_id") REFERENCES "public"."organizations"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "join_domains" ADD CONSTRAINT "join_domains_created_by_actor_id_fk" FOREIGN KEY ("organization_id","created_by_actor_id") REFERENCES "public"."actors"("organization_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "members" ADD CONSTRAINT "members_organization_id_organizations_id_fk" FOREIGN KEY ("organization_id") REFERENCES "public"."organizations"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "members" ADD CONSTRAINT "members_created_by_actor_id_fk" FOREIGN KEY ("organization_id","created_by_actor_id") REFERENCES "public"."actors"("organization_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "members" ADD CONSTRAINT "members_actor_id_fk" FOREIGN KEY ("organization_id","actor_id") REFERENCES "public"."actors"("organization_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "organization_settings" ADD CONSTRAINT "organization_settings_organization_id_organizations_id_fk" FOREIGN KEY ("organization_id") REFERENCES "public"."organizations"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "organization_settings" ADD CONSTRAINT "organization_settings_created_by_actor_id_fk" FOREIGN KEY ("organization_id","created_by_actor_id") REFERENCES "public"."actors"("organization_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "organization_settings" ADD CONSTRAINT "organization_settings_join_role_id_fk" FOREIGN KEY ("organization_id","join_role_id") REFERENCES "public"."roles"("organization_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "organization_settings" ADD CONSTRAINT "organization_settings_teams_tenant_claimed_by_actor_id_fk" FOREIGN KEY ("organization_id","teams_tenant_claimed_by_actor_id") REFERENCES "public"."actors"("organization_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "projects" ADD CONSTRAINT "projects_organization_id_organizations_id_fk" FOREIGN KEY ("organization_id") REFERENCES "public"."organizations"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "projects" ADD CONSTRAINT "projects_created_by_actor_id_fk" FOREIGN KEY ("organization_id","created_by_actor_id") REFERENCES "public"."actors"("organization_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "role_grants" ADD CONSTRAINT "role_grants_organization_id_organizations_id_fk" FOREIGN KEY ("organization_id") REFERENCES "public"."organizations"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "role_grants" ADD CONSTRAINT "role_grants_created_by_actor_id_fk" FOREIGN KEY ("organization_id","created_by_actor_id") REFERENCES "public"."actors"("organization_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "role_grants" ADD CONSTRAINT "role_grants_project_fk" FOREIGN KEY ("organization_id","project_id") REFERENCES "public"."projects"("organization_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "role_grants" ADD CONSTRAINT "role_grants_member_id_fk" FOREIGN KEY ("organization_id","member_id") REFERENCES "public"."members"("organization_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "role_grants" ADD CONSTRAINT "role_grants_role_id_fk" FOREIGN KEY ("organization_id","role_id") REFERENCES "public"."roles"("organization_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "roles" ADD CONSTRAINT "roles_organization_id_organizations_id_fk" FOREIGN KEY ("organization_id") REFERENCES "public"."organizations"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "roles" ADD CONSTRAINT "roles_created_by_actor_id_fk" FOREIGN KEY ("organization_id","created_by_actor_id") REFERENCES "public"."actors"("organization_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "case_callbacks_case_id_idx" ON "case_callbacks" USING btree ("case_id");--> statement-breakpoint
CREATE INDEX "case_callbacks_installation_id_idx" ON "case_callbacks" USING btree ("installation_id");--> statement-breakpoint
CREATE INDEX "installation_tokens_expires_at_idx" ON "installation_tokens" USING btree ("expires_at");--> statement-breakpoint
CREATE UNIQUE INDEX "installations_live_slug_unique" ON "installations" USING btree ("organization_id","slug") WHERE "installations"."uninstalled_at" is null;--> statement-breakpoint
CREATE INDEX "signing_secrets_webhook_id_idx" ON "signing_secrets" USING btree ("webhook_id");--> statement-breakpoint
CREATE INDEX "signing_secrets_installation_id_idx" ON "signing_secrets" USING btree ("installation_id");--> statement-breakpoint
CREATE UNIQUE INDEX "signing_secrets_live_webhook_unique" ON "signing_secrets" USING btree ("webhook_id") WHERE "signing_secrets"."expires_at" is null;--> statement-breakpoint
CREATE UNIQUE INDEX "signing_secrets_live_installation_unique" ON "signing_secrets" USING btree ("installation_id") WHERE "signing_secrets"."expires_at" is null;--> statement-breakpoint
CREATE INDEX "webhook_deliveries_webhook_id_id_idx" ON "webhook_deliveries" USING btree ("webhook_id","id");--> statement-breakpoint
CREATE INDEX "webhook_deliveries_case_callback_id_idx" ON "webhook_deliveries" USING btree ("case_callback_id");--> statement-breakpoint
CREATE INDEX "webhook_deliveries_failing_idx" ON "webhook_deliveries" USING btree ("webhook_id","created_at") WHERE "webhook_deliveries"."status" = 'pending' AND "webhook_deliveries"."attempts" > 0;--> statement-breakpoint
CREATE INDEX "webhook_deliveries_settled_idx" ON "webhook_deliveries" USING btree ("updated_at") WHERE "webhook_deliveries"."status" <> 'pending';--> statement-breakpoint
CREATE INDEX "webhook_delivery_attempts_created_at_idx" ON "webhook_delivery_attempts" USING btree ("created_at");--> statement-breakpoint
CREATE INDEX "webhooks_owner_actor_id_idx" ON "webhooks" USING btree ("owner_actor_id");--> statement-breakpoint
CREATE INDEX "webhooks_installation_id_idx" ON "webhooks" USING btree ("installation_id");--> statement-breakpoint
CREATE INDEX "case_briefs_owner_case_idx" ON "case_briefs" USING btree ("organization_id","owner_actor_id","case_id","created_at");--> statement-breakpoint
CREATE INDEX "case_briefs_draft_id_idx" ON "case_briefs" USING btree ("draft_id");--> statement-breakpoint
CREATE INDEX "case_briefs_meeting_id_idx" ON "case_briefs" USING btree ("meeting_id");--> statement-breakpoint
CREATE INDEX "case_briefs_source_meeting_id_idx" ON "case_briefs" USING btree ("source_meeting_id");--> statement-breakpoint
CREATE INDEX "conversation_turns_conversation_id_idx" ON "conversation_turns" USING btree ("conversation_id");--> statement-breakpoint
CREATE INDEX "conversations_owner_updated_idx" ON "conversations" USING btree ("organization_id","owner_actor_id","updated_at");--> statement-breakpoint
CREATE INDEX "attribute_archive_periods_attribute_id_archived_from_idx" ON "attribute_archive_periods" USING btree ("attribute_id","archived_from");--> statement-breakpoint
CREATE UNIQUE INDEX "attribute_archive_periods_attribute_id_unique" ON "attribute_archive_periods" USING btree ("attribute_id") WHERE "attribute_archive_periods"."archived_until" is null;--> statement-breakpoint
CREATE UNIQUE INDEX "attributes_object_id_slug_unique" ON "attributes" USING btree ("object_id","slug") WHERE "attributes"."object_id" is not null;--> statement-breakpoint
CREATE UNIQUE INDEX "attributes_process_id_slug_unique" ON "attributes" USING btree ("process_id","slug") WHERE "attributes"."process_id" is not null;--> statement-breakpoint
CREATE INDEX "object_namings_object_id_active_from_idx" ON "object_namings" USING btree ("object_id","active_from");--> statement-breakpoint
CREATE UNIQUE INDEX "object_namings_open_unique" ON "object_namings" USING btree ("object_id") WHERE "object_namings"."active_until" is null;--> statement-breakpoint
CREATE INDEX "audit_package_cases_case_id_idx" ON "audit_package_cases" USING btree ("case_id");--> statement-breakpoint
CREATE INDEX "audit_package_renewals_valid_until_idx" ON "audit_package_renewals" USING btree ("valid_until");--> statement-breakpoint
CREATE INDEX "audit_package_renewals_file_id_idx" ON "audit_package_renewals" USING btree ("file_id");--> statement-breakpoint
CREATE INDEX "audit_packages_case_id_idx" ON "audit_packages" USING btree ("case_id");--> statement-breakpoint
CREATE INDEX "audit_packages_file_id_idx" ON "audit_packages" USING btree ("file_id");--> statement-breakpoint
CREATE INDEX "audit_packages_export_id_idx" ON "audit_packages" USING btree ("export_id");--> statement-breakpoint
CREATE INDEX "audit_packages_package_hash_idx" ON "audit_packages" USING btree ("package_hash");--> statement-breakpoint
CREATE INDEX "exports_organization_id_created_at_idx" ON "exports" USING btree ("organization_id","created_at");--> statement-breakpoint
CREATE INDEX "exports_file_id_idx" ON "exports" USING btree ("file_id");--> statement-breakpoint
CREATE UNIQUE INDEX "exports_one_organization_unique" ON "exports" USING btree ("organization_id") WHERE "exports"."kind" = 'organization' and "exports"."status" in ('queued', 'building');--> statement-breakpoint
CREATE UNIQUE INDEX "exports_one_list_per_requester_unique" ON "exports" USING btree ("organization_id","created_by_actor_id") WHERE "exports"."kind" in ('case_list', 'record_list') and "exports"."status" in ('queued', 'building');--> statement-breakpoint
CREATE INDEX "assignment_notices_case_id_sent_at_idx" ON "assignment_notices" USING btree ("case_id","sent_at");--> statement-breakpoint
CREATE INDEX "assignment_notices_assignment_id_idx" ON "assignment_notices" USING btree ("assignment_id");--> statement-breakpoint
CREATE INDEX "assignments_assignee_actor_id_status_idx" ON "assignments" USING btree ("assignee_actor_id","status");--> statement-breakpoint
CREATE INDEX "assignments_case_requirement_id_idx" ON "assignments" USING btree ("case_requirement_id");--> statement-breakpoint
CREATE INDEX "assignments_case_id_idx" ON "assignments" USING btree ("case_id");--> statement-breakpoint
CREATE INDEX "assignments_completed_by_history_id_idx" ON "assignments" USING btree ("completed_by_history_id");--> statement-breakpoint
CREATE INDEX "assignments_open_idx" ON "assignments" USING btree ("id") WHERE "assignments"."status" = 'open';--> statement-breakpoint
CREATE INDEX "attribute_values_current_record_idx" ON "attribute_values" USING btree ("attribute_id","record_id") WHERE "attribute_values"."active_until" is null;--> statement-breakpoint
CREATE INDEX "attribute_values_current_case_idx" ON "attribute_values" USING btree ("attribute_id","case_id") WHERE "attribute_values"."active_until" is null;--> statement-breakpoint
CREATE UNIQUE INDEX "attribute_values_unique_current_value" ON "attribute_values" USING btree ("attribute_id","value") WHERE "attribute_values"."active_until" is null and "attribute_values"."enforced_unique";--> statement-breakpoint
CREATE INDEX "attribute_values_current_reference_record_idx" ON "attribute_values" USING btree ("reference_record_id") WHERE "attribute_values"."active_until" is null;--> statement-breakpoint
CREATE INDEX "attribute_values_record_id_idx" ON "attribute_values" USING btree ("record_id");--> statement-breakpoint
CREATE INDEX "attribute_values_case_id_idx" ON "attribute_values" USING btree ("case_id");--> statement-breakpoint
CREATE INDEX "attribute_values_history_id_idx" ON "attribute_values" USING btree ("history_id");--> statement-breakpoint
CREATE UNIQUE INDEX "case_opens_assignment_unique" ON "case_opens" USING btree ("assignment_id","actor_id") WHERE "case_opens"."assignment_id" is not null;--> statement-breakpoint
CREATE UNIQUE INDEX "case_opens_version_unique" ON "case_opens" USING btree ("case_id","document_version_id","actor_id") WHERE "case_opens"."document_version_id" is not null;--> statement-breakpoint
CREATE INDEX "case_opens_case_id_opened_at_idx" ON "case_opens" USING btree ("case_id","opened_at");--> statement-breakpoint
CREATE INDEX "case_requirements_created_by_history_id_idx" ON "case_requirements" USING btree ("created_by_history_id");--> statement-breakpoint
CREATE INDEX "case_requirements_closed_by_history_id_idx" ON "case_requirements" USING btree ("closed_by_history_id");--> statement-breakpoint
CREATE INDEX "decisions_case_requirement_id_idx" ON "decisions" USING btree ("case_requirement_id");--> statement-breakpoint
CREATE INDEX "decisions_reconfirms_decision_id_idx" ON "decisions" USING btree ("reconfirms_decision_id");--> statement-breakpoint
CREATE INDEX "decisions_project_search_idx" ON "decisions" USING gin ("project_id","search_vector");--> statement-breakpoint
CREATE INDEX "decisions_policy_version_ids_idx" ON "decisions" USING gin ("policy_version_ids");--> statement-breakpoint
CREATE INDEX "decisions_case_id_idx" ON "decisions" USING btree ("case_id");--> statement-breakpoint
CREATE INDEX "decisions_actor_id_idx" ON "decisions" USING btree ("actor_id");--> statement-breakpoint
CREATE INDEX "decisions_superseded_by_history_id_idx" ON "decisions" USING btree ("superseded_by_history_id");--> statement-breakpoint
CREATE INDEX "delegations_project_id_idx" ON "delegations" USING btree ("project_id");--> statement-breakpoint
CREATE INDEX "delegations_to_actor_id_project_id_idx" ON "delegations" USING btree ("to_actor_id","project_id");--> statement-breakpoint
CREATE INDEX "delegations_group_id_idx" ON "delegations" USING btree ("group_id");--> statement-breakpoint
CREATE INDEX "delegations_from_actor_id_ends_at_idx" ON "delegations" USING btree ("from_actor_id","ends_at");--> statement-breakpoint
CREATE INDEX "evidence_case_id_idx" ON "evidence" USING btree ("case_id");--> statement-breakpoint
CREATE INDEX "evidence_case_requirement_id_idx" ON "evidence" USING btree ("case_requirement_id");--> statement-breakpoint
CREATE INDEX "evidence_document_version_id_idx" ON "evidence" USING btree ("document_version_id");--> statement-breakpoint
CREATE INDEX "evidence_form_response_id_idx" ON "evidence" USING btree ("form_response_id");--> statement-breakpoint
CREATE INDEX "evidence_supersedes_evidence_id_idx" ON "evidence" USING btree ("supersedes_evidence_id");--> statement-breakpoint
CREATE INDEX "evidence_history_id_idx" ON "evidence" USING btree ("history_id");--> statement-breakpoint
CREATE INDEX "case_history_case_id_created_at_sequence_idx" ON "case_history" USING btree ("case_id","created_at","sequence");--> statement-breakpoint
CREATE INDEX "case_history_actor_id_created_at_idx" ON "case_history" USING btree ("actor_id","created_at");--> statement-breakpoint
CREATE UNIQUE INDEX "case_history_idempotency_key_unique" ON "case_history" USING btree ("organization_id","actor_id","idempotency_key") WHERE "case_history"."idempotency_key" is not null;--> statement-breakpoint
CREATE INDEX "case_history_changes_idx" ON "case_history" USING btree ("case_id","sequence") WHERE jsonb_array_length("case_history"."detail"->'changes') > 0;--> statement-breakpoint
CREATE INDEX "case_participants_actor_id_case_id_idx" ON "case_participants" USING btree ("actor_id","case_id");--> statement-breakpoint
CREATE UNIQUE INDEX "cases_external_ref_unique" ON "cases" USING btree ("organization_id",coalesce("external_app", ''),"external_source","external_id") WHERE "cases"."external_source" is not null;--> statement-breakpoint
CREATE INDEX "cases_project_search_idx" ON "cases" USING gin ("project_id","search_vector") WHERE "cases"."final_state" is not null;--> statement-breakpoint
CREATE INDEX "cases_process_id_idx" ON "cases" USING btree ("process_id");--> statement-breakpoint
CREATE INDEX "cases_record_id_idx" ON "cases" USING btree ("record_id");--> statement-breakpoint
CREATE INDEX "cases_intake_form_response_id_idx" ON "cases" USING btree ("intake_form_response_id");--> statement-breakpoint
CREATE INDEX "cases_project_id_updated_at_id_idx" ON "cases" USING btree ("project_id","updated_at","id");--> statement-breakpoint
CREATE INDEX "cases_open_project_updated_idx" ON "cases" USING btree ("project_id","updated_at","id") WHERE "cases"."final_state" is null;--> statement-breakpoint
CREATE INDEX "chat_cards_case_id_state_idx" ON "chat_cards" USING btree ("case_id","state");--> statement-breakpoint
CREATE INDEX "chat_cards_chat_identity_id_idx" ON "chat_cards" USING btree ("chat_identity_id");--> statement-breakpoint
CREATE UNIQUE INDEX "chat_identities_account_unique" ON "chat_identities" USING btree ("organization_id","platform","tenant_id","user_id") WHERE "chat_identities"."revoked_at" is null;--> statement-breakpoint
CREATE INDEX "chat_identities_actor_id_idx" ON "chat_identities" USING btree ("actor_id");--> statement-breakpoint
CREATE INDEX "chat_interactions_chat_card_id_idx" ON "chat_interactions" USING btree ("chat_card_id");--> statement-breakpoint
CREATE UNIQUE INDEX "chat_workspaces_live_unique" ON "chat_workspaces" USING btree ("platform","tenant_id") WHERE "chat_workspaces"."revoked_at" is null;--> statement-breakpoint
CREATE INDEX "check_runs_case_id_idx" ON "check_runs" USING btree ("case_id");--> statement-breakpoint
CREATE INDEX "check_runs_case_requirement_id_idx" ON "check_runs" USING btree ("case_requirement_id");--> statement-breakpoint
CREATE INDEX "check_runs_process_id_check_id_idx" ON "check_runs" USING btree ("process_id","check_id");--> statement-breakpoint
CREATE INDEX "check_runs_process_version_id_idx" ON "check_runs" USING btree ("process_version_id");--> statement-breakpoint
CREATE INDEX "check_runs_decision_id_idx" ON "check_runs" USING btree ("decision_id");--> statement-breakpoint
CREATE INDEX "check_runs_input_hash_idx" ON "check_runs" USING btree ("input_hash");--> statement-breakpoint
CREATE INDEX "check_runs_created_by_actor_id_created_at_idx" ON "check_runs" USING btree ("created_by_actor_id","created_at");--> statement-breakpoint
CREATE INDEX "access_codes_case_id_idx" ON "access_codes" USING btree ("case_id");--> statement-breakpoint
CREATE UNIQUE INDEX "access_codes_current_unique" ON "access_codes" USING btree ("case_id","actor_id") WHERE "access_codes"."replaced_at" is null;--> statement-breakpoint
CREATE INDEX "audit_events_organization_id_occurred_at_idx" ON "audit_events" USING btree ("organization_id","occurred_at");--> statement-breakpoint
CREATE INDEX "audit_events_organization_id_actor_id_occurred_at_idx" ON "audit_events" USING btree ("organization_id","actor_id","occurred_at");--> statement-breakpoint
CREATE INDEX "audit_events_affected_actor_id_idx" ON "audit_events" USING btree ("affected_actor_id");--> statement-breakpoint
CREATE INDEX "audit_events_sign_ins_idx" ON "audit_events" USING btree ("actor_id","occurred_at") WHERE "audit_events"."kind" = 'sign_in.succeeded';--> statement-breakpoint
CREATE INDEX "audit_events_organization_sign_ins_idx" ON "audit_events" USING btree ("organization_id","occurred_at") WHERE "audit_events"."kind" = 'sign_in.succeeded';--> statement-breakpoint
CREATE INDEX "audit_events_invitations_idx" ON "audit_events" USING btree ("subject_id","occurred_at") WHERE "audit_events"."kind" = 'member.invited';--> statement-breakpoint
CREATE INDEX "case_reminders_actor_id_remind_at_idx" ON "case_reminders" USING btree ("actor_id","remind_at");--> statement-breakpoint
CREATE INDEX "comment_resolutions_comment_id_created_at_idx" ON "comment_resolutions" USING btree ("comment_id","created_at");--> statement-breakpoint
CREATE INDEX "comment_versions_comment_id_created_at_idx" ON "comment_versions" USING btree ("comment_id","created_at");--> statement-breakpoint
CREATE INDEX "comments_case_id_created_at_idx" ON "comments" USING btree ("case_id","created_at");--> statement-breakpoint
CREATE INDEX "comments_author_actor_id_case_id_idx" ON "comments" USING btree ("author_actor_id","case_id");--> statement-breakpoint
CREATE INDEX "comments_record_id_idx" ON "comments" USING btree ("record_id");--> statement-breakpoint
CREATE INDEX "comments_parent_comment_id_idx" ON "comments" USING btree ("parent_comment_id");--> statement-breakpoint
CREATE INDEX "delivery_failures_case_id_idx" ON "delivery_failures" USING btree ("case_id");--> statement-breakpoint
CREATE UNIQUE INDEX "delivery_failures_notification_unique" ON "delivery_failures" USING btree ("notification_id","failure") WHERE "delivery_failures"."notification_id" is not null;--> statement-breakpoint
CREATE UNIQUE INDEX "delivery_failures_unopened_unique" ON "delivery_failures" USING btree ("assignment_id","actor_id") WHERE "delivery_failures"."failure" = 'unopened';--> statement-breakpoint
CREATE INDEX "events_organization_id_sequence_idx" ON "events" USING btree ("organization_id","sequence");--> statement-breakpoint
CREATE INDEX "events_organization_id_project_id_sequence_idx" ON "events" USING btree ("organization_id","project_id","sequence");--> statement-breakpoint
CREATE INDEX "events_case_id_idx" ON "events" USING btree ("case_id");--> statement-breakpoint
CREATE INDEX "idempotency_keys_expires_at_idx" ON "idempotency_keys" USING btree ("expires_at");--> statement-breakpoint
CREATE INDEX "jobs_run_at_idx" ON "jobs" USING btree ("run_at") WHERE "jobs"."completed_at" is null and "jobs"."locked_at" is null;--> statement-breakpoint
CREATE INDEX "jobs_locked_at_idx" ON "jobs" USING btree ("locked_at") WHERE "jobs"."completed_at" is null and "jobs"."locked_at" is not null;--> statement-breakpoint
CREATE UNIQUE INDEX "jobs_organization_id_key_pending_unique" ON "jobs" USING btree ("organization_id","key") WHERE "jobs"."completed_at" is null and "jobs"."key" is not null;--> statement-breakpoint
CREATE INDEX "magic_links_assignment_id_idx" ON "magic_links" USING btree ("assignment_id");--> statement-breakpoint
CREATE INDEX "magic_links_actor_id_idx" ON "magic_links" USING btree ("actor_id");--> statement-breakpoint
CREATE INDEX "magic_links_expires_at_idx" ON "magic_links" USING btree ("expires_at");--> statement-breakpoint
CREATE INDEX "notifications_assignment_id_idx" ON "notifications" USING btree ("assignment_id");--> statement-breakpoint
CREATE INDEX "notifications_actor_id_idx" ON "notifications" USING btree ("actor_id");--> statement-breakpoint
CREATE INDEX "notifications_case_id_idx" ON "notifications" USING btree ("case_id");--> statement-breakpoint
CREATE INDEX "notifications_actor_id_case_id_created_at_idx" ON "notifications" USING btree ("actor_id","case_id","created_at");--> statement-breakpoint
CREATE INDEX "notifications_held_idx" ON "notifications" USING btree ("organization_id","actor_id") WHERE "notifications"."held" and "notifications"."sent_at" is null and "notifications"."dropped_at" is null;--> statement-breakpoint
CREATE INDEX "sessions_actor_id_idx" ON "sessions" USING btree ("actor_id");--> statement-breakpoint
CREATE INDEX "sessions_expires_at_idx" ON "sessions" USING btree ("expires_at");--> statement-breakpoint
CREATE INDEX "unsent_texts_updated_at_idx" ON "unsent_texts" USING btree ("updated_at");--> statement-breakpoint
CREATE INDEX "view_favorites_view_id_idx" ON "view_favorites" USING btree ("view_id");--> statement-breakpoint
CREATE INDEX "view_favorites_project_id_idx" ON "view_favorites" USING btree ("project_id");--> statement-breakpoint
CREATE INDEX "view_preferences_project_id_idx" ON "view_preferences" USING btree ("project_id");--> statement-breakpoint
CREATE INDEX "view_subscriptions_view_id_idx" ON "view_subscriptions" USING btree ("view_id");--> statement-breakpoint
CREATE INDEX "view_subscriptions_project_id_idx" ON "view_subscriptions" USING btree ("project_id");--> statement-breakpoint
CREATE UNIQUE INDEX "view_tabs_view_process_unique" ON "view_tabs" USING btree ("view_id","process_id") WHERE "view_tabs"."process_id" is not null;--> statement-breakpoint
CREATE UNIQUE INDEX "view_tabs_view_record_unique" ON "view_tabs" USING btree ("view_id","record_id") WHERE "view_tabs"."record_id" is not null;--> statement-breakpoint
CREATE INDEX "view_tabs_process_id_idx" ON "view_tabs" USING btree ("process_id");--> statement-breakpoint
CREATE INDEX "view_tabs_record_id_idx" ON "view_tabs" USING btree ("record_id");--> statement-breakpoint
CREATE INDEX "view_tabs_project_id_idx" ON "view_tabs" USING btree ("project_id");--> statement-breakpoint
CREATE INDEX "views_project_id_idx" ON "views" USING btree ("project_id");--> statement-breakpoint
CREATE INDEX "views_owner_actor_id_idx" ON "views" USING btree ("owner_actor_id");--> statement-breakpoint
CREATE UNIQUE INDEX "account_connections_live_unique" ON "account_connections" USING btree ("organization_id","actor_id","provider","purpose") WHERE "account_connections"."revoked_at" is null;--> statement-breakpoint
CREATE INDEX "context_items_project_search_idx" ON "context_items" USING gin ("project_id","search_vector");--> statement-breakpoint
CREATE INDEX "context_links_case_id_idx" ON "context_links" USING btree ("case_id");--> statement-breakpoint
CREATE INDEX "document_versions_file_id_idx" ON "document_versions" USING btree ("file_id");--> statement-breakpoint
CREATE INDEX "document_versions_watched_idx" ON "document_versions" USING btree ("id") WHERE "document_versions"."source" <> 'upload' and "document_versions"."source_changed_at" is null;--> statement-breakpoint
CREATE INDEX "files_organization_id_sha256_idx" ON "files" USING btree ("organization_id","sha256");--> statement-breakpoint
CREATE INDEX "pending_uploads_document_id_idx" ON "pending_uploads" USING btree ("document_id");--> statement-breakpoint
CREATE INDEX "pending_uploads_expires_at_idx" ON "pending_uploads" USING btree ("expires_at");--> statement-breakpoint
CREATE INDEX "renditions_file_id_idx" ON "renditions" USING btree ("file_id");--> statement-breakpoint
CREATE INDEX "renditions_project_search_idx" ON "renditions" USING gin ("project_id","search_vector");--> statement-breakpoint
CREATE INDEX "draft_events_draft_id_idx" ON "draft_events" USING btree ("draft_id");--> statement-breakpoint
CREATE INDEX "draft_outcomes_case_id_resolved_at_idx" ON "draft_outcomes" USING btree ("case_id","resolved_at");--> statement-breakpoint
CREATE INDEX "drafts_owner_status_idx" ON "drafts" USING btree ("organization_id","owner_actor_id","status");--> statement-breakpoint
CREATE UNIQUE INDEX "drafts_open_retry_unique" ON "drafts" USING btree ("organization_id","owner_actor_id","drafted_via","operation","input_hash") WHERE "drafts"."status" = 'open';--> statement-breakpoint
CREATE INDEX "drafts_case_id_idx" ON "drafts" USING btree ("case_id");--> statement-breakpoint
CREATE INDEX "permission_rules_installation_id_idx" ON "permission_rules" USING btree ("installation_id");--> statement-breakpoint
CREATE INDEX "form_responses_form_version_id_idx" ON "form_responses" USING btree ("form_version_id");--> statement-breakpoint
CREATE INDEX "import_jobs_object_id_created_at_idx" ON "import_jobs" USING btree ("object_id","created_at");--> statement-breakpoint
CREATE INDEX "query_runs_project_id_actor_id_idx" ON "query_runs" USING btree ("project_id","actor_id");--> statement-breakpoint
CREATE INDEX "query_runs_replays_run_id_idx" ON "query_runs" USING btree ("replays_run_id");--> statement-breakpoint
CREATE INDEX "meeting_attendees_meeting_id_idx" ON "meeting_attendees" USING btree ("meeting_id");--> statement-breakpoint
CREATE INDEX "meeting_cases_case_id_idx" ON "meeting_cases" USING btree ("case_id");--> statement-breakpoint
CREATE INDEX "meeting_consent_events_meeting_id_occurred_at_idx" ON "meeting_consent_events" USING btree ("meeting_id","occurred_at");--> statement-breakpoint
CREATE INDEX "meetings_project_id_starts_at_idx" ON "meetings" USING btree ("project_id","starts_at");--> statement-breakpoint
CREATE INDEX "platform_subscriptions_meeting_id_idx" ON "platform_subscriptions" USING btree ("meeting_id");--> statement-breakpoint
CREATE INDEX "transcript_segments_project_search_idx" ON "transcript_segments" USING gin ("project_id","search_vector");--> statement-breakpoint
CREATE UNIQUE INDEX "oauth_clients_live_slug_unique" ON "oauth_clients" USING btree ("organization_id","slug") WHERE "oauth_clients"."revoked_at" is null;--> statement-breakpoint
CREATE UNIQUE INDEX "oauth_clients_live_unique" ON "oauth_clients" USING btree ("organization_id","client_id") WHERE "oauth_clients"."revoked_at" is null;--> statement-breakpoint
CREATE INDEX "oauth_grants_oauth_client_id_idx" ON "oauth_grants" USING btree ("oauth_client_id");--> statement-breakpoint
CREATE INDEX "oauth_grants_actor_id_idx" ON "oauth_grants" USING btree ("actor_id");--> statement-breakpoint
CREATE INDEX "oauth_retired_tokens_oauth_grant_id_idx" ON "oauth_retired_tokens" USING btree ("oauth_grant_id");--> statement-breakpoint
CREATE UNIQUE INDEX "external_participants_organization_id_email_unique" ON "external_participants" USING btree ("organization_id",lower("email"));--> statement-breakpoint
CREATE INDEX "external_participants_party_record_id_idx" ON "external_participants" USING btree ("party_record_id");--> statement-breakpoint
CREATE INDEX "records_object_id_id_idx" ON "records" USING btree ("object_id","id");--> statement-breakpoint
CREATE INDEX "records_object_id_updated_at_id_idx" ON "records" USING btree ("object_id","updated_at","id");--> statement-breakpoint
CREATE INDEX "records_import_id_idx" ON "records" USING btree ("import_id") WHERE "records"."import_id" is not null;--> statement-breakpoint
CREATE INDEX "page_revisions_project_search_idx" ON "page_revisions" USING gin ("project_id","search_vector");--> statement-breakpoint
CREATE INDEX "pages_case_id_idx" ON "pages" USING btree ("case_id");--> statement-breakpoint
CREATE INDEX "text_references_target_kind_target_id_idx" ON "text_references" USING btree ("target_kind","target_id");--> statement-breakpoint
CREATE INDEX "text_references_source_kind_source_id_idx" ON "text_references" USING btree ("source_kind","source_id");--> statement-breakpoint
CREATE INDEX "text_references_case_id_idx" ON "text_references" USING btree ("case_id");--> statement-breakpoint
CREATE INDEX "policy_versions_project_search_idx" ON "policy_versions" USING gin ("project_id","search_vector");--> statement-breakpoint
CREATE INDEX "processes_object_id_idx" ON "processes" USING btree ("object_id");--> statement-breakpoint
CREATE INDEX "disposals_meeting_id_idx" ON "disposals" USING btree ("meeting_id");--> statement-breakpoint
CREATE INDEX "held_copies_subject_kind_subject_id_idx" ON "held_copies" USING btree ("subject_kind","subject_id");--> statement-breakpoint
CREATE INDEX "hold_exports_legal_hold_id_idx" ON "hold_exports" USING btree ("legal_hold_id");--> statement-breakpoint
CREATE UNIQUE INDEX "actor_grants_live_unique" ON "actor_grants" USING btree ("actor_id","project_id","permission") WHERE "actor_grants"."revoked_at" is null;--> statement-breakpoint
CREATE UNIQUE INDEX "actors_one_system_per_organization" ON "actors" USING btree ("organization_id") WHERE "actors"."kind" = 'system';--> statement-breakpoint
CREATE UNIQUE INDEX "actors_one_check_per_organization" ON "actors" USING btree ("organization_id") WHERE "actors"."kind" = 'check';--> statement-breakpoint
CREATE UNIQUE INDEX "join_domains_domain_verified_unique" ON "join_domains" USING btree ("domain") WHERE "join_domains"."verified_at" IS NOT NULL;--> statement-breakpoint
CREATE UNIQUE INDEX "members_organization_id_email_unique" ON "members" USING btree ("organization_id",lower("email")) WHERE "members"."status" IN ('active', 'invited');--> statement-breakpoint
CREATE UNIQUE INDEX "organization_settings_teams_tenant_unique" ON "organization_settings" USING btree ("teams_tenant_id") WHERE "organization_settings"."teams_tenant_id" IS NOT NULL;--> statement-breakpoint
CREATE INDEX "role_grants_role_id_idx" ON "role_grants" USING btree ("role_id");