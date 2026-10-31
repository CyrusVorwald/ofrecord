import { readFileSync } from "node:fs";
import { createRequire } from "node:module";
import { fileURLToPath, pathToFileURL } from "node:url";
import { commentClasses } from "@ofrecord/ui/classes/comment";
import { Alert, AlertDescription, AlertTitle } from "@ofrecord/ui/components/alert";
import { Button } from "@ofrecord/ui/components/button";
import { Input } from "@ofrecord/ui/components/input";
import { Label } from "@ofrecord/ui/components/label";
import { NativeSelect } from "@ofrecord/ui/components/native-select";
import { Textarea } from "@ofrecord/ui/components/textarea";
import { compile, optimize } from "@tailwindcss/node";
import { Scanner } from "@tailwindcss/oxide";
import { createElement as h, type ReactElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";

/** What React escapes in an attribute, and the character each stands for. */
const ESCAPED: Record<string, string> = { amp: "&", lt: "<", gt: ">", quot: '"', "#x27": "'" };

/**
 * The class attribute of each element `node` renders, in document order, as the component wrote it:
 * React's escapes decoded, and lucide's own `lucide` and `lucide-<name>` classes left out, since the
 * pages draw an icon through `icon()`.
 */
const classesOf = (node: ReactElement): string[] =>
  [...renderToStaticMarkup(node).matchAll(/ class="([^"]*)"/g)].map((m) =>
    (m[1] as string)
      .replace(/&(amp|lt|gt|quot|#x27);/g, (_, name: string) => ESCAPED[name] as string)
      .split(" ")
      .filter((c) => c !== "lucide" && !c.startsWith("lucide-"))
      .join(" "),
  );
const classOf = (node: ReactElement) => classesOf(node)[0] as string;

/** An alert as the pages draw it, by its variant: the alert, its title, and its description. */
function alert(variant?: "destructive" | "success") {
  const [box, title, description] = classesOf(
    h(Alert, { variant }, h(AlertTitle), h(AlertDescription)),
  );
  return { box: box as string, title: title as string, description: description as string };
}

/** The native select: its wrapper, the select, and its arrow, as the component draws them. */
const [selectWrapper, select, selectIcon] = classesOf(h(NativeSelect)) as [string, string, string];

/** The default alert, whose box, title, and description the pages take apart. */
const plain = alert();

/** The server pages' own surface, which no component draws. */
const card =
  "flex flex-col gap-(--card-spacing) overflow-hidden rounded-xl bg-card py-(--card-spacing) text-sm text-card-foreground ring-1 ring-foreground/10 [--card-spacing:--spacing(4)]";

/**
 * Builds the server pages' two generated files (src/styles): the classes and icons the templates
 * use, taken from what the design system's components render and from lucide's icons, and the
 * stylesheet Tailwind builds from the templates and those classes. The API reads both at run time
 * without importing @ofrecord/ui; page-styles.test.ts holds the committed files equal to a fresh
 * build. A component of several elements is an object of classes by element.
 */
const recipes: Record<string, string | Record<string, string>> = {
  // The page's one lead control, the decision's satisfying Outcome among them: the brand button.
  button: classOf(h(Button, { variant: "brand", size: "touch" })),
  buttonOutline: classOf(h(Button, { variant: "outline", size: "touch" })),
  buttonDestructive: classOf(h(Button, { variant: "destructive", size: "touch" })),
  label: classOf(h(Label)),
  input: classOf(h(Input)),
  textarea: classOf(h(Textarea)),
  selectWrapper,
  select,
  card,
  cardContent: "px-(--card-spacing)",
  alert: plain.box,
  alertDestructive: alert("destructive").box,
  alertSuccess: alert("success").box,
  alertTitle: plain.title,
  alertDescription: plain.description,
  comment: commentClasses,
};

/** lucide's own modules, found through @ofrecord/ui, which depends on lucide-react. */
const fromUi = createRequire(createRequire(import.meta.url).resolve("@ofrecord/ui/lib/utils"));
const lucide = async (path: string) =>
  import(pathToFileURL(fromUi.resolve(`lucide-react/dist/esm/${path}.mjs`)).href);

type IconNode = [string, Record<string, string>][];
const attributes = (values: Record<string, unknown>) =>
  Object.entries(values)
    .filter(([name]) => name !== "key")
    .map(([name, value]) => ` ${name}="${value}"`)
    .join("");

/** An icon as lucide-react draws it, with its default attributes, hidden from assistive technology. */
async function icon(name: string, classes?: string): Promise<string> {
  const { default: defaults } = await lucide("shared/src/build/defaultAttributes");
  const { __iconData } = await lucide(`icons/${name}`);
  const children = (__iconData.node as IconNode).map(([tag, a]) => `<${tag}${attributes(a)}/>`);
  const own = classes ? { class: classes, ...defaults } : defaults;
  return `<svg${attributes(own)} aria-hidden="true">${children.join("")}</svg>`;
}

/** A checklist line's mark, ticked or not, or a warning: a check's concern or a deadline passed. */
const checkClasses = {
  checked: "mt-0.5 size-5 shrink-0 text-success",
  unchecked: "mt-0.5 size-5 shrink-0 text-muted-foreground",
  warning: "mt-0.5 size-5 shrink-0 text-warning",
};

/**
 * The icons the pages draw: an alert's, by its variant, a checklist's marks as the web app draws
 * them above a decision, a passed deadline's clock, and the native select's arrow.
 */
async function icons(): Promise<Record<string, string>> {
  return {
    iconAlert: await icon("circle-alert"),
    iconSuccess: await icon("circle-check"),
    iconInfo: await icon("info"),
    iconChecked: await icon("circle-check", checkClasses.checked),
    iconUnchecked: await icon("circle", checkClasses.unchecked),
    iconPending: await icon("circle-dashed", checkClasses.unchecked),
    iconRunning: await icon("clock-fading", checkClasses.unchecked),
    iconConcern: await icon("triangle-alert", checkClasses.warning),
    iconOverdueMark: await icon("clock-alert", checkClasses.warning),
    iconOverdue: await icon("clock", "size-4 shrink-0"),
    selectIcon: await icon("chevron-down", selectIcon),
  };
}

/** src/styles/classes.gen.ts: one named string per recipe and per icon. */
export async function classesModule(): Promise<string> {
  const lines = Object.entries({ ...recipes, ...(await icons()) }).map(
    ([name, value]) => `export const ${name} =\n  ${JSON.stringify(value)};\n`,
  );
  return `// Generated by src/testing/page-styles.ts from @ofrecord/ui's components and lucide-react; \`pnpm render\` writes it.\n\n${lines.join("\n")}`;
}

const entry = new URL("../styles/pages.css", import.meta.url);

/**
 * src/styles/pages.gen.css: Tailwind over the templates pages.css names and the recipe classes,
 * minified, with the dark tokens, and the more-contrast dark tokens, moved from the `.dark` class to
 * the device's setting. The recipes are
 * read here rather than from classes.gen.ts, so one render writes both.
 */
export async function stylesheet(): Promise<string> {
  const compiler = await compile(readFileSync(entry, "utf8"), {
    base: fileURLToPath(new URL(".", entry)),
    onDependency: () => {},
  });
  const candidates = [
    ...new Scanner({ sources: compiler.sources }).scan(),
    ...[...Object.values(recipes), selectIcon, checkClasses].flatMap((classes) =>
      (typeof classes === "string" ? classes : Object.values(classes).join(" ")).split(" "),
    ),
  ];
  return optimize(compiler.build(candidates), { minify: true }).code.replace(
    // Each `.dark` block, the more-contrast one inside its own media rule too.
    /\.dark\{([^}]*)\}/g,
    "@media (prefers-color-scheme:dark){:root{$1}}",
  );
}
