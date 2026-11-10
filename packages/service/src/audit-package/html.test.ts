import { readFileSync } from "node:fs";
import { type HistorySentenceEntry, historySentence, overrideSentence } from "@ofrecord/engine";
import { htmlText } from "@ofrecord/ports/testing";
import { AuditBundle } from "@ofrecord/schemas";
import { channelWords } from "@ofrecord/schemas/channel-words";
import { describe, expect, it } from "vitest";
import { palette } from "../palette.ts";
import { unresolvedIds } from "../testing/audit-scenario.ts";
import { escapeHtml } from "../text.ts";
import { sequenceIntegrity } from "./bundle.ts";
import {
  packageFooterHtml,
  packageHeaderHtml,
  renderPackageHtml,
  timelineSentences,
} from "./html.ts";
import { bundleIndex } from "./lookup.ts";

/** A small bundle written by hand: a Case that moved to a second version and lost an entry. */
const id = (n: number) => `00000000-0000-7000-8000-${String(n).padStart(12, "0")}`;
const ORG = id(1);
const PROJECT = id(2);
const CASE = id(3);
const RECORD = id(4);
const OBJECT = id(5);
const PROCESS = id(6);
const V1 = id(7);
const V2 = id(8);
const ANA = id(9);
const SAM = id(10);
const COMMENT = id(11);
const REPLY = id(12);
const H1 = id(21);
const H2 = id(22);
const H4 = id(24);

const definition = (extra: { id: string; name: string }[] = []) => ({
  schemaVersion: 2 as const,
  name: "Purchase request",
  intake: "purchase-request",
  requirements: [
    {
      id: "budget",
      name: "Budget <review> & sign-off",
      kind: "review" as const,
      satisfiedBy: { any: true as const },
      assignment: { role: "Finance" },
    },
    ...extra.map((r) => ({
      ...r,
      kind: "review" as const,
      satisfiedBy: { any: true as const },
      assignment: { role: "Finance" },
    })),
  ],
  milestones: [{ id: "done", name: "Done", requires: ["budget"] }],
});

type Entry = AuditBundle["cases"][number]["history"][number];

const entry = (
  sequence: number,
  historyId: string,
  command: Entry["command"],
  version: string,
  extra: Partial<Entry> = {},
): Entry => ({
  id: historyId,
  case_id: CASE,
  sequence,
  command,
  process_version_id: version,
  requirement_id: null,
  requirement_name: null,
  decision_id: null,
  attribute_value_id: null,
  actor_id: ANA,
  authority: "project.write",
  on_behalf_of_actor_id: null,
  channel: "web",
  reason: null,
  enforcement: null,
  requirement_statuses_before: {},
  requirement_statuses_after: { budget: "open" },
  milestones_before: [],
  milestones_after: [],
  open_requirements_after: ["Budget <review> & sign-off"],
  milestone_names_after: [],
  evidence_ids: [],
  policy_version_ids: [],
  xid: "100",
  occurred_at: `2026-05-0${sequence}T14:05:00.000Z`,
  identification: null,
  detail: { changes: [] },
  check_run_ids: [],
  check_overrides: [],
  ...extra,
});

const versionRow = (versionId: string, n: number, extra: { id: string; name: string }[] = []) => ({
  id: versionId,
  process_id: PROCESS,
  version_number: n,
  definition: definition(extra),
  definition_schema_version: 2,
  verification_report: {
    findings: [
      {
        code: "mandatory-holds" as const,
        level: "ok" as const,
        message: `Version ${n} checks out.`,
      },
    ],
    blocking: false,
  },
  source: null,
  saved_by_actor_id: ANA,
  created_at: "2026-04-01T00:00:00.000Z",
  process: { id: PROCESS, name: "Purchase request" },
});

const difference = {
  introduced: ["inventory"],
  withdrawn: [],
  needsReconfirmation: [],
  remainsValid: [],
  reopened: [],
  milestonesReached: [],
  milestonesLost: [],
  sentences: ["Inventory check is now required."],
  noOneAble: [],
};

