// `apiFetch` loads the contracts to check each answer; loading them here keeps that out of every test's time.
import "@ofrecord/schemas";
import { loadChecks, loadValueChecks } from "@/lib/api";

// The checks a write is refused by in the browser (owner, 24 October), loaded once, as an idle page
// loads them, so a test's send waits on no import.
await Promise.all([loadChecks(), loadValueChecks()]);

// Instants read in the reader's zone; a unit test reads UTC's unless it names a zone of its own.
if (typeof document !== "undefined") document.documentElement.dataset.timeZone = "UTC";
