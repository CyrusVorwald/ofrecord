import { within } from "@testing-library/dom";
import { JSDOM } from "jsdom";

/** A server page as a browser has it, to query as a reader does (Testing Library) and submit. */
function parsePage(html: string, url = "http://localhost/") {
  return new JSDOM(html, { url }).window;
}

/** A page's body, queried as a reader finds things: by role and name, by label, by text. */
export const screenOf = (html: string) => within(parsePage(html).document.body);

/**
 * What a person does before pressing a button: each control found by its label, as they find it,
 * and what they enter there: text typed, a box ticked or not, an option chosen by its text, or a
 * file chosen.
 */
export type Fill = [label: string | RegExp, value: string | boolean | File][];

export interface Press {
  fill?: Fill;
  /**
   * The entries a browser would send, changed before they go, for a test of a page that is stale or
   * a post made by hand: a field dropped, repeated, or one no page has.
   */
  edit?: (entries: [string, string | File][]) => [string, string | File][];
}

/** A line break in a field as a form encodes it, CRLF (HTML, "converting newlines"). */
const crlf = (text: string) => text.replace(/\r\n|\r|\n/g, "\r\n");

/** What the helpers read and set of a control; the DOM's own types are not the app's (jsdom.d.ts). */
interface Control {
  tagName: string;
  type: string;
  name: string;
  value: string;
  checked: boolean;
  options: ArrayLike<{ text: string; value: string }>;
  getAttribute(name: string): string | null;
  removeAttribute(name: string): void;
  validity: { valid: boolean };
}
interface Submitter extends Control {
  form: FormElement | null;
  formNoValidate: boolean;
}
interface FormElement {
  noValidate: boolean;
  elements: ArrayLike<Control>;
  checkValidity(): boolean;
  getAttribute(name: string): string | null;
}
const asControl = (e: HTMLElement) => e as unknown as Control;

/** A person entering `value` in `control`: typing, ticking, choosing an option, or a file. */
function enter(control: Control, label: string, value: Fill[number][1], chosen: Map<string, File>) {
  if (control.tagName === "INPUT" && control.type === "file") {
    if (!(value instanceof File)) throw new Error(`Choose a file for ${label}.`);
    chosen.set(control.name, value);
    // jsdom cannot hold a file in an input, so a chosen one meets its `required` this way.
    control.removeAttribute("required");
  } else if (
    control.tagName === "INPUT" &&
    (control.type === "checkbox" || control.type === "radio")
  )
    control.checked = value === true;
  else if (control.tagName === "SELECT") {
    const option = [...Array.from(control.options)].find((o) => o.text === value);
    if (!option) throw new Error(`${label} has no option ${String(value)}.`);
    control.value = option.value;
  } else if (control.tagName === "INPUT" || control.tagName === "TEXTAREA")
    control.value = String(value);
  else throw new Error(`${label} is not a field a person fills.`);
}

/** The pressed button and its form, checked for validity unless either says not to. */
function submitterOf(page: ReturnType<typeof within>, button: string) {
  const submitter = page.getByRole("button", { name: button }) as unknown as Submitter;
  if (submitter.type !== "submit") throw new Error(`${button} is not a submit button.`);
  const form = submitter.form;
  if (!form) throw new Error(`${button} submits no form.`);
  if (!submitter.formNoValidate && !form.noValidate && !form.checkValidity()) {
    const invalid = Array.from(form.elements).filter((e) => e.validity && !e.validity.valid);
    throw new Error(
      `The browser would not send ${button}: ${invalid.map((e) => e.name).join(", ")} not valid.`,
    );
  }
  return { submitter, form };
}

/**
 * The entries as the request carries them: multipart with each file, or a urlencoded string. A
 * form that is not multipart with a file among its entries goes multipart too, a post made by hand;
 * a browser would send such a file input as its name alone, which no page here has.
 */
function encoded(entries: [string, string | File][], enctype: string) {
  if (enctype === "multipart/form-data" || entries.some(([, v]) => v instanceof File)) {
    const body = new FormData();
    for (const [name, value] of entries)
      body.append(name, typeof value === "string" ? crlf(value) : value);
    return { body, headers: {} as Record<string, string> };
  }
  const body = new URLSearchParams(
    entries.map(([name, value]): [string, string] => [
      name,
      typeof value === "string" ? crlf(value) : value.name,
    ]),
  ).toString();
  return { body, headers: { "content-type": "application/x-www-form-urlencoded" } };
}

/**
 * The request a browser makes when `button` (its accessible name) is pressed on `html` (quality
 * api D-13): the form it submits, by `form=` too; the form checked for validity unless the button
 * or the form says not to, a blocked press failing the test; the form-data set the HTML standard
 * builds with the button as submitter, its own name and value included; each chosen file in its
 * input's place, and the empty part a browser sends for an input with none; line breaks as CRLF;
 * posted to the button's `formaction` or the form's action with its encoding.
 */
export function pressed(html: string, button: string, press: Press = {}) {
  const window = parsePage(html);
  const page = within(window.document.body);
  const chosen = new Map<string, File>();
  for (const [label, value] of press.fill ?? [])
    enter(asControl(page.getByLabelText(label)), String(label), value, chosen);
  const { submitter, form } = submitterOf(page, button);
  const set: [string, string | File][] = [];
  for (const [name, value] of new window.FormData(form, submitter))
    set.push([
      name,
      typeof value === "string"
        ? value
        : (chosen.get(name) ??
          new File([], value.name, { type: value.type || "application/octet-stream" })),
    ]);
  const action = (
    submitter.getAttribute("formaction") ??
    form.getAttribute("action") ??
    ""
  ).replace(/#.*$/, "");
  const enctype =
    submitter.getAttribute("formenctype") ??
    form.getAttribute("enctype") ??
    "application/x-www-form-urlencoded";
  return { action, ...encoded(press.edit ? press.edit(set) : set, enctype) };
}

/** What `submit` needs of the app under test. */
interface Posting {
  app: { request: (path: string, init: RequestInit) => Response | Promise<Response> };
  profile: { publicUrl: string };
}

/**
 * Presses `button` on `html` and sends what the browser would, from the app's own origin, with
 * `headers` beside (a session cookie); the answer as it came.
 */
export function submit(
  t: Posting,
  html: string,
  button: string,
  press: Press = {},
  headers: Record<string, string> = {},
) {
  const { action, body, headers: own } = pressed(html, button, press);
  return Promise.resolve(
    t.app.request(action, {
      method: "POST",
      headers: { origin: new URL(t.profile.publicUrl).origin, ...own, ...headers },
      body,
    }),
  );
}
