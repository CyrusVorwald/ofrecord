import {
  byCodeUnit,
  formatDate,
  formatDateTime,
  formatInstant,
  type HistoryNames,
  historySentence,
  historyStateSentence,
  isWorkable,
} from "@ofrecord/engine";
import type {
  AuditBundle,
  AuditCase,
  AuditDecision,
  AuditEvidence,
  HistoryCommand,
} from "@ofrecord/schemas";
import { RequirementCatalog } from "../cases/catalog.ts";
import { historyEvidenceLabel, historyValueText } from "../cases/history-names.ts";
import { commentHtml } from "../comments/html.ts";
import { palette } from "../palette.ts";
import { citedVersionText } from "../policies/cited.ts";
import { escapeHtml } from "../text.ts";
import { type BundleIndex, bundleIndex } from "./lookup.ts";

/**
 * The HTML the Audit package PDF is rendered from (docs/audit-package.md, PDF sections). It is the
 * layout artifact: self-contained, with no script, no external fetch, and a policy that forbids
 * both, so any renderer that prints HTML prints the same document. The colours, border, and radius
 * are the design system's tokens (packages/ui) declared in the page's own style; the font stack
 * names fonts a print host has, so nothing is downloaded.
 */
export interface PackageMeta {
  generatedAt: string;
  generatedBy: string;
  /** SHA-256 of `package.json`: on the cover, in every footer, and in the integrity section. */
  packageHash: string;
  /** The files rendered before the PDF, with their hashes. */
  files: { path: string; sha256: string; size_bytes: number }[];
}

const e = escapeHtml;
const when = (iso: string | null): string => (iso ? formatDateTime(new Date(iso)) : "");
/** An instant a reader matches exactly, to the second: `as_of` and each timeline entry. */
const instant = (iso: string | null): string => (iso ? formatInstant(new Date(iso)) : "");
const day = (iso: string | null): string =>
  iso ? formatDate(new Date(`${iso.slice(0, 10)}T00:00:00Z`)) : "";
const capital = (s: string): string => (s ? s[0]?.toUpperCase() + s.slice(1) : s);
/** A stored word as the document prints it: "no_longer_needed" as "No longer needed". */
export const words = (s: string): string => capital(s.replaceAll("_", " "));

const channels: Record<string, string> = {
  web: "Web",
  email: "Email",
  api: "API",
  system: "System",
};
const channel = (c: string): string => channels[c] ?? c;

/** A line Chromium prints apart from the page, in the muted token it would otherwise darken. */
const band = (content: string) =>
  `<div style="font-size:8px;width:100%;margin:0 16mm;color:${palette.light["muted-foreground"]};-webkit-print-color-adjust:exact;print-color-adjust:exact;font-family:'Liberation Sans','DejaVu Sans',Arial,Helvetica,sans-serif">${content}</div>`;

/** "Case 12 · As of 3 May 2026, 14:05:07 UTC", repeated at the top of every page. */
export const packageHeaderHtml = (bundle: AuditBundle): string =>
  band(`${e(bundle.cases[0]?.display_name ?? "")} · As of ${e(instant(bundle.as_of))}`);

/** "Package hash {hash} · Page n of m", repeated at the bottom of every page. */
export const packageFooterHtml = (packageHash: string): string =>
  band(
    `Package hash ${e(packageHash)} · Page <span class="pageNumber"></span> of <span class="totalPages"></span>`,
  );