/** Sam Lee's Budget decision, signed in on the web, with `extra` laid over it. */
const decisionOf = <T extends object>(extra: T) => ({
  id: id(40),
  case_id: CASE,
  case_requirement_id: id(41),
  requirement_id: "budget",
  history_id: H2,
  requirement_name_snapshot: "Budget",
  outcome: "Approve",
  effect: "satisfies" as const,
  actor_id: SAM,
  actor_display_name_snapshot: "Sam Lee",
  authority: "eligibility" as const,
  on_behalf_of_actor_id: null,
  channel: "web",
  rationale: null as string | null,
  evidence_ids: [],
  policy_version_ids: [],
  due_at_snapshot: null,
  superseded_by_history_id: null,
  reconfirms_decision_id: null,
  occurred_at: "2026-05-02T14:05:00.000Z",
  identification_method: "signed_in" as "signed_in" | "email_link",
  identity_provider: null as string | null,
  sign_in_methods: null,
  sign_in_context_class: null,
  signed_in_at: null,
  sign_in_factors: null,
  sequence: 2,
  superseded_by_sequence: null,
  deadline_met: null,
  check_run_ids: [],
  asks: [],
  condition_requirement_ids: [],
  ...extra,
});

const syntheticBundle = (): AuditBundle =>
  AuditBundle.parse({
    schema_version: 1,
    as_of: "2026-05-09T12:00:00.000Z",
    organization: { id: ORG, name: "Town of Example" },
    project: { id: PROJECT, name: "Purchasing" },
    filter: { case_ids: [CASE], list_cases: null, tree: null, chosen_at: null },
    cases: [
      {
        id: CASE,
        number: 42,
        display_name: "Case 42",
        record: {
          id: RECORD,
          object: { id: OBJECT, name: "Purchase request" },
          display_name: "Pens <and> paper",
        },
        process: { id: PROCESS, name: "Purchase request" },
        process_version_id: V2,
        started_at: "2026-05-01T14:05:00.000Z",
        started_by_actor_id: ANA,
        ended_at: null,
        final_state: null,
        requirements_as_of: [],
        milestones_as_of: [],
        stages_as_of: [],
        history: [
          entry(1, H1, "start_case", V1),
          entry(2, H2, "waive_requirement", V1, {
            requirement_id: "budget",
            requirement_name: "Budget <review> & sign-off",
            reason: "Covered by the <annual> contract & more",
            actor_id: SAM,
          }),
          entry(4, H4, "migrate_case", V2, {
            detail: {
              changes: [
                {
                  kind: "added",
                  requirementId: "inventory",
                  byMigration: true,
                  sequence: 4,
                  at: "2026-05-04T14:05:00.000Z",
                  by: ANA,
                },
              ],
              migration: {
                added: ["inventory"],
                removed: [],
                migrated: [],
                notReAdded: [],
                difference,
              },
            },
          }),
        ],
        decisions: [],
        evidence: [],
        form_responses: [],
        attributes: [],
        attribute_history: [],
        assignments: [],
        comments: [
          {
            id: COMMENT,
            project_id: PROJECT,
            case_id: CASE,
            record_id: null,
            parent_comment_id: null,
            body: `Looks fine <b>to me</b>, **@[Ana](actor:${ANA})**.\n\n- [quote](https://example.com/q)`,
            author_actor_id: SAM,
            channel: "web",
            deleted_at: null,
            deleted_by_actor_id: null,
            created_at: "2026-05-02T10:00:00.000Z",
            edited_at: null,
            versions: [],
            resolutions: [],
          },
          {
            id: REPLY,
            project_id: PROJECT,
            case_id: CASE,
            record_id: null,
            parent_comment_id: COMMENT,
            body: null,
            author_actor_id: ANA,
            channel: "web",
            deleted_at: "2026-05-03T09:30:00.000Z",
            deleted_by_actor_id: SAM,
            created_at: "2026-05-03T09:00:00.000Z",
            edited_at: null,
            versions: [],
            resolutions: [],
          },
        ],
        shares: [],
        migrations: [
          {
            history_id: H4,
            sequence: 4,
            occurred_at: "2026-05-04T14:05:00.000Z",
            actor_id: ANA,
            from_process_version_id: V1,
            to_process_version_id: V2,
            added: ["inventory"],
            removed: [],
            migrated: [],
            not_re_added: [],
            sentences: ["Inventory check is now required."],
          },
        ],
        opens: [],
        notices: [],
        integrity: sequenceIntegrity([1, 2, 4]),
        reopenings: [],
        check_runs: [],
        returned_asks: {},
        meetings: [],
        legal_holds: [],
        disposals: [],
      },
    ],
    actors: [
      {
        id: ANA,
        display_name: "Ana Ruiz",
        kind: "member",
        display_name_snapshots: [],
        organization: { id: ORG, name: "Town of Example" },
        roles_as_of: ["Admin"],
        email: "ana@example.test",
      },
      {
        id: SAM,
        display_name: "Sam Lee",
        kind: "member",
        display_name_snapshots: ["Samuel Lee"],
        organization: { id: ORG, name: "Town of Example" },
        roles_as_of: [],
        email: "sam@example.test",
      },
    ],
    clients: [],
    policy_versions: [],
    process_versions: [
      versionRow(V1, 1),
      versionRow(V2, 2, [{ id: "inventory", name: "Inventory check" }]),
    ],
  });

