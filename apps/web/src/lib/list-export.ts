import type { QueryClient } from "@tanstack/react-query";
import type { Output } from "./api";
import { countedNames } from "./format";
import { watchExport } from "./package-toast";
import { saveText } from "./save-file";
import { say } from "./toasts";

/** What a list's export answers: the file at once, or the export the background builds. */
type Answer = Output<"export-cases"> | Output<"export-records">;

/**
 * A list's Export CSV once the server answers (wave 7, RL-1; export-standard.md), which recorded
 * it: a short list's file saved and its count said, "Exported 34 cases"; a longer list's export
 * followed in a toast to its Download, "Exporting 12,340 cases…". An outside effect, so nothing
 * shows before the answer and nothing undoes it (FB-2); a refusal is the caller's to show.
 */
export const deliverExport =
  (queryClient: QueryClient, names: { one: string; many: string }) => (answer: Answer) => {
    if (answer.delivery === "file") {
      saveText(answer.filename, answer.csv);
      // What was left out is said with it, never silently (review S2): "Left out: The parties of Grants."
      const out = answer.left_out.map((l) => l.what).join(", ");
      say(`Exported ${countedNames(answer.count, names)}${out ? `. Left out: ${out}.` : ""}`);
      return;
    }
    watchExport(queryClient, answer.export.id, `Exporting ${countedNames(answer.count, names)}…`);
  };