/** The design system's tokens (packages/ui/src/styles/theme.css), declared for this page alone. */
const STYLE = `
:root {
  --background: oklch(1 0 0);
  --foreground: oklch(0.145 0 0);
  --muted: oklch(0.97 0 0);
  --muted-foreground: oklch(0.545 0 0);
  --border: oklch(0.922 0 0);
  --primary: oklch(0.205 0 0);
  --destructive: oklch(0.53 0.21 27.325);
  --radius: 0.625rem;
  --font-sans: "Liberation Sans", "DejaVu Sans", Arial, Helvetica, sans-serif;
}
* { box-sizing: border-box; }
html, body { margin: 0; padding: 0; background: var(--background); color: var(--foreground); }
body { font-family: var(--font-sans); font-size: 10pt; line-height: 1.4; }
h1 { font-size: 20pt; margin: 0 0 6pt; color: var(--primary); }
h2 { font-size: 14pt; margin: 0 0 8pt; padding-bottom: 4pt; border-bottom: 1px solid var(--border); }
h3 { font-size: 11pt; margin: 12pt 0 4pt; }
p { margin: 0 0 6pt; }
section { break-before: page; }
section.cover { break-before: auto; }
table { width: 100%; border-collapse: collapse; margin: 0 0 10pt; }
thead { display: table-header-group; }
tr { break-inside: avoid; }
th, td { text-align: left; vertical-align: top; padding: 3pt 5pt; border-bottom: 1px solid var(--border); }
th { background: var(--muted); font-weight: bold; }
dl { display: grid; grid-template-columns: 38% 62%; margin: 0 0 8pt; }
dt { color: var(--muted-foreground); padding: 2pt 0; }
dd { margin: 0; padding: 2pt 0; }
.block { border: 1px solid var(--border); border-radius: var(--radius); padding: 8pt 10pt; margin: 0 0 10pt; break-inside: avoid; }
.block h3 { margin-top: 0; }
.muted { color: var(--muted-foreground); }
.hash { font-family: "Liberation Mono", "DejaVu Sans Mono", "Courier New", monospace; font-size: 8pt; }
td { overflow-wrap: anywhere; }
.notice { border-left: 3px solid var(--primary); padding-left: 8pt; }
td p:last-child, td ul:last-child, td ol:last-child, td pre:last-child, td blockquote:last-child { margin-bottom: 0; }
ul, ol { margin: 0 0 6pt; padding-left: 14pt; }
blockquote { margin: 0 0 6pt; padding-left: 8pt; border-left: 2px solid var(--border); color: var(--muted-foreground); }
code, pre { font-family: "Liberation Mono", "DejaVu Sans Mono", "Courier New", monospace; font-size: 9pt; }
pre { margin: 0 0 6pt; white-space: pre-wrap; }
.gap { color: var(--destructive); }
`;

type Entry = AuditCase["history"][number];

/** The names every sentence of one Case reads, with the Requirements of the version in force at an entry. */
function sentenceNames(bundle: AuditBundle, c: AuditCase) {
  const versionName = new Map(
    bundle.process_versions.map((v) => [v.id, `${v.process.name} version ${v.version_number}`]),
  );
  const definitions = new Map(bundle.process_versions.map((v) => [v.id, v.definition]));
  // Called entry by entry in order: an entry is named by the specs added by it or before it.
  const changes: Entry["detail"]["changes"] = [];
  const base: Omit<HistoryNames, "requirements" | "milestones"> = {
    actors: Object.fromEntries(bundle.actors.map((a) => [a.id, a.display_name])),
    attributes: Object.fromEntries(c.attributes.map((a) => [a.slug, a.name])),
    outcomes: Object.fromEntries(c.decisions.map((d) => [d.id, d.outcome])),
    evidence: Object.fromEntries(
      c.evidence.flatMap((x) => {
        const label = historyEvidenceLabel({
          document_name: x.document?.name ?? null,
          version_number: x.document?.version.version_number ?? null,
          form_name: c.form_responses.find((r) => r.id === x.form_response_id)?.form.name ?? null,
        });
        return label ? [[x.id, label]] : [];
      }),
    ),
    values: Object.fromEntries(
      c.attribute_history.map((v) => [
        v.id,
        { attribute: v.attribute, value: historyValueText(v.value_text) },
      ]),
    ),
    processVersions: Object.fromEntries(versionName),
  };
  return (entry: Entry): HistoryNames => {
    changes.push(...entry.detail.changes);
    const definition = definitions.get(entry.process_version_id);
    return {
      ...base,
      requirements: RequirementCatalog.of(definition, changes).names(),
      milestones: Object.fromEntries((definition?.milestones ?? []).map((m) => [m.id, m.name])),
    };
  };
}

