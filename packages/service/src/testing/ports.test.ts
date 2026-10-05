import {
  documentProcessingContract,
  documentSourceContract,
  pdfRendererContract,
  storageContract,
} from "@ofrecord/ports/testing";
import { fakeDocumentProcessing, memorySource, memoryStorage, staticPdfRenderer } from "./ports.ts";

/** The service tests' fakes meet the ports they stand in for. */
pdfRendererContract("static", () => staticPdfRenderer());

documentProcessingContract("fake", async () => fakeDocumentProcessing());

// The contract judges expiry by the system clock, so the store under it reads the same clock.
storageContract("memory", async () => memoryStorage({ now: () => new Date() }));

documentSourceContract("memory", async () => {
  const nested = {
    name: "quote.txt",
    bytes: new TextEncoder().encode("Quote, first draft"),
    contentType: "text/plain",
    parentId: "folder-1",
  };
  const source = memorySource(
    {
      "file-nested": nested,
      "file-top": {
        name: "memo.txt",
        bytes: new TextEncoder().encode("Memo"),
        contentType: "text/plain",
      },
    },
    { "folder-1": { name: "Quotes" } },
  );
  return {
    source,
    account: "tester",
    folder: { id: "folder-1", name: "Quotes" },
    nested: { id: "file-nested", ...nested },
    top: { id: "file-top", name: "memo.txt" },
    async change() {
      const file = source.files["file-nested"];
      if (file) file.bytes = new TextEncoder().encode("Quote, second draft with changes");
    },
    async remove() {
      delete source.files["file-nested"];
    },
  };
});