const FONT = "'Liberation Sans', 'DejaVu Sans', Arial, Helvetica, sans-serif";

/** The generation record, and the lookups and sentences the job builds once from `bundle`. */
const metaOf = (bundle: AuditBundle) => ({
  generatedAt: "2026-05-09T12:30:00.000Z",
  generatedBy: "Ana Ruiz",
  packageHash: "a".repeat(64),
  files: [{ path: "package.json", sha256: "b".repeat(64), size_bytes: 1234 }],
  index: bundleIndex(bundle),
  sentences: timelineSentences(bundle),
  checkAt: "https://ofrecord.example/verify",
});

describe("the package HTML", () => {
  const bundle = syntheticBundle();
  const html = renderPackageHtml(bundle, metaOf(bundle));
  const lines = htmlText(html);
  const text = lines.join("\n");

  it("says the package alone proves its files agree, and OfRecord's record that OfRecord made it", () => {
    expect(text).toContain(
      "With the package alone, 1 and 2 below show that its files agree with one another and with the package hash: that nothing in them changed after the hashes were written. They cannot show who wrote them. Only 3, which asks OfRecord, shows OfRecord made this package.",
    );
    const check = `https://ofrecord.example/verify?package_hash=${"a".repeat(64)}`;
    expect(text).toContain(
      `Confirm OfRecord issued this package hash: open ${check}. It answers whether OfRecord generated a package with that hash`,
    );
    expect(text).toContain(
      "For a copy whose hash you computed yourself, open https://ofrecord.example/verify and enter it there.",
    );
    expect(text).not.toContain("was changed after the package was made");
  });

  it("links its own check, with its hash, from the cover and the Integrity section (CMP-10)", () => {
    const href = `href="https://ofrecord.example/verify?package_hash=${"a".repeat(64)}"`;
    // The cover's Check it row, and step 3 of How to check.
    expect(html.split(href).length - 1).toBe(2);
    const cover = html.slice(html.indexOf('<section class="cover">'));
    expect(cover.slice(0, cover.indexOf("</section>"))).toContain(href);
    // A deployment with no public address keeps the sentence that names /verify.
    const unaddressed = htmlText(
      renderPackageHtml(bundle, { ...metaOf(bundle), checkAt: null }),
    ).join("\n");
    expect(unaddressed).toContain(
      "Confirm OfRecord issued this package hash: open /verify on the OfRecord that made it and enter the package hash.",
    );
    expect(unaddressed).not.toContain("package_hash=");
  });

  it("never wraps a command a reader copies, since a PDF breaks a line after a hyphen (X-N8)", () => {
    expect(html).toContain(".command { white-space: nowrap; }");
    const sealed = renderPackageHtml(bundle, {
      ...metaOf(bundle),
      seal: {
        keyId: "c".repeat(64),
        keysAt: "https://ofrecord.example/verify/keys",
        timestamp: { authority: "timestamp.test", at: "2026-05-09T12:30:00.000Z" },
      },
    });
    for (const command of [
      "shasum -a 256 package.json",
      "openssl pkey -pubin -in signing-key.pem -outform DER | shasum -a 256",
      "openssl ts -reply -in package.tsr -text",
    ])
      expect(sealed).toContain(`<code class="command">${command}</code>`);
  });

  it("has the cover, then sections 2 to 12 in order, each on a new page", () => {
    const titles = lines.filter((l) => /^\d+\. /.test(l));
    expect(titles).toEqual([
      "2. Summary",
      "3. Timeline",
      "4. Decisions",
      "5. Evidence",
      "6. Attribute history",
      "7. Actors",
      "8. Policy versions",
      "9. Steps",
      "10. Shares and comments",
      "11. Certificate",
      "12. Integrity",
    ]);
    expect(html.match(/<section>/g)).toHaveLength(11);
    expect(html).toContain('<section class="cover">');
    expect(text).toContain("This package reflects the record as of 9 May 2026, 12:00:00 UTC.");
    expect(text).toContain("Generated\n9 May 2026, 12:30 UTC by Ana Ruiz");
    expect(text).toContain("Case number\n42");
    expect(text).toContain(`Case id\n${CASE}`);
    expect(text).not.toContain("Case\nCase 42");
    expect(html).toContain("<h1>Case 42: Pens &lt;and&gt; paper</h1>");
  });

  it("counts the actors the Actors section lists, and leaves an item toward no requirement unnamed", () => {
    const base = syntheticBundle();
    const [c] = base.cases;
    if (!c) throw new Error("no case");
    const item = {
      id: id(30),
      case_id: CASE,
      case_requirement_id: null,
      requirement_id: null,
      kind: "form_response" as const,
      document_version_id: null,
      form_response_id: null,
      role: null,
      supersedes_evidence_id: null,
      channel: "web" as const,
      history_id: H1,
      created_at: "2026-05-01T09:00:00.000Z",
      created_by_actor_id: ANA,
      sequence: 1,
      requirement_name: null,
      document: null,
    };
    const system = {
      id: id(31),
      display_name: "OfRecord",
      kind: "system" as const,
      display_name_snapshots: [],
      organization: { id: ORG, name: "Town of Example" },
      roles_as_of: [],
      email: null,
    };
    const more = { ...base, cases: [{ ...c, evidence: [item] }], actors: [...base.actors, system] };
    const shown = htmlText(renderPackageHtml(more, metaOf(more))).join("\n");
    expect(shown).toContain("Distinct actors\n3");
    expect(shown).toContain("Step\nRole\nNone");
    expect(shown).not.toContain("The case");
  });

  it("names a decider's kind in words", () => {
    const base = syntheticBundle();
    const [c] = base.cases;
    if (!c) throw new Error("no case");
    const decision = decisionOf({
      channel: "email" as const,
      rationale: null,
      occurred_at: "2026-05-02T14:05:00.000Z",
      identification_method: "email_link" as const,
      identity_provider: null,
      sequence: 2,
    });
    const actors = base.actors.map((a) =>
      a.id === SAM ? { ...a, kind: "external_participant" as const } : a,
    );
    const withDecision = { ...base, actors, cases: [{ ...c, decisions: [decision] }] };
    const shown = htmlText(renderPackageHtml(withDecision, metaOf(withDecision))).join("\n");
    expect(shown).toContain("Decided by\nSam Lee (external participant)");
    // A sign-in the provider said was multi-factor reads so in the decision and the certificate.
    const signedIn = {
      ...decision,
      identification_method: "signed_in" as const,
      identity_provider: "https://agency.okta.com",
      sign_in_methods: ["pwd", "otp"],
      signed_in_at: "2026-05-02T14:01:00.000Z",
      sign_in_factors: "multi" as const,
    };
    const multi = { ...base, cases: [{ ...c, decisions: [signedIn] }] };
    const read = htmlText(renderPackageHtml(multi, metaOf(multi))).join("\n");
    expect(
      read.match(/Signed in through Okta, multi-factor, 4 minutes before deciding/g)?.length,
    ).toBeGreaterThanOrEqual(2);
  });

  it("names a client, an App and the System by name in every Channel cell, and no channel by its id", () => {
    const base = syntheticBundle();
    const [c] = base.cases;
    if (!c) throw new Error("no case");
    const client = "mcp:claude-code" as const;
    const value = (n: number, channel: "mcp:claude-code" | "app:expense-sync") => ({
      id: id(50 + n),
      attribute_id: id(49),
      attribute: "note",
      value: `Note ${n}`,
      ordinal: 0,
      active_from: "2026-05-02T14:05:00.000Z",
      active_until: null,
      channel,
      history_id: null,
      created_by_actor_id: ANA,
      case_id: CASE,
      attribute_name: "Note",
      value_text: `Note ${n}`,
      history_sequence: null,
    });
    const named = AuditBundle.parse({
      ...base,
      clients: [{ channel: client, name: "Claude Code" }],
      cases: [
        {
          ...c,
          history: c.history.map((h) => (h.id === H2 ? { ...h, channel: client } : h)),
          decisions: [
            decisionOf({ channel: client }),
            decisionOf({ id: id(42), history_id: H4, channel: "system", sequence: 4 }),
          ],
          attributes: [
            { id: id(49), slug: "note", name: "Note", type: "text", owner_kind: "object" },
          ],
          attribute_history: [value(1, client), value(2, "app:expense-sync")],
        },
      ],
    });
    const html = renderPackageHtml(named, metaOf(named));
    const shown = htmlText(html).join("\n");
    expect(shown).toContain(` ${channelWords(client, "Claude Code")}: Covered by`);
    expect(html).toContain("<dt>Channel</dt><dd>Claude Code</dd>");
    expect(html).toContain("<dt>Channel</dt><dd>OfRecord</dd>");
    expect(html).toContain("<td>App</td>");
    expect(shown).not.toMatch(/mcp:|app:/);
  });

  it("names the package hash one way, says what it hashes once, and speaks of no later phase", () => {
    expect(text.match(/Package hash\n/g)).toHaveLength(2);
    expect(text).toContain("The package hash is the SHA-256 of package.json.");
    expect(text).toContain("Shares\nNo shares by 9 May 2026, 12:00:00 UTC.");
    expect(text).not.toMatch(/Hash of|later phase/);
  });

  it("escapes every value and runs nothing", () => {
    expect(html).not.toContain("<review>");
    expect(html).not.toContain("<b>to me</b>");
    expect(html).toContain("Budget &lt;review&gt; &amp; sign-off");
    expect(text).toContain("Pens <and> paper");
    expect(text).toContain(
      "Sam Lee waived Budget <review> & sign-off: Covered by the <annual> contract & more.",
    );
    // Nothing loads; the one address a reader may follow is the package's own check (CMP-10).
    const check = `href="https://ofrecord.example/verify?package_hash=${"a".repeat(64)}"`;
    expect(html.replaceAll(check, "")).not.toMatch(/<script|<link|<img|src=|href=|url\(/i);
    expect(html).toContain(
      `<meta http-equiv="Content-Security-Policy" content="default-src 'none'; style-src 'unsafe-inline'; img-src data:">`,
    );
    expect(escapeHtml(`<a href="x">'&'</a>`)).toBe(
      "&lt;a href=&quot;x&quot;&gt;&#39;&amp;&#39;&lt;/a&gt;",
    );
  });

  it("prints for paper with the design system's tokens and no animation", () => {
    const style = /<style>([\s\S]*)<\/style>/.exec(html)?.[1] ?? "";
    expect(style).toContain("break-before: page");
    expect(style).toContain("thead { display: table-header-group; }");
    expect(style).toContain("tr { break-inside: avoid; }");
    expect(style).toContain(`--font-sans: ${FONT};`);
    for (const token of [
      "--background",
      "--foreground",
      "--muted-foreground",
      "--border",
      "--radius",
    ])
      expect(style).toContain(`${token}:`);
    expect(style).not.toMatch(/\btransition\b|animation/);
  });

  it("declares each design token with the value packages/ui/src/styles/theme.css gives it", () => {
    // A palette change moves the package's bytes, so it cannot happen here without this failing.
    const theme = readFileSync(
      new URL("../../../ui/src/styles/theme.css", import.meta.url),
      "utf8",
    );
    const declared = (css: string, selector: string) => {
      const start = css.indexOf(`${selector} {`);
      const body = css.slice(css.indexOf("{", start) + 1, css.indexOf("}", start));
      return new Map([...body.matchAll(/(--[\w-]+):\s*([^;]+);/g)].map((m) => [m[1], m[2]]));
    };
    const light = declared(theme, "\n:root");
    const tokens = [...declared(/<style>([\s\S]*)<\/style>/.exec(html)?.[1] ?? "", ":root")];
    // The package names its own print fonts; every other token is the design system's.
    const colours = tokens.filter(([name]) => name !== "--font-sans");
    expect(colours.length).toBeGreaterThanOrEqual(7);
    for (const [name, value] of colours) expect([name, value]).toEqual([name, light.get(name)]);
  });

  it("shows a deleted comment, the versions the case ran under, the migration, and a sequence gap", () => {
    expect(html).toContain(
      `Looks fine &lt;b&gt;to me&lt;/b&gt;, <strong><span>@Ana Ruiz</span></strong>.</p><ul><li>quote (https://example.com/q)</li></ul>`,
    );
    expect(text).toContain("Reply. [deleted by Sam Lee at 3 May 2026, 09:30 UTC]");
    const [c] = bundle.cases as [AuditBundle["cases"][number]];
    const own = c.comments.map((x) => ({ ...x, deleted_by_actor_id: x.deleted_at && ANA }));
    const owned = { ...bundle, cases: [{ ...c, comments: own }] };
    const shown = htmlText(renderPackageHtml(owned, metaOf(owned)));
    expect(shown.join("\n")).toContain("Reply. [deleted at 3 May 2026, 09:30 UTC]");
    expect(text).toContain("Purchase request version 1");
    expect(text).toContain("Purchase request version 2");
    expect(text).toContain("Inventory check Review Standard");
    expect(text).toContain("Entry 4: moved from version 1 to version 2 by Ana Ruiz.");
    expect(text).toContain("Inventory check is now required.");
    expect(text).toContain(
      "Ana Ruiz moved the case to Purchase request version 2. Inventory check was added by the new version.",
    );
    expect(text).toContain("History sequence numbers for Case 42 are not contiguous. Missing: 3.");
    expect(html).toContain('class="gap"');
    expect(text).toContain("Samuel Lee");
  });

  it("repeats the case and as-of time at the top of each page and the package hash at the bottom", () => {
    expect(htmlText(packageHeaderHtml(bundle))).toEqual([
      `Case 42 · Case id ${CASE} · As of 9 May 2026, 12:00:00 UTC`,
    ]);
    expect(packageFooterHtml("a".repeat(64))).toContain('<span class="pageNumber"></span>');
    expect(htmlText(packageFooterHtml("a".repeat(64)))).toEqual([
      `Package hash ${"a".repeat(64)} · Page of`,
    ]);
    // Chromium darkens light text in the header and footer bands unless told not to.
    for (const band of [packageHeaderHtml(bundle), packageFooterHtml("a".repeat(64))]) {
      expect(band).toContain("-webkit-print-color-adjust:exact;print-color-adjust:exact;");
      expect(band).toContain(`color:${palette.light["muted-foreground"]};`);
      expect(band).toContain(`font-family:${FONT}`);
    }
  });

  it("leaves no id unnamed", () => {
    expect(unresolvedIds(bundle)).toEqual([]);
    expect(unresolvedIds({ ...bundle, actors: [] })).toContain(SAM);
    // The engine's sentence, from literal facts: Ana Ruiz started it on the web.
    const started = historySentence(
      {
        command: "start_case",
        process_version_id: "pv1",
        requirement_id: null,
        decision_id: null,
        attribute_value_id: null,
        actor_id: ANA,
        authority: "project.write",
        on_behalf_of_actor_id: null,
        channel: "web",
        reason: null,
        milestones_before: [],
        milestones_after: [],
        open_requirements_after: [],
        milestone_names_after: [],
        evidence_ids: [],
        detail: { changes: [] },
      } satisfies HistorySentenceEntry,
      {
        actors: { [ANA]: "Ana Ruiz" },
        requirements: {},
        milestones: {},
        attributes: {},
        outcomes: {},
        evidence: {},
        values: {},
        processVersions: {},
      },
    );
    expect(timelineSentences(bundle).get(H1)?.sentence).toBe(started);
  });

  it("prints the automated checks before integrity: each run as stored, the submits, and the returns", () => {
    const base = syntheticBundle();
    const [c] = base.cases;
    if (!c) throw new Error("no case");
    const RUN = id(50);
    const HIDDEN = id(51);
    const RETURN = id(52);
    const check = {
      id: "vendor",
      name: "Vendor <named>",
      question: "Is the vendor named?",
      answer: { type: "yes_no" as const },
      reads: [{ field: "vendor" }],
      setting: "require" as const,
    };
    const run = (runId: string, extra: Record<string, unknown> = {}) => ({
      id: runId,
      project_id: PROJECT,
      process_id: PROCESS,
      process_version_id: V2,
      check_id: "vendor",
      check_snapshot: check,
      attached_to: "form" as const,
      moment: "submit" as const,
      case_id: CASE,
      case_requirement_id: null,
      decision_id: null,
      ask_id: null,
      inputs: [
        {
          read: { field: "vendor" },
          source: "form_field" as const,
          label: "Vendor",
          ref: {},
          sha256: "c".repeat(64),
          length: 4,
          cut: false,
          sent: true,
        },
      ],
      input_hash: "d".repeat(64),
      questions: [],
      answers: [{ id: "vendor", type: "yes_no", yes: 0.2, confidence: 0.8 }],
      result: "concern" as const,
      unavailable_reason: null,
      confidence: 0.8,
      compared: null,
      steering_suspected: false,
      setting_authored: "require" as const,
      setting_in_force: "require" as const,
      threshold: 0.8,
      sampled: false,
      adapter: "endpoint",
      model_name: "judge",
      model_version: "3",
      input_units: 10,
      output_units: 1,
      latency_ms: 40,
      channel: "web",
      asked_by_actor_id: ANA,
      created_at: "2026-05-02T14:00:00.000Z",
      check_name: "Vendor <named>",
      check_version: 2,
      requirement_id: null,
      requirement_name: null,
      requester_sentence: null,
      reviewer_sentences: ["The check Vendor <named> found a concern. Confidence 80%."],
      override: null,
      sequence: 2,
      ...extra,
    });
    const hidden = run(HIDDEN, {
      sampled: true,
      result: null,
      confidence: null,
      answers: null,
      reviewer_sentences: [],
      sequence: null,
    });
    const reasons = [
      {
        check_run_id: RUN,
        check_id: "vendor",
        reason_kind: "other" as const,
        reason: "Trades as Acme",
      },
    ];
    const ret = decisionOf({
      id: RETURN,
      history_id: H4,
      outcome: "Return",
      effect: "returns" as const,
      rationale: "Old quote.",
      occurred_at: "2026-05-04T14:05:00.000Z",
      identity_provider: "https://id.example.test/realms/acme",
      sequence: 4,
      check_run_ids: [RUN],
      asks: [
        {
          id: "1",
          about: { other: true as const },
          text: "Say who signs.",
          origin: "named" as const,
        },
      ],
    });
    const withRuns = AuditBundle.parse({
      ...base,
      cases: [
        {
          ...c,
          history: c.history.map((h) =>
            h.sequence === 2
              ? { ...h, check_run_ids: [RUN, HIDDEN], check_overrides: reasons }
              : { ...h, check_run_ids: [], check_overrides: [] },
          ),
          decisions: [ret],
          check_runs: [run(RUN), hidden],
        },
      ],
    });
    const shown = htmlText(renderPackageHtml(withRuns, metaOf(withRuns))).join("\n");
    expect(shown.match(/^\d+\. .*$/gm)?.slice(-3)).toEqual([
      "11. Automated checks",
      "12. Certificate",
      "13. Integrity",
    ]);
    expect(shown).toContain(
      "Results are printed as stored. Nothing was run again to build this package.",
    );
    expect(shown).toContain(
      "Vendor <named>\nQuestion\nIs the vendor named?\nVersion\n2\nRead\nVendor\nAnswer\nNo\nConfidence\n80%",
    );
    expect(shown).toContain(
      "Setting\nAs authored require, in force require\nModel\nendpoint, judge 3",
    );
    expect(shown).toMatch(/When\n.*, at submit, for /);
    expect(shown).toContain(
      "Not shown: this run was in the sample and no person had decided by 9 May 2026, 12:00:00 UTC.",
    );
    expect(shown).toContain("Sam Lee waived Budget <review> & sign-off");
    const [overridden] = overrideSentence({
      name: "Vendor <named>",
      settingInForce: "require",
      result: "concern",
      unavailableReason: null,
      confidence: 0.8,
      steering: false,
      cut: false,
      override: { person: "Sam Lee", reasonKind: "other", reason: "Trades as Acme" },
    });
    expect(shown).toContain(overridden);
    expect(shown).toContain("Check runs\nVendor <named> at 2 May 2026, 14:00 UTC");
    expect(shown).toContain("Submissions\n");
    // The origin stands apart from the ask's sentence.
    expect(shown).toContain("Asked for\nSay who signs. Named by the reviewer\n");
    expect(shown).toContain("Budget: Return\nSay who signs. Named by the reviewer\n");
  });

  // Owner decision 3 (2026-10-31): each hold says how it reaches the case.
  it("prints each legal hold with how it applies to the case", () => {
    const base = syntheticBundle();
    const [c] = base.cases;
    if (!c) throw new Error("no case");
    const hold = (n: number, name: string, applies: string) => ({
      id: id(60 + n),
      name,
      kind: "litigation",
      reason: "A notice of claim.",
      placed_at: "2026-05-01T12:00:00.000Z",
      placed_by_actor_id: ANA,
      released_at: null,
      released_by_actor_id: null,
      applies,
    });
    const held = AuditBundle.parse({
      ...base,
      cases: [
        {
          ...c,
          legal_holds: [
            hold(1, "Claim", "case"),
            hold(2, "Board meeting", "meeting"),
            hold(3, "Everything", "organization"),
            hold(4, "Pallets", "words"),
            hold(5, "Sam's material", "custodian"),
            hold(6, "Vendor dispute", "shared_context"),
            hold(7, "Merger review", "shared_meeting"),
          ],
        },
      ],
    });
    const shown = htmlText(renderPackageHtml(held, metaOf(held))).join("\n");
    for (const name of [
      "Claim",
      "Board meeting",
      "Everything (the whole organization)",
      "Pallets (covers matching words anywhere in the organization)",
      "Sam's material (a hold on a person who took part in the case)",
      "Vendor dispute (a hold on another case that shares a context item with this one)",
      "Merger review (a hold on another case that shares a meeting with this one)",
    ])
      expect(shown).toContain(`\n${name} Legal hold A notice of claim.`);
  });

  it("finds a gap, a repeat, and a history that does not start at 1", () => {
    expect(sequenceIntegrity([1, 2, 3])).toEqual({
      first_sequence: 1,
      last_sequence: 3,
      contiguous: true,
      missing_sequences: [],
    });
    expect(sequenceIntegrity([]).contiguous).toBe(true);
    expect(sequenceIntegrity([1, 1, 2]).contiguous).toBe(false);
    expect(sequenceIntegrity([2, 3]).missing_sequences).toEqual([1]);
  });
});
