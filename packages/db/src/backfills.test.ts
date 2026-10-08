import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import {
  attributeCurrencyBackfill,
  caseTitleBackfill,
  checkActorBackfill,
  commentDeleterBackfill,
  commentVersionBackfill,
  eventProjectBackfill,
  formCurrencyBackfill,
  migrationText,
  ownershipBackfill,
  readAllBackfill,
  subjectActorBackfill,
} from "./backfills.ts";

const migration = (name: string) =>
  readFileSync(new URL(`../migrations/${name}.sql`, import.meta.url), "utf8");

describe("backfills", () => {
  it("run in their migration as the tests run them", () => {
    expect(migration("0012_web_reads_rls")).toContain(migrationText(eventProjectBackfill));
    expect(migration("0014_form_currency")).toContain(migrationText(formCurrencyBackfill));
    expect(migration("0015_read_all")).toContain(migrationText(readAllBackfill));
    expect(migration("0017_case_ownership_rls")).toContain(migrationText(ownershipBackfill));
    expect(migration("0021_case_title")).toContain(migrationText(caseTitleBackfill));
    expect(migration("0024_comment_moderation")).toContain(migrationText(commentDeleterBackfill));
    expect(migration("0025_comment_versions")).toContain(migrationText(commentVersionBackfill));
    expect(migration("0027_attribute_currency")).toContain(
      migrationText(attributeCurrencyBackfill),
    );
    expect(migration("0034_case_history_checks")).toContain(migrationText(subjectActorBackfill));
    expect(migration("0035_check_actor")).toContain(migrationText(checkActorBackfill));
  });
});