/** "Quote version 2", or the Form's name for a response. */
export function evidenceLabel(c: AuditCase, x: AuditEvidence): string {
  if (x.document) return `${x.document.name} version ${x.document.version.version_number}`;
  const response = c.form_responses.find((r) => r.id === x.form_response_id);
  return response ? `${response.form.name} response` : "Evidence";
}

/** Each history entry's timeline line and where the Case stood after it, by entry id. */
export function timelineSentences(
  bundle: AuditBundle,
): Map<string, { sentence: string; state: string }> {
  const out = new Map<string, { sentence: string; state: string }>();
  for (const c of bundle.cases) {
    const namesAt = sentenceNames(bundle, c);
    for (const entry of c.history) {
      const names = namesAt(entry);
      out.set(entry.id, {
        sentence: historySentence(entry, names),
        state: historyStateSentence(entry, names),
      });
    }
  }
  return out;
}

const row = (cells: string[]): string => `<tr>${cells.map((x) => `<td>${x}</td>`).join("")}</tr>`;
const table = (headings: string[], rows: string[]): string =>
  `<table><thead><tr>${headings.map((h) => `<th>${e(h)}</th>`).join("")}</tr></thead><tbody>${rows.join("")}</tbody></table>`;
const pairs = (items: [string, string][]): string =>
  `<dl>${items.map(([k, v]) => `<dt>${e(k)}</dt><dd>${v}</dd>`).join("")}</dl>`;

/** What every section of one Case reads: the bundle, the Case, and lookups built once. */
interface CaseView {
  bundle: AuditBundle;
  c: AuditCase;
  meta: PackageMeta;
  sentences: Map<string, { sentence: string; state: string }>;
  index: BundleIndex;
  /** An Actor's name, "Someone" for one the package does not hold, nothing for no Actor. */
  actorName(id: string | null): string;
  evidenceOf(id: string): AuditEvidence | undefined;
  entryAt(sequence: number): Entry | undefined;
}

/** The first of each key, as a linear find would answer. */
function firstBy<T, K>(items: readonly T[], key: (item: T) => K): Map<K, T> {
  const out = new Map<K, T>();
  for (const item of items) if (!out.has(key(item))) out.set(key(item), item);
  return out;
}

function caseView(
  bundle: AuditBundle,
  c: AuditCase,
  meta: PackageMeta,
  sentences: Map<string, { sentence: string; state: string }>,
  index: BundleIndex,
): CaseView {
  const evidence = firstBy(c.evidence, (x) => x.id);
  const entries = firstBy(c.history, (h) => h.sequence);
  return {
    bundle,
    c,
    meta,
    sentences,
    index,
    actorName: (id) => (id ? (index.actorName(id) ?? "Someone") : ""),
    evidenceOf: (id) => evidence.get(id),
    entryAt: (sequence) => entries.get(sequence),
  };
}

/** The words the summary uses for each command that changes the Requirements, in this order. */
const requirementChanges = {
  add_requirement: "added",
  remove_requirement: "removed",
  waive_requirement: "waived",
  override_veto: "overridden",
} satisfies Partial<Record<HistoryCommand, string>>;

