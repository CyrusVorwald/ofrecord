import {
  formatDate,
  formatDateTime,
  formatInstant,
  type HistoryNames,
  historyLabels,
  historySentence,
  historyStateSentence,
  humanizeKey,
  isWorkable,
  overrideSentence,
  refusals,
  standingSentence,
} from "@ofrecord/engine";
import { type Answer, topAnswer } from "@ofrecord/ports";
import {
  type AuditBundle,
  type AuditCase,
  type AuditDecision,
  type AuditDisposal,
  type AuditEvidence,
  type AuditLegalHold,
  type AuditMeeting,
  type AuditOpen,
  type channels,
  defaultEnforcement,
  type HistoryCommand,
} from "@ofrecord/schemas";
import { identificationDetail } from "@ofrecord/schemas/identification";
import { citationsIn, citationText, withoutCiteLinks } from "@ofrecord/schemas/page-text";
import { RequirementCatalog } from "../cases/catalog.ts";
import { historyValueText } from "../cases/history-names.ts";
import { storedRun } from "../checks/views.ts";
import { commentHtml } from "../comments/html.ts";
import { palette } from "../palette.ts";
import { citedVersionText } from "../policies/cited.ts";
import { escapeHtml } from "../text.ts";
import { namesRecorded } from "./bundle.ts";
import { type CertificateLine, type CertificatePerson, certificateOf } from "./certificate.ts";
import { PACKAGE_FILE_LIMIT_TEXT } from "./files.ts";
import { type BundleIndex, bundleIndex } from "./lookup.ts";

/**
 * The HTML the Audit package PDF is rendered from (docs/audit-package.md, PDF sections). It is the
 * layout artifact: self-contained, with no script, no external fetch, and a policy that forbids
 * both, so any renderer that prints HTML prints the same document. The colours, border, and radius
 * are the design system's tokens (packages/ui) declared in the page's own style; the font stack
 * names fonts a print host has, so nothing is downloaded.
 */
interface PackageMeta {
  generatedAt: string;
  generatedBy: string;
  /** SHA-256 of `package.json`: on the cover, in every footer, and in the integrity section. */
  packageHash: string;
  /** The files rendered before the PDF, with their hashes. */
  files: { path: string; sha256: string; size_bytes: number }[];
  /** The bundle's lookups and its timeline's sentences, built once for every file of the package. */
  index: BundleIndex;
  sentences: Sentences;
  /** This deployment's public check of a package hash; null names it only by its path. */
  checkAt: string | null;
  /** The key that sealed the package, and where the deployment publishes its keys; null unsealed. */
  seal?: {
    keyId: string;
    keysAt: string | null;
    /** The authority's timestamp of the package hash; null where the profile names none. */
    timestamp?: { authority: string; at: string } | null;
  } | null;
  /** Cited files left out at the package's limit of file bytes. */
  filesLeftOut?: readonly { sha256: string; size_bytes: number }[];
}

type Sentences = ReadonlyMap<string, { sentence: string; state: string }>;

const e = escapeHtml;
const when = (iso: string | null): string => (iso ? formatDateTime(new Date(iso)) : "");
/** An instant a reader matches exactly, to the second: `as_of` and each timeline entry. */
const instant = (iso: string | null): string => (iso ? formatInstant(new Date(iso)) : "");
/** Where a section's heading takes its number, which `numberAs` writes. */
const numbered = "<h2><!--n-->";
const day = (iso: string | null): string =>
  iso ? formatDate(new Date(`${iso.slice(0, 10)}T00:00:00Z`)) : "";

/** Whether the package holds a cited Version's bytes, and where, or why not. */
function fileIncluded(d: NonNullable<AuditEvidence["document"]>): string {
  if (d.bytes_path) return `Yes, ${code(d.bytes_path)}`;
  return e(
    d.bytes_left_out === "over_limit"
      ? `No. The package reached its limit of ${PACKAGE_FILE_LIMIT_TEXT} of files before this one.`
      : "No. The package was asked for without files.",
  );
}

/** Every channel's name, a channel the list adds failing the typecheck until it is named. */
const channelNames: Record<(typeof channels)[number], string> = {
  web: "Web",
  assistant: "Assistant",
  email: "Email",
  api: "API",
  system: "System",
  import: "Import",
  check: "Check",
  fac: "FAC",
  teams: "Teams",
  slack: "Slack",
};
const channel = (c: string): string => channelNames[c as keyof typeof channelNames] ?? c;

/** Fonts a print host has; single quotes, since the bands put it inside a double-quoted attribute. */
const FONT = "'Liberation Sans', 'DejaVu Sans', Arial, Helvetica, sans-serif";

/** A line Chromium prints apart from the page, in the muted token it would otherwise darken. */
const band = (content: string) =>
  `<div style="font-size:8px;width:100%;margin:0 16mm;color:${palette.light["muted-foreground"]};-webkit-print-color-adjust:exact;print-color-adjust:exact;font-family:${FONT}">${content}</div>`;

/** "Case 12", or for several Cases "Purchasing, 3 cases". */
const packageTitle = (bundle: AuditBundle): string =>
  bundle.cases.length === 1
    ? (bundle.cases[0]?.display_name ?? "")
    : `${bundle.project.name}, ${bundle.cases.length} cases`;

/**
 * "Case 12 · Case id … · As of 3 May 2026, 14:05:07 UTC", repeated at the top of every page; a
 * package of several Cases names the Project, and each section's stamp its Case.
 */
/** The document's title: the HTML's, and the PDF's in its metadata. */
export const packageDocumentTitle = (bundle: AuditBundle): string =>
  `Audit package, ${packageTitle(bundle)}`;

export const packageHeaderHtml = (bundle: AuditBundle): string => {
  const [only] = bundle.cases;
  const id = only && bundle.cases.length === 1 ? ` · Case id ${only.id}` : "";
  return band(`${e(packageTitle(bundle))}${e(id)} · As of ${e(instant(bundle.as_of))}`);
};

/** "Package hash {hash} · Page n of m", repeated at the bottom of every page. */
export const packageFooterHtml = (packageHash: string): string =>
  band(
    `Package hash ${e(packageHash)} · Page <span class="pageNumber"></span> of <span class="totalPages"></span>`,
  );

