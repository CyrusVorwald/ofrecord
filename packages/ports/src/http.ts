/**
 * An adapter that must answer HTTP requests itself (the local storage adapter serves its own signed
 * URLs) exposes one of these; the profile loader collects them and the API mounts each at `path`.
 */
export interface HttpSurface {
  /** One path segment such as `/storage`; never under `/api`. */
  path: `/${string}`;
  fetch(request: Request): Promise<Response>;
}