function coverSection({ bundle, c, meta, index }: CaseView): string {
  const version = index.version(c.process_version_id);
  const open = c.requirements_as_of.filter((r) => isWorkable(r.status)).map((r) => r.name);
  const activeStages = c.stages_as_of.filter((s) => s.status === "active").map((s) => s.name);
  const standing = c.final_state
    ? `Ended as ${c.final_state} on ${when(c.ended_at)}.`
    : `${activeStages.length ? `Active stage: ${activeStages.join(", ")}.` : "No active stage."} ${
        open.length
          ? `Open requirements: ${[...open].sort(byCodeUnit).join(", ")}.`
          : "Nothing open."
      }`;
  return `<section class="cover">
<p class="muted">Audit package</p>
<h1>${e(c.record.display_name === c.display_name ? c.display_name : `${c.display_name}: ${c.record.display_name}`)}</h1>
<p class="notice">This package reflects the record as of ${e(instant(bundle.as_of))}.</p>
${pairs([
  ["Organization", e(bundle.organization.name)],
  ["Project", e(bundle.project.name)],
  ["Case number", String(c.number)],
  ["Record", e(c.record.display_name)],
  ["Process", e(version ? `${c.process.name} version ${version.version_number}` : c.process.name)],
  ["Status", e(standing)],
  ["As of", e(instant(bundle.as_of))],
  ["Generated", e(`${when(meta.generatedAt)} by ${meta.generatedBy}`)],
  ["Package hash", `<span class="hash">${e(meta.packageHash)}</span>`],
])}
</section>`;
}

function summarySection({ bundle, c, actorName }: CaseView): string {
  const commands = new Set<HistoryCommand>(c.history.map((h) => h.command));
  const changed = Object.entries(requirementChanges)
    .filter(([command]) => commands.has(command as HistoryCommand))
    .map(([, word]) => word);
  return `<section>
<h2>2. Summary</h2>
${pairs([
  ["Started", e(`${when(c.started_at)} by ${actorName(c.started_by_actor_id)}`)],
  [
    "Ended",
    e(c.final_state ? `${when(c.ended_at)}, ${c.final_state}` : "Not ended by the as-of time"),
  ],
  ["Decisions", String(c.decisions.length)],
  ["Evidence items", String(c.evidence.length)],
  ["Distinct actors", String(bundle.actors.length)],
  [
    "Requirements changed",
    e(
      changed.length
        ? `Yes: a requirement was ${changed.join(", ")}.`
        : "No requirement was added, removed, waived, or overridden.",
    ),
  ],
])}
</section>`;
}

function timelineSection({ c, sentences }: CaseView): string {
  return `<section>
<h2>3. Timeline</h2>
${table(
  ["#", "Time", "What happened", "After"],
  c.history.map((h) => {
    const s = sentences.get(h.id);
    return row([
      String(h.sequence),
      e(instant(h.occurred_at)),
      e(s?.sentence ?? ""),
      e(s?.state ?? ""),
    ]);
  }),
)}
</section>`;
}

function decisionBlock(view: CaseView, d: AuditDecision): string {
  const { c, index, actorName, evidenceOf } = view;
  const cited = d.evidence_ids.map((id) => {
    const x = evidenceOf(id);
    if (!x) return e("An item not in this package");
    return x.document
      ? `${e(evidenceLabel(c, x))} <span class="hash">${e(x.document.file.sha256)}</span>`
      : e(evidenceLabel(c, x));
  });
  const policies = d.policy_version_ids.map((id) => {
    const p = index.policyVersion(id);
    return p
      ? e(
          `${citedVersionText({ policy_name: p.policy.name, policy_citation: p.policy.citation, version_number: p.version_number })}, effective ${day(p.effective_from)}${p.effective_until ? ` until ${day(p.effective_until)}` : ""}`,
        )
      : e("A policy version not in this package");
  });
  const superseded =
    d.superseded_by_sequence === null ? "No" : `Yes, by entry ${d.superseded_by_sequence}`;
  return `<div class="block">
<h3>${e(d.requirement_name_snapshot)}: ${e(d.outcome)}</h3>
${pairs([
  ["Effect", e(words(d.effect))],
  ["Decided by", e(`${d.actor_display_name_snapshot} (${index.actorKind(d.actor_id) ?? "actor"})`)],
  [
    "Authority",
    e(
      `${words(d.authority)}${d.on_behalf_of_actor_id ? `, on behalf of ${actorName(d.on_behalf_of_actor_id)}` : ""}`,
    ),
  ],
  ["Channel", e(channel(d.channel))],
  ["Time", e(when(d.occurred_at))],
  [
    "Deadline",
    e(
      d.due_at_snapshot
        ? `${when(d.due_at_snapshot)}, ${d.deadline_met ? "met" : "missed"}`
        : "None",
    ),
  ],
  ["Reason", e(d.rationale ?? "None given")],
  ["Evidence cited", cited.length ? cited.join("<br>") : "None"],
  ["Policy versions cited", policies.length ? policies.join("<br>") : "None"],
  ["Conditions created", "None"],
  ["Superseded", e(superseded)],
])}
</div>`;
}