/** The design system's tokens (packages/ui/src/styles/theme.css), declared for this page alone. */
const STYLE = `
:root {
  --background: oklch(1 0 0);
  --foreground: oklch(0.2 0.014 268);
  --muted: oklch(0.97 0.004 268);
  --muted-foreground: oklch(0.53 0.014 268);
  --border: oklch(0.92 0.006 268);
  --primary: oklch(0.24 0.016 268);
  --destructive: oklch(0.53 0.21 27.325);
  --radius: 0.5rem;
  --font-sans: ${FONT};
}
* { box-sizing: border-box; }
html, body { margin: 0; padding: 0; background: var(--background); color: var(--foreground); }
body { font-family: var(--font-sans); font-size: 10pt; line-height: 1.4; }
h1 { font-size: 20pt; margin: 0 0 6pt; color: var(--primary); }
h2 { font-size: 14pt; margin: 0 0 8pt; padding-bottom: 4pt; border-bottom: 1px solid var(--border); }
h3 { font-size: 11pt; margin: 12pt 0 4pt; }
h4 { font-size: 10pt; margin: 8pt 0 4pt; }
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
a.check { color: inherit; overflow-wrap: anywhere; }
td { overflow-wrap: anywhere; }
.notice { border-left: 3px solid var(--primary); padding-left: 8pt; }
td p:last-child, td ul:last-child, td ol:last-child, td pre:last-child, td blockquote:last-child { margin-bottom: 0; }
ul, ol { margin: 0 0 6pt; padding-left: 14pt; }
blockquote { margin: 0 0 6pt; padding-left: 8pt; border-left: 2px solid var(--border); color: var(--muted-foreground); }
code, pre { font-family: "Liberation Mono", "DejaVu Sans Mono", "Courier New", monospace; font-size: 9pt; }
pre { margin: 0 0 6pt; white-space: pre-wrap; }
.command { white-space: nowrap; }
.gap { color: var(--destructive); }
.stamp { font-size: 8pt; color: var(--muted-foreground); margin: 0 0 8pt; overflow-wrap: anywhere; }
@media print { .banded .stamp { display: none; } }
`;

type Entry = AuditCase["history"][number];

/**
 * The names every sentence of one Case reads, with the Requirements of the version in force at each
 * entry, named by the specs added by it or before; called once per entry, in history order.
 */
function sentenceNames(bundle: AuditBundle, c: AuditCase, index: BundleIndex) {
  const base: Omit<HistoryNames, "requirements" | "milestones"> = {
    actors: Object.fromEntries(bundle.actors.map((a) => [a.id, a.display_name])),
    attributes: Object.fromEntries(c.attributes.map((a) => [a.slug, a.name])),
    outcomes: Object.fromEntries(c.decisions.map((d) => [d.id, d.outcome])),
    evidence: Object.fromEntries(
      c.evidence.flatMap((x) => {
        const label = evidenceName(c, x);
        return label ? [[x.id, label]] : [];
      }),
    ),
    values: Object.fromEntries(
      c.attribute_history.map((v) => [
        v.id,
        { attribute: v.attribute, value: historyValueText(v.value_text) },
      ]),
    ),
    processVersions: Object.fromEntries(
      bundle.process_versions.map((v) => [v.id, index.versionName(v.id) ?? ""]),
    ),
  };
  const catalogAt = RequirementCatalog.growing();
  return (entry: Entry): HistoryNames => {
    const definition = index.version(entry.process_version_id)?.definition;
    return {
      ...base,
      requirements: catalogAt(definition, entry.detail.changes).names(),
      milestones: Object.fromEntries((definition?.milestones ?? []).map((m) => [m.id, m.name])),
    };
  };
}

const evidenceName = (c: AuditCase, x: AuditEvidence) =>
  historyLabels.evidence({
    document_name: x.document?.name ?? null,
    version_number: x.document?.version.version_number ?? null,
    form_name: c.form_responses.find((r) => r.id === x.form_response_id)?.form.name ?? null,
  });

/** "Quote version 2", or the Form's name for a response. */
export function evidenceLabel(c: AuditCase, x: AuditEvidence): string {
  return evidenceName(c, x) ?? "Evidence";
}

