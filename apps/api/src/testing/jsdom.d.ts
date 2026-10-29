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
