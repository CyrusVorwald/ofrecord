/**
 * The part of jsdom the page tests use (testing/dom.ts). jsdom ships no types, @types/jsdom is not
 * in the lockfile, and the app's TypeScript has no DOM library, since its code runs on the server:
 * the window is typed by what the helpers read of it.
 */
declare module "jsdom" {
  export class JSDOM {
    constructor(html?: string, options?: { url?: string });
    readonly window: {
      document: { body: HTMLElement };
      /** The HTML standard's form-data set of `form`, `submitter` included. */
      FormData: new (
        form: unknown,
        submitter?: unknown,
      ) => Iterable<[string, string | { name: string; type: string }]>;
    };
  }
}

/**
 * React's types declare the DOM's element interfaces empty where the DOM library is absent; the
 * page tests read these of what Testing Library finds. The augmentation is global to apps/api's
 * whole program, server code included, and harmless only because server code never holds an
 * `Element`; Biome keeps jsdom and Testing Library out of it.
 */
interface Element {
  readonly tagName: string;
  readonly textContent: string | null;
  readonly parentElement: HTMLElement | null;
  getAttribute(name: string): string | null;
  closest(selectors: string): HTMLElement | null;
  querySelector(selectors: string): HTMLElement | null;
  querySelectorAll(selectors: string): ArrayLike<HTMLElement>;
  compareDocumentPosition(other: Element): number;
}
