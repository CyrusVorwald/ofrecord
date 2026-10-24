import {
  documentProcessingContract,
  documentSourceContract,
  emailContract,
  fakeClock,
  pdfRendererContract,
  storageContract,
  textCompletionContract,
  timestampsContract,
  utf8,
} from "@ofrecord/ports/testing";
import {
  fakeDocumentProcessing,
  lazyTimestamps,
  memorySource,
  memoryStorage,
  recordingEmail,
  staticPdfRenderer,
} from "./ports.ts";
import { scriptedText } from "./text.ts";

/** The service tests' fakes meet the ports they stand in for. */
pdfRendererContract("static", () => staticPdfRenderer());
timestampsContract("lazy", async () => lazyTimestamps(fakeClock(new Date())));

emailContract("recording", () => ({
  port: recordingEmail(),
  refused: {
    message: {
      to: [{ address: "rowan@blocked.ofrecord.test" }],
      subject: "s",
      text: "t",
      html: "<p>h</p>",
    },
    failure: "blocked",
  },
}));

documentProcessingContract("fake", async () => fakeDocumentProcessing());


storageContract("memory", async () => {
  const clock = fakeClock(new Date(0));
  const storage = memoryStorage(clock);
  return { storage, clock, fetch: storage.fetch };
});

documentSourceContract("memory", async () => {
  const nested = {
    name: "quote.txt",
    bytes: utf8("Quote, first draft"),
    contentType: "text/plain",
    parentId: "folder-1",
  };
  const source = memorySource(
    {
      "file-nested": nested,
      "file-top": { name: "memo.txt", bytes: utf8("Memo"), contentType: "text/plain" },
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
      if (file) file.bytes = utf8("Quote, second draft with changes");
    },
    async remove() {
      delete source.files["file-nested"];
    },
  };
});

// The assistant's scripted model meets the port with its default script; the injection tests'
// scripts, which cite what a hijacked model would, are kept out of it.
textCompletionContract(
  "scripted",
  () => ({
    model: scriptedText(),
    stalled: scriptedText(undefined, { latencyMs: 60_000 }),
    asksTool: scriptedText(() => ({ calls: [{ name: "get-case", input: { case_id: "c1" } }] })),
  }),
  { calls: false },
);
