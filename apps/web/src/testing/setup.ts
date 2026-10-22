// `apiFetch` loads the contracts to check each answer; loading them here keeps that out of every test's time.
import "@ofrecord/schemas";

// Instants read in the reader's zone; a unit test reads UTC's unless it names a zone of its own.
if (typeof document !== "undefined") document.documentElement.dataset.timeZone = "UTC";