function decisionsSection(view: CaseView): string {
  const { c } = view;
  return `<section>
<h2>4. Decisions</h2>
${c.decisions.length ? c.decisions.map((d) => decisionBlock(view, d)).join("\n") : "<p>No decisions by the as-of time.</p>"}
</section>`;
}

function evidenceBlock({ c, actorName, evidenceOf, entryAt }: CaseView, x: AuditEvidence): string {
  const superseded = x.supersedes_evidence_id ? evidenceOf(x.supersedes_evidence_id) : undefined;
  const common: [string, string][] = [
    ["Requirement", e(x.requirement_name ?? "")],
    ["Role", e(x.role ?? "None")],
    ["Kind", e(words(x.kind))],
    ["Supersedes", e(superseded ? evidenceLabel(c, superseded) : "Nothing")],
    ["Added by", e(actorName(x.created_by_actor_id))],
    ["Channel", e(channel(x.channel))],
    ["When", e(when(entryAt(x.sequence)?.occurred_at ?? x.created_at))],
  ];
  if (x.document) {
    const d = x.document;
    return `<div class="block"><h3>${e(evidenceLabel(c, x))}</h3>${pairs([
      ...common,
      ["Document", e(d.name)],
      ["Type", e(d.document_type_name)],
      ["Version", String(d.version.version_number)],
      ["Content type", e(d.file.content_type)],
      ["Size", e(`${d.file.size_bytes} bytes`)],
      ["SHA-256", `<span class="hash">${e(d.file.sha256)}</span>`],
      ["File included", "No"],
    ])}</div>`;
  }
  const response = c.form_responses.find((r) => r.id === x.form_response_id);
  return `<div class="block"><h3>${e(evidenceLabel(c, x))}</h3>${pairs(common)}${
    response
      ? `<p class="muted">${e(`${response.form.name} version ${response.form_version.version_number}`)}</p>${table(
          ["Field", "Value"],
          response.fields.map((f) => row([e(f.label), e(f.value_text)])),
        )}`
      : ""
  }</div>`;
}

function evidenceSection(view: CaseView): string {
  const { c } = view;
  return `<section>
<h2>5. Evidence</h2>
${c.evidence.length ? c.evidence.map((x) => evidenceBlock(view, x)).join("\n") : "<p>No evidence by the as-of time.</p>"}
</section>`;
}

function attributesSection({ c, actorName }: CaseView): string {
  const byAttribute = new Map<string, typeof c.attribute_history>();
  for (const v of c.attribute_history) {
    const list = byAttribute.get(v.attribute_id) ?? [];
    list.push(v);
    byAttribute.set(v.attribute_id, list);
  }
  const attributeTables = c.attributes
    .filter((a) => byAttribute.has(a.id))
    .map(
      (a) =>
        `<h3>${e(a.name)}</h3>${table(
          ["Active from", "Active until", "Value", "Set by", "Channel", "Entry"],
          (byAttribute.get(a.id) ?? []).map((v) =>
            row([
              e(when(v.active_from)),
              e(v.active_until ? when(v.active_until) : "Still active"),
              e(v.value_text),
              e(actorName(v.created_by_actor_id)),
              e(channel(v.channel)),
              e(v.history_sequence === null ? "" : String(v.history_sequence)),
            ]),
          ),
        )}`,
    );
  return `<section>
<h2>6. Attribute history</h2>
${attributeTables.length ? attributeTables.join("\n") : "<p>No attribute held a value by the as-of time.</p>"}
</section>`;
}