/** Each history entry's timeline line and where the Case stood after it, by entry id. */
export function timelineSentences(
  bundle: AuditBundle,
  index: BundleIndex = bundleIndex(bundle),
): Map<string, { sentence: string; state: string }> {
  const out = new Map<string, { sentence: string; state: string }>();
  for (const c of bundle.cases) {
    const namesAt = sentenceNames(bundle, c, index);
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
  `<table><thead><tr>${headings.map((h) => `<th scope="col">${e(h)}</th>`).join("")}</tr></thead><tbody>${rows.join("")}</tbody></table>`;
const pairs = (items: [string, string][]): string =>
  `<dl>${items.map(([k, v]) => `<dt>${e(k)}</dt><dd>${v}</dd>`).join("")}</dl>`;

/** What every section of one Case reads: the bundle, the Case, and lookups built once. */
interface CaseView {
  bundle: AuditBundle;
  c: AuditCase;
  meta: PackageMeta;
  sentences: Sentences;
  index: BundleIndex;
  /** The package's `as_of`, as a reader matches it: "3 May 2026, 14:05:07 UTC". */
  asOf: string;
  /** An Actor's name, "Someone" for one the package does not hold, nothing for no Actor. */
  actorName(id: string | null): string;
  evidenceOf(id: string): AuditEvidence | undefined;
  entryAt(sequence: number): Entry | undefined;
}

function caseView(bundle: AuditBundle, c: AuditCase, meta: PackageMeta): CaseView {
  const { index, sentences } = meta;
  const evidence = new Map(c.evidence.map((x) => [x.id, x]));
  const entries = new Map(c.history.map((h) => [h.sequence, h]));
  return {
    bundle,
    c,
    meta,
    sentences,
    index,
    asOf: instant(bundle.as_of),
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

/** How a Case ended, or the engine's standing sentence for one not ended. */
const standingOf = (c: AuditCase): string =>
  c.final_state
    ? refusals.ended(c.final_state, new Date(c.ended_at as string)).message
    : standingSentence(
        c.stages_as_of.filter((s) => s.status === "active").map((s) => s.name),
        c.requirements_as_of.filter((r) => isWorkable(r.status)).map((r) => r.name),
      );

/** Each `list-cases` field as the case list's filter names it; a Party's term names its own Object. */
const filterLabels: Record<string, string> = {
  process_id: "Process",
  final_state: "State",
  assignee_actor_id: "Waiting on",
  overdue: "Overdue",
  delivery_failed: "Delivery failed",
  no_one_able: "No one can act",
  started_by: "Started by",
  following: "Following",
  stage_id: "Stage",
  requirement_id: "Requirement",
  milestone_id: "Milestone",
  record_id: "Record",
  started_from: "Started from",
  started_until: "Started until",
  q: "Search",
};

/**
 * The lines every cover ends with: how a filter chose the Cases, each term as the case list names
 * it, else `unfiltered` if given; then `as_of` and the generation.
 */
function coverEnd(bundle: AuditBundle, meta: PackageMeta, unfiltered?: string): [string, string][] {
  const chosen =
    bundle.filter.list_cases
      ?.map((t) => e([filterLabels[t.field], t.text].filter(Boolean).join(": ")))
      .join("<br>") || unfiltered;
  const judged = bundle.filter.chosen_at;
  return [
    ...(chosen ? [["Chosen", chosen] as [string, string]] : []),
    ...(judged ? [["Chosen at", e(instant(judged))] as [string, string]] : []),
    ["As of", e(instant(bundle.as_of))],
    ["Generated", e(`${when(meta.generatedAt)} by ${meta.generatedBy}`)],
    ["Package hash", `<span class="hash">${e(meta.packageHash)}</span>`],
    ...(meta.checkAt
      ? [["Check it", checkLink(meta.checkAt, meta.packageHash)] as [string, string]]
      : []),
  ];
}

/**
 * The address that asks OfRecord about this package, its hash in it, as a link that prints in full
 * (CMP-10): one press from the cover or the Integrity section shows whether OfRecord made it, as
 * DocuSign's certificate is checked in place. The HTML and the PDF are not under the package hash,
 * so the hash can name itself here.
 */
function checkLink(checkAt: string, packageHash: string): string {
  const href = `${checkAt}?package_hash=${packageHash}`;
  return `<a class="check hash" href="${e(href)}">${e(href)}</a>`;
}

/** A cover: what the package is of, the instant it reflects, then its facts. */
const cover = (title: string, asOf: string, items: [string, string][]) => `<section class="cover">
<p class="muted">Audit package</p>
<h1>${e(title)}</h1>
<p class="notice">This package reflects the record as of ${e(asOf)}.</p>
${pairs(items)}
</section>`;

function coverSection({ bundle, c, meta, index, asOf }: CaseView): string {
  const record = c.record.display_name;
  return cover(c.display_name + (record === c.display_name ? "" : `: ${record}`), asOf, [
    ["Organization", e(bundle.organization.name)],
    ["Project", e(bundle.project.name)],
    ["Case number", String(c.number)],
    ["Case id", `<span class="hash">${e(c.id)}</span>`],
    ["Record", e(record)],
    ["Process", e(index.versionName(c.process_version_id) ?? c.process.name)],
    ["Status", e(standingOf(c))],
    ...coverEnd(bundle, meta),
  ]);
}

/** The combined cover of a package of several Cases: the Project, how they were chosen, and when. */
const packageCover = (bundle: AuditBundle, meta: PackageMeta): string =>
  cover(packageTitle(bundle), instant(bundle.as_of), [
    ["Organization", e(bundle.organization.name)],
    ["Project", e(bundle.project.name)],
    ["Cases", String(bundle.cases.length)],
    ...coverEnd(bundle, meta, "By case number"),
  ]);

/** The index of a package of several Cases: each Case, in the order its sections follow. */
function packageIndex(bundle: AuditBundle, index: BundleIndex): string {
  return `<section>
<h2>Index</h2>
${table(
  ["Case", "Record", "Process", "Status"],
  bundle.cases.map((c) =>
    row([
      e(c.display_name),
      e(c.record.display_name),
      e(index.versionName(c.process_version_id) ?? c.process.name),
      e(standingOf(c)),
    ]),
  ),
)}
</section>`;
}

function summarySection({ bundle, c, actorName, asOf }: CaseView): string {
  const commands = new Set<HistoryCommand>(c.history.map((h) => h.command));
  const changed = Object.entries(requirementChanges)
    .filter(([command]) => commands.has(command as HistoryCommand))
    .map(([, word]) => word);
  // Each end a reopening undid, then the reopening, before the end in force (2).
  const reopened = (c.reopenings ?? []).flatMap((r): [string, string][] => [
    ["Ended", e(`${when(r.ended_at)}, ${r.final_state}`)],
    ["Reopened", e(`${when(r.occurred_at)} by ${actorName(r.actor_id)}: ${r.reason}`)],
  ]);
  return `<section>
${numbered}Summary</h2>
${pairs([
  ["Started", e(`${when(c.started_at)} by ${actorName(c.started_by_actor_id)}`)],
  ...reopened,
  ["Ended", e(c.final_state ? `${when(c.ended_at)}, ${c.final_state}` : `Not ended by ${asOf}`)],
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
${numbered}Timeline</h2>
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

/** A Policy version as the package names it everywhere, by `citedVersionText`. */
const policyVersionName = (p: AuditBundle["policy_versions"][number]) =>
  citedVersionText({
    policy_name: p.policy.name,
    policy_citation: p.policy.citation,
    version_number: p.version_number,
  });

/** An Evidence item by its label, a document's SHA-256 beside it. */
const evidenceWithHash = (c: AuditCase, x: AuditCase["evidence"][number]) =>
  x.document
    ? `${e(evidenceLabel(c, x))} <span class="hash">${e(x.document.file.sha256)}</span>`
    : e(evidenceLabel(c, x));

function decisionBlock(view: CaseView, d: AuditDecision): string {
  const { c, index, actorName, evidenceOf } = view;
  const cited = d.evidence_ids.map((id) => {
    const x = evidenceOf(id);
    return x ? evidenceWithHash(c, x) : e("An item not in this package");
  });
  const policies = d.policy_version_ids.map((id) => {
    const p = index.policyVersion(id);
    return p
      ? e(
          `${policyVersionName(p)}, effective ${day(p.effective_from)}${p.effective_until ? ` until ${day(p.effective_until)}` : ""}`,
        )
      : e("A policy version not in this package");
  });
  const superseded =
    d.superseded_by_sequence === null ? "No" : `Yes, by entry ${d.superseded_by_sequence}`;
  return `<div class="block">
<h3>${e(d.requirement_name_snapshot)}: ${e(d.outcome)}</h3>
${pairs([
  ["Effect", e(humanizeKey(d.effect))],
  [
    "Decided by",
    e(
      `${d.actor_display_name_snapshot} (${humanizeKey(index.actorKind(d.actor_id) ?? "actor").toLowerCase()})`,
    ),
  ],
  [
    "Authority",
    e(
      `${humanizeKey(d.authority)}${d.on_behalf_of_actor_id ? `, on behalf of ${actorName(d.on_behalf_of_actor_id)}` : ""}`,
    ),
  ],
  ["Channel", e(channel(d.channel))],
  ["Identified by", e(identificationDetail(d))],
  ["Decision id", `<span class="hash">${e(d.id)}</span>`],
  ["Time", e(when(d.occurred_at))],
  [
    "Deadline",
    e(
      d.due_at_snapshot
        ? `${when(d.due_at_snapshot)}, ${d.deadline_met ? "met" : "missed"}`
        : "None",
    ),
  ],
  ["Reason", e(d.rationale ? withoutCiteLinks(d.rationale) : "None given")],
  ...reasonReferences(d.rationale),
  ["Evidence cited", cited.length ? cited.join("<br>") : "None"],
  ["Policy versions cited", policies.length ? policies.join("<br>") : "None"],
  ["Conditions created", conditionsCreated(view, d)],
  ["Superseded", e(superseded)],
  ...decisionChecks(view, d),
])}
</div>`;
}

/**
 * What a reason cites (ADR 0016, section 2), each by its label and its stable citation: kind, id,
 * version, and the span quoted; a row only when the reason cites something.
 */
function reasonReferences(rationale: string | null): [string, string][] {
  const cited = rationale ? citationsIn(rationale) : [];
  if (cited.length === 0) return [];
  return [
    [
      "References",
      cited
        .map((c) => `${e(c.label)} <span class="muted">${e(citationText(c))}</span>`)
        .join("<br>"),
    ],
  ];
}

/** The Condition a Decision created (2), by its text, the name of its owner's Requirement, which comes first. */
const conditionsCreated = ({ c, index }: CaseView, d: AuditDecision): string => {
  const provide = d.condition_requirement_ids?.[0];
  return provide ? e(index.requirementName(c, provide) ?? "") : "None";
};

/** An ask's sentence, then where it came from: "Suggested by a check" or "Named by the reviewer". */
const askLine = (a: { text: string; origin: string }) =>
  `${e(a.text)} <span class="muted">${a.origin === "suggested" ? "Suggested by a check" : "Named by the reviewer"}</span>`;

/** A run as the package names it: its Check and when it ran. */
const runName = ({ c }: CaseView, id: string) => {
  const run = c.check_runs?.find((r) => r.id === id);
  return run ? `${run.check_name} at ${when(run.created_at)}` : "A check run not in this package";
};

/** A Decision's check runs and asks (A), each line only when it has some. */
function decisionChecks(view: CaseView, d: AuditDecision): [string, string][] {
  const rows: [string, string][] = [];
  if (d.check_run_ids?.length)
    rows.push(["Check runs", d.check_run_ids.map((id) => e(runName(view, id))).join("<br>")]);
  if (d.asks?.length) rows.push(["Asked for", d.asks.map(askLine).join("<br>")]);
  return rows;
}

function decisionsSection(view: CaseView): string {
  const { c, asOf } = view;
  return `<section>
${numbered}Decisions</h2>
${c.decisions.length ? c.decisions.map((d) => decisionBlock(view, d)).join("\n") : `<p>${e(`No decisions by ${asOf}.`)}</p>`}
</section>`;
}

function evidenceBlock({ c, actorName, evidenceOf, entryAt }: CaseView, x: AuditEvidence): string {
  const superseded = x.supersedes_evidence_id ? evidenceOf(x.supersedes_evidence_id) : undefined;
  const common: [string, string][] = [
    ["Requirement", e(x.requirement_name ?? "")],
    ["Role", e(x.role ?? "None")],
    ["Kind", e(humanizeKey(x.kind))],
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
      ["File included", fileIncluded(d)],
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
  const { c, asOf } = view;
  return `<section>
${numbered}Evidence</h2>
${c.evidence.length ? c.evidence.map((x) => evidenceBlock(view, x)).join("\n") : `<p>${e(`No evidence by ${asOf}.`)}</p>`}
${c.meetings ? meetingsBlock(view, c.meetings) : ""}
${c.legal_holds ? holdsBlock(view, c.legal_holds) : ""}
${c.disposals ? disposalsBlock(c.disposals) : ""}
</section>`;
}

/** How each layer of notice and consent reads (ADR 0018, section 6). */
const consentWords: Record<AuditMeeting["consent_events"][number]["kind"], string> = {
  notice_sent: "Notice sent with the invitation",
  gate_answered: "Capture rules answered",
  notice_spoken: "Notice spoken",
  notice_repeated: "Notice repeated",
  acknowledged: "Acknowledged",
  notified_by_announcement: "Notified by the announcement",
  paused: "Capture paused",
  resumed: "Capture resumed",
  stopped: "Capture stopped",
  objected: "Objected",
  speaker_excluded: "Left out of the transcript",
  redacted: "Redacted",
};

/** The record names a transcript's source in words (DECISIONS.md, ADR 0018 group). */
const sourceWords: Record<AuditMeeting["source"], string> = {
  ofrecord: "Transcribed by OfRecord",
  teams: "Transcript from Microsoft Teams",
  upload: "Uploaded transcript",
};

/** How an attendee was notified: their own acknowledgement, or the announcement, at its time. */
function notifiedOf(m: AuditMeeting, attendeeId: string): string {
  const own = m.consent_events.findLast(
    (x) =>
      x.attendee_id === attendeeId &&
      (x.kind === "acknowledged" || x.kind === "notified_by_announcement"),
  );
  return own ? `${consentWords[own.kind]} at ${when(own.occurred_at)}` : "Not recorded";
}

/**
 * The Case's Meetings, after its Evidence (docs/audit-package.md, Meetings and pages): each one's
 * time, title, source, attendees with how each was notified, and its consent events in order with
 * the rules that asked. No transcript, note, or chat is printed.
 */
function meetingsBlock({ actorName }: CaseView, meetings: AuditMeeting[]): string {
  return `<h3>Meetings</h3>\n${meetings
    .map(
      (m) =>
        `<div class="block"><h3>${e(m.title)}</h3>${pairs([
          ["When", e(m.ends_at ? `${when(m.starts_at)} to ${when(m.ends_at)}` : when(m.starts_at))],
          ["Source", e(sourceWords[m.source])],
        ])}${table(
          ["Attendee", "Kind", "How notified"],
          m.attendees.map((a) => row([e(a.name), e(humanizeKey(a.kind)), e(notifiedOf(m, a.id))])),
        )}${
          m.consent_events.length
            ? table(
                ["When", "What", "By", "Rules that asked"],
                m.consent_events.map((x) =>
                  row([
                    e(when(x.occurred_at)),
                    e(consentWords[x.kind]),
                    e(actorName(x.actor_id)),
                    e(x.rule_ids.map((r) => `${r.id} version ${r.version}`).join(", ") || "None"),
                  ]),
                ),
              )
            : `<p>${e("No consent was recorded.")}</p>`
        }</div>`,
    )
    .join("\n")}`;
}

const holdKindWords: Record<AuditLegalHold["kind"], string> = {
  litigation: "Legal hold",
  records_request: "Records request",
};

/**
 * The legal holds that named the Case or its Meetings (wave 6, slice F): what each was, who placed
 * it and when, and who released it, so the package shows nothing was removed while one stood.
 */
function holdsBlock({ actorName }: CaseView, holds: AuditLegalHold[]): string {
  return `<h3>Legal holds</h3>\n${table(
    ["Hold", "Kind", "Reason", "Placed", "Released"],
    holds.map((h) =>
      row([
        e(h.whole_organization ? `${h.name} (the whole organization)` : h.name),
        e(holdKindWords[h.kind]),
        e(h.reason),
        e(`${actorName(h.placed_by_actor_id)} at ${when(h.placed_at)}`),
        e(
          h.released_at && h.released_by_actor_id
            ? `${actorName(h.released_by_actor_id)} at ${when(h.released_at)}`
            : "Not released",
        ),
      ]),
    ),
  )}`;
}

/**
 * Transcripts removed by schedule (wave 6, slice F): the class and schedule that allowed it, how
 * many segments, and each one's id and SHA-256, never its words.
 */
function disposalsBlock(disposals: AuditDisposal[]): string {
  return `<h3>Removed by schedule</h3>\n${table(
    ["When", "What", "Schedule", "Segments and their SHA-256"],
    disposals.map((d) =>
      row([
        e(when(d.ran_at)),
        e("A transcript not added to the case"),
        e(d.citation),
        e(d.subject_ids.map((id, i) => `${id} ${d.hashes[i] ?? ""}`).join("; ")),
      ]),
    ),
  )}`;
}

function attributesSection({ c, actorName, asOf }: CaseView): string {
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
${numbered}Attribute history</h2>
${attributeTables.length ? attributeTables.join("\n") : `<p>${e(`No attribute held a value by ${asOf}.`)}</p>`}
</section>`;
}

function actorsSection({ bundle }: CaseView): string {
  return `<section>
${numbered}Actors</h2>
${table(
  ["Name", "Names recorded", "Kind", "Organization", "Roles then"],
  bundle.actors.map((a) =>
    row([
      e(a.display_name),
      e(a.display_name_snapshots.join(", ") || "Same"),
      e(a.party ? `${humanizeKey(a.kind)} for ${a.party.name}` : humanizeKey(a.kind)),
      e(a.organization.name),
      e(a.roles_as_of.join(", ") || "None"),
    ]),
  ),
)}
</section>`;
}

function policiesSection({ bundle }: CaseView): string {
  return `<section>
${numbered}Policy versions</h2>
${
  bundle.policy_versions.length
    ? bundle.policy_versions
        .map(
          (p) =>
            `<div class="block"><h3>${e(policyVersionName(p))}</h3>${pairs([
              ["Citation", e(p.policy.citation ?? "None")],
              [
                "Effective",
                e(
                  `${day(p.effective_from)}${p.effective_until ? ` until ${day(p.effective_until)}` : ", still in force"}`,
                ),
              ],
              ["Source", e(p.source_url ?? "None")],
            ])}<p>${e(p.text)}</p></div>`,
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
    const changed = r.changedBy
      ? `${humanizeKey(r.changedBy.kind)} by ${actorName(r.changedBy.actorId)}${r.changedBy.reason ? `: ${r.changedBy.reason}` : ""}`
      : "";
    const overrides = c.history
      .filter((h) => h.command === "override_veto" && h.requirement_id === r.id)
      .map((h) => `Veto overridden by ${actorName(h.actor_id)}: ${h.reason}`);
    const change = [changed, ...overrides].filter(Boolean).join(". ");
    return row([
      e(r.name),
      e(humanizeKey(r.origin)),
      e(humanizeKey(r.enforcement)),
      e(humanizeKey(r.status)),
      e([by.join("; "), waived].filter(Boolean).join(". ") || "Nothing yet"),
      e(change || "None"),
    ]);
  };
  const versionsRun = bundle.process_versions.filter((v) => v.process_id === c.process.id);
  const versionTables = versionsRun.map(
    (v) =>
      `<h3>${e(index.versionName(v.id) ?? "")}</h3>${table(
        ["Requirement", "Kind", "Enforcement"],
        v.definition.requirements.map((r) =>
          row([
            e(r.name),
            e(humanizeKey(r.kind)),
            e(humanizeKey(r.enforcement ?? defaultEnforcement)),
          ]),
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
${numbered}Requirements</h2>
${table(
  [
    "Requirement",
    "Origin",
    "Enforcement",
    "Status then",
    "Satisfied or waived by",
    "Added, removed, or changed",
  ],
  c.requirements_as_of.map(requirementLine),
)}
${versionTables.join("\n")}
${migrationLines.length ? `<h3>Migrations</h3>${migrationLines.join("\n")}` : "<p>The case did not move to another process version.</p>"}
</section>`;
}

type PrintedComment = AuditCase["comments"][number];

/** A deleted comment's line: who deleted it, when the deleter was not its author, and when. */
const deletedText = (x: PrintedComment, reply: string, actorName: (id: string) => string) => {
  const by =
    x.deleted_by_actor_id && x.deleted_by_actor_id !== x.author_actor_id
      ? `by ${actorName(x.deleted_by_actor_id)} `
      : "";
  return e(`${reply}[deleted ${by}at ${when(x.deleted_at)}]`);
};

/** An edited comment's note and its earlier bodies; the oldest is the row's own time, unsaid. */
const editedHtml = (x: PrintedComment, html: (body: string) => string) => {
  if (!x.edited_at) return "";
  const earlier = (x.versions ?? []).map(
    (v, i) =>
      `<blockquote>${i ? `<p>${e(`Earlier, at ${when(v.created_at)}:`)}</p>` : ""}${html(v.body)}</blockquote>`,
  );
  return `<p class="muted">${e(`Edited at ${when(x.edited_at)}.`)}</p>${earlier.join("")}`;
};

/** One comment's row: when, who, and its words as printed, a deleted one said so. */
function commentRow(x: PrintedComment, actorName: (id: string) => string): string {
  const reply = x.parent_comment_id ? "Reply. " : "";
  const html = (body: string) => commentHtml(body, { names: actorName, printed: true });
  const text =
    x.body === null
      ? deletedText(x, reply, actorName)
      : `${reply ? `<p class="muted">${reply.trim()}</p>` : ""}${html(x.body)}${editedHtml(x, html)}`;
  // Each resolve and reopen of its thread by the instant, in order, under its first comment (CMP-6).
  const resolved = (x.resolutions ?? [])
    .map(
      (r) =>
        `<p class="muted">${e(`${actorName(r.by_actor_id)} ${r.resolved ? "resolved" : "reopened"} the thread at ${when(r.at)}.`)}</p>`,
    )
    .join("");
  return row([e(when(x.created_at)), e(actorName(x.author_actor_id)), `${text}${resolved}`]);
}

function collaborationSection({ c, actorName, asOf }: CaseView): string {
  const commentLine = (x: PrintedComment) => commentRow(x, actorName);
  return `<section>
${numbered}Shares and comments</h2>
<h3>Shares</h3>
<p>${e(`No shares by ${asOf}.`)}</p>
<h3>Comments</h3>
${c.comments.length ? table(["Time", "Author", "Comment"], c.comments.map(commentLine)) : `<p>${e(`No comments by ${asOf}.`)}</p>`}
</section>`;
}

/** Integrity, for each Case given; numbered last, after every Case's sections. */
function integrityHtml(meta: PackageMeta, cases: readonly AuditCase[]): string {
  return `<section>
${numbered}Integrity</h2>
${pairs([
  ["Package hash", `<span class="hash">${e(meta.packageHash)}</span>`],
  ...(meta.seal
    ? [["Signing key", `<span class="hash">${e(meta.seal.keyId)}</span>`] as [string, string]]
    : []),
  ...(meta.seal
    ? [["Timestamp", e(timestampSentence(meta.seal.timestamp ?? null))] as [string, string]]
    : []),
])}
${table(
  ["File", "SHA-256", "Size in bytes"],
  meta.files.map((f) =>
    row([e(f.path), `<span class="hash">${e(f.sha256)}</span>`, String(f.size_bytes)]),
  ),
)}
<p class="muted">The package hash is the SHA-256 of package.json. package.html and package.pdf are this document; their hashes are in manifest.json. Each file under files/ is the bytes of a version cited as evidence, named by its SHA-256.</p>
${leftOutHtml(meta)}
${cases
  .map(
    ({ integrity, display_name: name }) =>
      `<p${integrity.contiguous ? "" : ' class="gap"'}>${e(
        integrity.contiguous
          ? `History sequence numbers for ${name} are contiguous from 1 to ${integrity.last_sequence ?? 0}.`
          : `History sequence numbers for ${name} are not contiguous. Missing: ${integrity.missing_sequences.join(", ") || "none"}.`,
      )}</p>`,
  )
  .join("\n")}
${howToCheck(meta.checkAt, meta.seal ?? null, meta.packageHash)}
</section>`;
}

/** The cited files the package's limit left out, when it left any out. */
function leftOutHtml(meta: PackageMeta): string {
  const left = meta.filesLeftOut ?? [];
  if (left.length === 0) return "";
  return `<p>${e(
    `${left.length === 1 ? "One cited file is" : `${left.length} cited files are`} not in this package: it reached its limit of ${PACKAGE_FILE_LIMIT_TEXT} of files. Each is listed in manifest.json and in the evidence section by its SHA-256; read it in OfRecord, or ask for a package of fewer cases.`,
  )}</p>`;
}

/**
 * How a reader checks the package (docs/audit-package.md, Integrity), as the institutions that rely
 * on DocuSign's certificate publish how to check it. The package alone shows its files agree with
 * one another, which anyone who rewrote them all could also arrange; only OfRecord's own record of
 * the hash shows OfRecord made it, so the steps say which is which.
 */
const code = (text: string) => `<code>${e(text)}</code>`;
/**
 * A command a reader copies into a terminal: never wrapped, since a PDF breaks a line after a
 * hyphen, and a copied `-outform` split in two fails (wave 5 quality, X-N8). The longest fits the
 * Letter page's line at 9pt.
 */
const command = (text: string) => `<code class="command">${e(text)}</code>`;
function howToCheck(
  checkAt: string | null,
  seal: PackageMeta["seal"] | null,
  packageHash: string,
): string {
  const keysAt = seal?.keysAt
    ? code(seal.keysAt)
    : `${code("/verify/keys")} on the OfRecord that made it`;
  const steps = [
    `Compute the SHA-256 of package.json: ${command("shasum -a 256 package.json")} on macOS or Linux, or ${command("Get-FileHash package.json")} in Windows PowerShell. It must equal the package hash at the foot of every page and in manifest.json.`,
    `Compute each other file's SHA-256 the same way and compare it with manifest.json and the table above. A file whose hash differs from what the manifest lists is not the file the package was made with. package.html and package.pdf are listed in manifest.json only.`,
    ...(seal
      ? [
          `Check the seal on manifest.json: ${command("openssl dgst -sha256 -verify signing-key.pem -signature manifest.sig manifest.json")} must print ${code("Verified OK")}. Then compute the key's fingerprint, ${command("openssl pkey -pubin -in signing-key.pem -outform DER | shasum -a 256")}, which must equal the signing key above and one OfRecord lists at ${keysAt}. A key listed there as retired still checks what it sealed before.`,
          ...(seal.timestamp
            ? [
                `Check the trusted timestamp: ${command("openssl ts -verify -data package.json -in package.tsr -CAfile <the authority's root>")} must print ${code("Verification: OK")}, and ${command("openssl ts -reply -in package.tsr -text")} shows the time it states. The PDF's signature carries a timestamp of its own, which a PDF reader shows.`,
              ]
            : []),
          "Open package.pdf in a PDF reader and look at its signature panel: the seal says whether the document changed after OfRecord sealed it. A reader that does not trust this deployment's certificate says the signer is unknown; the fingerprint above checks the key instead. A printed copy carries no seal, but its package hash still matches.",
        ]
      : []),
    checkAt
      ? `Confirm OfRecord issued this package hash: open ${checkLink(checkAt, packageHash)}. It answers whether OfRecord generated a package with that hash, for which case numbers, when, and with which signing key. No sign-in is needed. For a copy whose hash you computed yourself, open ${code(checkAt)} and enter it there.`
      : `Confirm OfRecord issued this package hash: open ${code("/verify")} on the OfRecord that made it and enter the package hash. It answers whether OfRecord generated a package with that hash, for which case numbers, when, and with which signing key. No sign-in is needed.`,
    "To show a document is the one decided on, compute the SHA-256 of its file under files/, or of a copy of its bytes, and compare it with the SHA-256 the decisions and evidence sections print beside it.",
    `Each case id names its case in OfRecord and is ${code("cases[].id")} in package.json. A decision id names one decision: ${code("decisions[].id")} in package.json and ${code("id")} in csv/decisions.csv. Neither ever changes. History sequence numbers count the commands applied to a case from 1, with no gaps, as the lines above confirm.`,
    "Opened means the person first acted on the page or file: opened it in OfRecord, posted from its emailed page, or opened the file. It does not prove they read it. An emailed link shows control of the mailbox it was sent to, not who held it.",
  ];
  const intro = seal
    ? "With the package alone, every check before the one that asks OfRecord shows that its files agree with one another and with the package hash, that the key printed above sealed them, and, with a timestamp, when: nothing in them changed after OfRecord sealed the package. Comparing the key with the list OfRecord publishes, and asking OfRecord, show OfRecord made it."
    : "With the package alone, 1 and 2 below show that its files agree with one another and with the package hash: that nothing in them changed after the hashes were written. They cannot show who wrote them. Only 3, which asks OfRecord, shows OfRecord made this package.";
  return `<h3>How to check this package</h3>
<p>${e(intro)}</p>
<ol>
${steps.map((step) => `<li>${step}</li>`).join("\n")}
</ol>`;
}

const integritySection = ({ c, meta }: CaseView): string => integrityHtml(meta, [c]);

/** Where a first open happened, as the certificate says it. */
const openedOn: Record<AuditOpen["channel"], string> = {
  web: "web app",
  email: "emailed page",
  teams: "web app, from Teams",
  slack: "web app, from Slack",
};
const openedText = (o: AuditOpen) => `${instant(o.opened_at)}, ${openedOn[o.channel]}`;

/** When they were asked, and when and how the notice went out: "Notified …, email" beside it. */
function askedCell(l: CertificateLine): string {
  const asked = e(l.askedAt ? instant(l.askedAt) : "Not asked");
  const n = l.notified;
  if (!n) return asked;
  const how = n.channel === "email" ? "email" : channel(n.channel);
  return `${asked}<br><span class="muted">${e(`${n.pool ? "Role notified" : "Notified"} ${instant(n.sent_at)}, ${how}`)}</span>`;
}

/** One line of a person's certificate: a Decision, or a Requirement asked and not decided. */
function certificateLine({ c, index, asOf }: CaseView, l: CertificateLine): string {
  const d = l.decision;
  return row([
    e(index.requirementName(c, l.requirementId) ?? d?.requirement_name_snapshot ?? l.requirementId),
    askedCell(l),
    e(l.opened ? openedText(l.opened) : `Not opened by ${asOf}`),
    e(
      d
        ? `${d.outcome}, ${instant(d.occurred_at)}, ${channel(d.channel)}`
        : `Not decided by ${asOf}`,
    ),
    d
      ? `${e(identificationDetail(d))}<br><span class="hash">${e(`Decision id ${d.id}`)}</span>`
      : "",
  ]);
}

/** A file a person opened: its label and SHA-256, and when and where they first opened it. */
function fileOpened({ c }: CaseView, o: AuditOpen): string {
  const x = c.evidence.find((item) => item.document?.version.id === o.document_version_id);
  return row([
    e(x ? evidenceLabel(c, x) : "A file"),
    `<span class="hash">${e(x?.document?.file.sha256 ?? "")}</span>`,
    e(openedText(o)),
  ]);
}

/** One person's block: who they are, then a line per Requirement and the files they opened. */
function certificatePerson(view: CaseView, p: CertificatePerson): string {
  const actor = view.bundle.actors.find((a) => a.id === p.actorId);
  const kind = actor?.party
    ? `${humanizeKey(actor.kind)} for ${actor.party.name}`
    : humanizeKey(actor?.kind ?? "");
  return `<div class="block">
<h3>${e(actor?.display_name ?? "Someone")}</h3>
${pairs([
  ["Email", e(actor?.email ?? "None")],
  ["Kind", e(kind)],
  ["Roles then", e(actor?.roles_as_of.join(", ") || "None")],
])}
${
  p.lines.length
    ? table(
        ["Requirement", "Asked", "Opened", "Decided", "Identified by"],
        p.lines.map((l) => certificateLine(view, l)),
      )
    : ""
}
${
  p.files.length
    ? `<h4>Files opened</h4>\n${table(
        ["File", "SHA-256", "Opened"],
        p.files.map((o) => fileOpened(view, o)),
      )}`
    : ""
}
</div>`;
}

/**
 * The certificate (docs/audit-package.md, Certificate), numbered 12 when the Case has check runs
 * and 11 otherwise, as DocuSign's certificate of completion lists each signer.
 */
function certificateSection(view: CaseView): string {
  const people = certificateOf(view.bundle, view.c);
  return `<section>
${numbered}Certificate</h2>
<p>${e("Each person asked or deciding on this case: how they were identified, and when they were asked, first opened what was asked, and decided. Opened means they first acted on it: opened it in OfRecord, posted from its emailed page, or opened the file. It does not prove they read it.")}</p>
${view.meta.seal ? `<p>${e(timestampSentence(view.meta.seal.timestamp ?? null))}</p>` : ""}
${people.length ? people.map((p) => certificatePerson(view, p)).join("\n") : `<p>${e(`No one was asked or decided by ${view.asOf}.`)}</p>`}
</section>`;
}

/**
 * What the trusted timestamp says, or that there is none (wave 5; docs/audit-package.md, The
 * seal): "Timestamped by timestamp.digicert.com: this package existed by 3 May 2026, 14:05:07 UTC."
 */
function timestampSentence(t: { authority: string; at: string } | null): string {
  return t
    ? `Timestamped by ${t.authority}: this package existed by ${formatInstant(new Date(t.at))}, as package.tsr attests.`
    : "No trusted timestamp: this deployment names no timestamp authority, so when the package was made rests on OfRecord's own record, at /verify and in its audit log.";
}

const pct = (n: number | null) => (n === null ? "None" : `${Math.round(n * 100)}%`);
const yesNo = (b: boolean) => (b ? "Yes" : "No");

type Run = NonNullable<AuditCase["check_runs"]>[number];

/** What a run read: each input's label, a document's name, Version, and SHA-256, a field's Form. */
function readLine({ c }: CaseView, input: Run["inputs"][number]): string {
  const versions = (input.ref.document_version_ids ?? []).flatMap((id) => {
    const x = c.evidence.find((v) => v.document?.version.id === id);
    return x ? [evidenceWithHash(c, x)] : [];
  });
  const form = c.form_responses.find((r) => r.form_version.id === input.ref.form_version_id);
  const label = form ? `${form.form.name}: ${input.label}` : input.label;
  return [e(label), ...versions].join(" ");
}

/** The answer as the run judged it; a value as parsed, never as the model wrote it. */
function answerText({ answers, check_snapshot: check, compared }: Run): string {
  const answer = (answers as Answer[] | null)?.find((a) => a.id === check.id);
  if (!answer) return "No answer";
  if (answer.type === "value") return compared?.parsed ?? "Nothing found";
  if (answer.type === "score") return String(answer.score);
  const top = topAnswer(check.answer, answer);
  if (top === null) return "Not supported";
  const shape = check.answer;
  return shape.type === "choice"
    ? (shape.choices.find((x) => x.id === top)?.label ?? top)
    : humanizeKey(top);
}

/** A comparison made in code: what was found as parsed, the operator, and what it was compared with. */
const comparedText = ({ compared: x }: Run) =>
  x
    ? `${x.parsed ?? "Nothing found"} ${x.op} ${x.expected ?? "nothing"} (${x.label}${x.within ? `, within ${x.within}` : ""}): ${x.outcome === null ? "not compared" : yesNo(x.outcome)}`
    : "None";

/** When a run was asked, by its moment (docs/audit-package.md, section 11). */
const moments: Record<Run["moment"], string> = {
  filling: "while filling the form",
  upload: "at upload",
  submit: "at submit",
  return: "on a return",
  decide: "to decide",
};

/** One run as stored; a result the sample still hid by `as_of` is not shown. */
function runBlock(view: CaseView, run: Run): string {
  const result: [string, string][] =
    run.result === null
      ? [
          [
            "Result",
            e(`Not shown: this run was in the sample and no person had decided by ${view.asOf}.`),
          ],
        ]
      : [
          ["Answer", e(answerText(run))],
          ["Confidence", e(pct(run.confidence))],
          ["Result", e(run.reviewer_sentences.join(" "))],
          ["Compared in code", e(comparedText(run))],
        ];
  return `<div class="block"><h3>${e(run.check_name)}</h3>${pairs([
    ["Question", e(run.check_snapshot.question)],
    ["Version", String(run.check_version)],
    ["Read", run.inputs.map((i) => readLine(view, i)).join("<br>")],
    ...result,
    ["Threshold", e(pct(run.threshold))],
    ["Setting", e(`As authored ${run.setting_authored}, in force ${run.setting_in_force}`)],
    [
      "Model",
      e(`${run.adapter}, ${run.model_name ?? "no model"} ${run.model_version ?? ""}`.trim()),
    ],
    [
      "When",
      e(
        `${when(run.created_at)}, ${moments[run.moment]}, for ${view.actorName(run.asked_by_actor_id)}`,
      ),
    ],
    ["Sampled", yesNo(run.sampled)],
    ["Read cut text", yesNo(run.inputs.some((i) => i.cut))],
    ["Suspected steering", yesNo(run.steering_suspected)],
  ])}</div>`;
}

/** Each entry that names runs, by its timeline sentence, its runs, and each reason given past one. */
function submitLines(view: CaseView): string[] {
  const { c, sentences, actorName } = view;
  return c.history
    .filter((h) => h.check_run_ids?.length)
    .map((h) => {
      const reasons = (h.check_overrides ?? []).flatMap((o) => {
        const run = c.check_runs?.find((r) => r.id === o.check_run_id);
        const person = actorName(h.actor_id);
        const override = { person, reasonKind: o.reason_kind, reason: o.reason };
        return run ? overrideSentence({ ...storedRun(run), override }) : [];
      });
      return `<p>${e(sentences.get(h.id)?.sentence ?? "")}</p><ul>${(h.check_run_ids ?? [])
        .map((id) => `<li>${e(runName(view, id))}</li>`)
        .join("")}</ul>${reasons.map((r) => `<p>${e(r)}</p>`).join("")}`;
    });
}

/** Each Return's asks with their origin, and how the resubmission stands against a Return still in force. */
function returnLines({ c }: CaseView): string[] {
  const standing = Object.values(c.returned_asks ?? {});
  return c.decisions
    .filter((d) => d.asks?.length)
    .map((d) => {
      const stood = standing.find((s) => s.decision_id === d.id);
      const asks = (d.asks ?? []).map((a) => `<li>${askLine(a)}</li>`);
      const now = stood
        ? [stood.lead, ...stood.asks.map((a) => a.sentence), ...(stood.tally ? [stood.tally] : [])]
        : [];
      return `<h3>${e(`${d.requirement_name_snapshot}: ${d.outcome}`)}</h3><ul>${asks.join("")}</ul>${now.map((s) => `<p>${e(s)}</p>`).join("")}`;
    });
}

/** Section 11, present when the Case has runs (A; docs/audit-package.md). */
function checksSection(view: CaseView): string {
  const { c, asOf } = view;
  const submits = submitLines(view);
  const returns = returnLines(view);
  return `<section>
${numbered}Automated checks</h2>
<p class="notice">Results are printed as stored. Nothing was run again to build this package.</p>
${(c.check_runs ?? []).map((r) => runBlock(view, r)).join("\n")}
<h3>Submissions</h3>
${submits.length ? submits.join("\n") : `<p>${e(`No submission rested on a check by ${asOf}.`)}</p>`}
<h3>Returns</h3>
${returns.length ? returns.join("\n") : `<p>${e(`No return named asks by ${asOf}.`)}</p>`}
</section>`;
}

/**
 * The cover, then each section in order, Automated checks only when the Case has runs. A section
 * writes its title alone; its number is its place among those drawn (quality K-14).
 */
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
  (view: CaseView) => (view.c.check_runs ? checksSection(view) : ""),
  certificateSection,
  integritySection,
];

/**
 * Each section opens with its stamp, so the HTML carries the Case id and the package hash on every
 * page it breaks to; a package of one Case hides it in print, where the bands carry both on every
 * page (docs/audit-package.md, PDF sections).
 */
const stamped = (html: string, stamp: string): string =>
  html.replace(/^<section[^>]*>/, (open) => `${open}\n<p class="stamp">${e(stamp)}</p>`);
const caseStamp = (c: AuditCase, meta: PackageMeta) =>
  `${c.display_name} · Case id ${c.id} · Package hash ${meta.packageHash}`;

/**
 * A package of several Cases as one of them reads it: the Process versions and Policy versions it
 * names, and the Actors those and it name, so its Summary and Actors are its own. An id is a UUID,
 * so the Case names one exactly when its JSON holds it.
 */
function caseBundle(bundle: AuditBundle, c: AuditCase): AuditBundle {
  const named = JSON.stringify(c);
  const process_versions = bundle.process_versions.filter((v) => named.includes(v.id));
  const policy_versions = bundle.policy_versions.filter((p) => named.includes(p.id));
  const savers = JSON.stringify(
    [...process_versions, ...policy_versions].map((v) => v.saved_by_actor_id),
  );
  const actors = bundle.actors
    .filter((a) => named.includes(a.id) || savers.includes(a.id))
    .map((a) => ({ ...a, display_name_snapshots: namesRecorded(c.decisions, a) }));
  return { ...bundle, cases: [c], actors, policy_versions, process_versions };
}

/** Gives a section's heading its number. */
const numberAs = (html: string, n: number): string => html.replace(numbered, `<h2>${n}. `);

/**
 * The document's sections: for one Case its cover and each section after it, numbered from 2; for
 * several the combined cover and the index, then each Case's sections, each heading led by its
 * number, then one Integrity section, numbered after the Case with the most sections
 * (docs/audit-package.md, PDF sections).
 */
function packageSections(bundle: AuditBundle, meta: PackageMeta): string[] {
  const [only] = bundle.cases;
  if (only && bundle.cases.length === 1)
    return caseSections
      .map((section) => section(caseView(bundle, only, meta)))
      .filter(Boolean)
      .map((html, at) => stamped(numberAs(html, at + 1), caseStamp(only, meta)));
  const packageStamp = `${packageTitle(bundle)} · Package hash ${meta.packageHash}`;
  // Between the cover and Integrity, which the package has once.
  const perCase = caseSections.slice(1, -1);
  const each = bundle.cases.map((c) => {
    const view = caseView(caseBundle(bundle, c), c, meta);
    return perCase
      .map((section) => section(view))
      .filter(Boolean)
      .map((html, at) =>
        stamped(
          numberAs(html, at + 2).replace("<h2>", `<h2>${e(c.display_name)} · `),
          caseStamp(c, meta),
        ),
      );
  });
  const last = Math.max(...each.map((sections) => sections.length)) + 2;
  return [
    stamped(packageCover(bundle, meta), packageStamp),
    stamped(packageIndex(bundle, meta.index), packageStamp),
    ...each.flat(),
    stamped(numberAs(integrityHtml(meta, bundle.cases), last), packageStamp),
  ];
}

/** The whole document. */
export function renderPackageHtml(bundle: AuditBundle, meta: PackageMeta): string {
  const body = packageSections(bundle, meta).join("\n");
  return `<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8">
<meta http-equiv="Content-Security-Policy" content="default-src 'none'; style-src 'unsafe-inline'; img-src data:">
<title>${e(packageDocumentTitle(bundle))}</title>
<style>${STYLE}</style>
</head>
<body${bundle.cases.length === 1 ? ' class="banded"' : ""}>
${body}
</body>
</html>
`;
}
