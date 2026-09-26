/**
 * How long a test waits for work the server finishes after answering: the worker polls for jobs
 * every two seconds, and mail arrives after the job that sends it.
 */
export const pollOptions = { timeout: 30_000, intervals: [500, 1000, 2000] };