function actorsSection({ bundle }: CaseView): string {
  return `<section>
<h2>7. Actors</h2>
${table(
  ["Name", "Names recorded", "Kind", "Organization", "Roles at the as-of time"],
  bundle.actors.map((a) =>
    row([
      e(a.display_name),
      e(a.display_name_snapshots.join(", ") || "Same"),
      e(words(a.kind)),
      e(a.organization.name),
      e(a.roles_as_of.join(", ") || "None"),
    ]),
  ),
)}
</section>`;
}

function policiesSection({ bundle }: CaseView): string {
  return `<section>
<h2>8. Policy versions</h2>
${
  bundle.policy_versions.length
    ? bundle.policy_versions
        .map(
          (p) =>
            `<div class="block"><h3>${e(`${p.policy.name}, version ${p.version_number}`)}</h3>${pairs(
              [
                ["Citation", e(p.policy.citation ?? "None")],
                [
                  "Effective",
                  e(
                    `${day(p.effective_from)}${p.effective_until ? ` until ${day(p.effective_until)}` : ", still in force"}`,
                  ),
                ],
                ["Source", e(p.source_url ?? "None")],
              ],
            )}<p>${e(p.text)}</p></div>`,
        )
        .join("\n")
    : "<p>No policy version was cited.</p>"
}
</section>`;
}

function requirementsSection({ bundle, c, index, actorName }: CaseView): string {
  const requirementLine = (r: AuditCase["requirements_as_of"][number]): string => {
    const by = r.satisfiedBy.map((s) => `${s.outcome} by ${actorName(s.deciderId)}`);
    const waived = r.waivedBy
      ? `Waived by ${actorName(r.waivedBy.actorId)}: ${r.waivedBy.reason}`
      : "";
    const change = r.changedBy
      ? `${words(r.changedBy.kind)} by ${actorName(r.changedBy.actorId)}${r.changedBy.reason ? `: ${r.changedBy.reason}` : ""}`
      : "";
    return row([
      e(r.name),
      e(words(r.origin)),
      e(words(r.enforcement)),
      e(words(r.status)),
      e([by.join("; "), waived].filter(Boolean).join(". ") || "Nothing yet"),
      e(change || "None"),
    ]);
  };
  const versionsRun = bundle.process_versions.filter((v) => v.process_id === c.process.id);
  const versionTables = versionsRun.map(
    (v) =>
      `<h3>${e(`${v.process.name} version ${v.version_number}`)}</h3>${table(
        ["Requirement", "Kind", "Enforcement"],
        v.definition.requirements.map((r) =>
          row([e(r.name), e(words(r.kind)), e(words(r.enforcement ?? "standard"))]),
        ),
      )}<p class="muted">Verification report</p>${
        v.verification_report.findings.length
          ? `<ul>${v.verification_report.findings.map((f) => `<li>${e(f.message)}</li>`).join("")}</ul>`
          : "<p>No findings.</p>"
      }`,
  );
  const migrationLines = c.migrations.map((m) => {
    const from = index.version(m.from_process_version_id);
    const to = index.version(m.to_process_version_id);
    const head = `Entry ${m.sequence}: moved from version ${from?.version_number ?? "?"} to version ${to?.version_number ?? "?"} by ${actorName(m.actor_id)}.`;
    return `<p>${e(head)}</p>${m.sentences.length ? `<ul>${m.sentences.map((s) => `<li>${e(s)}</li>`).join("")}</ul>` : ""}`;
  });
  return `<section>
<h2>9. Requirements</h2>
${table(
  [
    "Requirement",
    "Origin",
    "Enforcement",
    "Status at the as-of time",
    "Satisfied or waived by",
    "Added, removed, or changed",
  ],
  c.requirements_as_of.map(requirementLine),
)}
${versionTables.join("\n")}
${migrationLines.length ? `<h3>Migrations</h3>${migrationLines.join("\n")}` : "<p>The case did not move to another process version.</p>"}
</section>`;
}

