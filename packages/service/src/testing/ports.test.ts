import { PortError, ProviderRefusal } from "@ofrecord/ports";
import {
  chatSendContract,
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
import { recordingChat } from "./recording-chat.ts";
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

// The chat core's recording stand-in meets the send half of the chat contract: its posts and
// rewrites, and the refusals the core branches on. It meets no platform's card schema, so it names
// no problem in a card, and it reads a request's body as the inbound itself, so the inbound half
// does not apply.
chatSendContract("recording", () => {
  const port = recordingChat();
  const refuse = (error: () => PortError) => () => {
    port.nextRefusals.push(error());
  };
  return {
    port,
    problems: () => [],
    decisionButtons: (payload) =>
      ((payload as { actions?: { kind: string; label: string }[] }).actions ?? [])
        .filter((a) => a.kind === "decide")
        .map((a) => a.label),
    sent: async () => [...port.cards],
    refuse: {
      gone: refuse(() => new PortError("gone", "The conversation is gone.")),
      access_revoked: refuse(() => new PortError("access_revoked", "The token was revoked.")),
      rate_limited: refuse(
        () =>
          new ProviderRefusal("rate_limited", "Slow down.", { status: 429, retryAfterMs: 1000 }),
      ),
      provider_error: refuse(() => new PortError("provider_error", "The platform failed.")),
    },
  };
});