function collaborationSection({ c, actorName }: CaseView): string {
  const commentLine = (x: AuditCase["comments"][number]): string => {
    const reply = x.parent_comment_id ? "Reply. " : "";
    const by =
      x.deleted_by_actor_id && x.deleted_by_actor_id !== x.author_actor_id
        ? `by ${actorName(x.deleted_by_actor_id)} `
        : "";
    const html = (body: string) => commentHtml(body, { names: actorName, printed: true });
    // The oldest body is the row's own time, so only a later one says when it was written.
    const earlier = (x.versions ?? []).map(
      (v, i) =>
        `<blockquote>${i ? `<p>${e(`Earlier, at ${when(v.created_at)}:`)}</p>` : ""}${html(v.body)}</blockquote>`,
    );
    const text =
      x.body === null
        ? e(`${reply}[deleted ${by}at ${when(x.deleted_at)}]`)
        : `${reply ? `<p class="muted">${reply.trim()}</p>` : ""}${html(x.body)}${x.edited_at ? `<p class="muted">${e(`Edited at ${when(x.edited_at)}.`)}</p>${earlier.join("")}` : ""}`;
    return row([e(when(x.created_at)), e(actorName(x.author_actor_id)), text]);
  };
  return `<section>
<h2>10. Shares and comments</h2>
<h3>Shares</h3>
<p>No shares by the as-of time.</p>
<h3>Comments</h3>
${c.comments.length ? table(["Time", "Author", "Comment"], c.comments.map(commentLine)) : "<p>No comments by the as-of time.</p>"}
</section>`;
}

function integritySection({ c, meta }: CaseView): string {
  const integrity = c.integrity;
  return `<section>
<h2>11. Integrity</h2>
${pairs([["Package hash", `<span class="hash">${e(meta.packageHash)}</span>`]])}
${table(
  ["File", "SHA-256", "Size in bytes"],
  meta.files.map((f) =>
    row([e(f.path), `<span class="hash">${e(f.sha256)}</span>`, String(f.size_bytes)]),
  ),
)}
<p class="muted">The package hash is the SHA-256 of package.json. package.pdf is this document; its hash is in manifest.json.</p>
<p${integrity.contiguous ? "" : ' class="gap"'}>${e(
    integrity.contiguous
      ? `History sequence numbers for ${c.display_name} are contiguous from 1 to ${integrity.last_sequence ?? 0}.`
      : `History sequence numbers for ${c.display_name} are not contiguous. Missing: ${integrity.missing_sequences.join(", ") || "none"}.`,
  )}</p>
</section>`;
}

/** The cover, then sections 2 to 11, in order. */
const caseSections = [
  coverSection,
  summarySection,
  timelineSection,
  decisionsSection,
  evidenceSection,
  attributesSection,
  actorsSection,
  policiesSection,
  requirementsSection,
  collaborationSection,
  integritySection,
];

/** The whole document, the cover and sections 2 to 11 for the one Case in a Phase 1 package. */
export function renderPackageHtml(bundle: AuditBundle, meta: PackageMeta): string {
  const sentences = timelineSentences(bundle);
  const index = bundleIndex(bundle);
  const body = bundle.cases
    .flatMap((c) => {
      const view = caseView(bundle, c, meta, sentences, index);
      return caseSections.map((section) => section(view));
    })
    .join("\n");
  const c = bundle.cases[0];
  return `<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8">
<meta http-equiv="Content-Security-Policy" content="default-src 'none'; style-src 'unsafe-inline'; img-src data:">
<title>${e(`Audit package, ${c ? c.display_name : ""}`)}</title>
<style>${STYLE}</style>
</head>
<body>
${body}
</body>
</html>
`;
}
