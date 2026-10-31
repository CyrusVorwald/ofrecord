import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { createServer } from "node:http";
import type { AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { isPortError, pem } from "@ofrecord/ports";
import { contractConversation, fakeTimestampAuthority } from "@ofrecord/ports/testing";
import { describe, expect, it, onTestFinished, vi } from "vitest";
import { repoRoot } from "./env.ts";
import { loadProfile, NO_PROFILE, requireDevProfile } from "./profile.ts";
import {
  allowedModelService,
  parseProfileFile,
  participantLinks,
  shapes,
  teamsSurface,
  timestampAnchors,
  timestampAuthority,
  timestampRevocationHosts,
  webhookDestinations,
} from "./profile-file.ts";

/**
 * The rows of a per-shape table in docs/deployment-profiles.md, under the heading `title`: each the
 * shape's key and its cells after the first.
 */
async function shapeTable(title: string): Promise<[string, ...string[]][]> {
  const doc = await readFile(join(repoRoot, "docs/deployment-profiles.md"), "utf8");
  const section = doc.split(`### ${title}\n`)[1]?.split(/\n##+ /)[0] ?? "";
  const names: Record<string, string> = {
    Dev: "dev",
    SaaS: "saas",
    "State and local": "state-local",
    "Federal civilian": "federal-civilian",
    IL5: "il5",
  };
  return section
    .split("\n")
    .filter((line) => /^\| [A-Z]/.test(line) && !line.startsWith("| Shape"))
    .map((line) => line.replace(/^\| | \|$/g, "").split(" | "))
    .map(([shape = "", ...cells]) => [names[shape] ?? shape, ...cells]);
}

/** A directory removed when the test ends. */
async function tempDir(prefix: string) {
  const dir = await mkdtemp(join(tmpdir(), prefix));
  onTestFinished(() => rm(dir, { recursive: true, force: true }));
  return dir;
}

/**
 * The dev profile file as the shape tests derive others from: its text completion turned to `none`
 * and its listing dropped, since only dev and SaaS may select `claude` (ADR 0009, section 2).
 */
async function readDev() {
  const dev = JSON.parse(await readFile(join(repoRoot, "apps/api/profiles/dev.json"), "utf8"));
  const { model_text: _listed, ...services } = dev.allowed_services ?? {};
  return {
    ...dev,
    // Meeting platforms, calendars, and Microsoft 365 context have their own tests, below.
    adapters: {
      ...dev.adapters,
      model_text: "none",
      meeting_platforms: [],
      calendars: [],
      context_sources: [],
      context_search: [],
    },
    allowed_services: services,
  };
}

/** A profile file's fields, its adapters merged rather than replaced. */
type ShapeOver = { adapters?: Record<string, unknown> } & Record<string, unknown>;

/**
 * A profile of `shape` built from dev's answers, as every shape test derives one (C-12): no listed
 * adapter, chat, speech to text, or context, which each have their own tests, so a test names only
 * what it checks. `over` replaces the file's fields, its `adapters` merged into the adapters; an
 * adapter set to `undefined` is left out.
 */
async function asShape(shape: string, { adapters, ...over }: ShapeOver = {}) {
  const { chat: _chat, ...dev } = await readDev();
  return {
    ...dev,
    profile: shape,
    shape,
    adapters: {
      ...dev.adapters,
      model_decisions: "none",
      audit_filings: "none",
      chat: [],
      transcription: "none",
      context_sources: [],
      ...adapters,
    },
    ...over,
  };
}

/** What parsing `file` refuses, every problem in one message, or "" when it parses. */
function problemsOf(file: { profile: string }) {
  try {
    parseProfileFile(JSON.stringify(file), `${file.profile}.json`);
    return "";
  } catch (error) {
    return (error as Error).message;
  }
}

describe("Microsoft 365 context (wave 6, slice K2)", () => {
  it("refuses Outlook, Teams, or Microsoft search without a Teams cloud, and the local fake outside dev", async () => {
    const dev = await readDev();
    const file = (over: Record<string, unknown>) => ({
      ...dev,
      adapters: { ...dev.adapters, ...over },
    });
    const withoutTeams = { ...file({ context_search: ["microsoft"] }), chat: {} };
    expect(() => parseProfileFile(JSON.stringify(withoutTeams), "dev.json")).toThrow(
      "reads Microsoft 365 but names no Teams cloud",
    );
    expect(() =>
      parseProfileFile(JSON.stringify(file({ context_sources: ["outlook"] })), "dev.json"),
    ).not.toThrow();
    const fakeGraph = await asShape("saas", {
      adapters: { context_sources: ["outlook"] },
      meeting_platforms: { teams: { cloud: "local" } },
    });
    expect(problemsOf(fakeGraph)).toContain(
      "uses the local fake Graph, which only the dev profile may.",
    );
  });

  it("refuses Teams meetings with no Microsoft account a person could connect to prove they may link one (service E-1)", async () => {
    const dev = await readDev();
    const file = (over: Record<string, unknown>) => ({
      ...dev,
      adapters: { ...dev.adapters, meeting_platforms: ["teams"], ...over },
    });
    const parse = (over: Record<string, unknown>) => () =>
      parseProfileFile(JSON.stringify(file(over)), "dev.json");
    expect(parse({ context_sources: ["fixture"], context_search: [] })).toThrow(
      "links Teams meetings, which needs a Microsoft account connected",
    );
    expect(parse({ context_sources: ["teams"], context_search: [] })).not.toThrow();
    expect(parse({ context_sources: [], context_search: ["microsoft"] })).not.toThrow();
    expect(parse({ meeting_platforms: [], context_sources: [], context_search: [] })).not.toThrow();
  });

  /** The problems a SaaS profile built from dev's answers, its adapters as `over` sets them. */
  const saasProblems = async (adapters: Record<string, unknown>) =>
    problemsOf(await asShape("saas", { adapters }));

  it("refuses the context fixture outside the dev shape", async () => {
    expect(await saasProblems({ context_sources: ["fixture"] })).toContain(
      "names fixture, which only the dev shape serves.",
    );
    expect(await saasProblems({})).toBe("");
  });

  it("reports every context problem a profile has, not only the first", async () => {
    const both = await saasProblems({ context_sources: ["fixture"], meeting_platforms: ["teams"] });
    expect(both).toContain("names fixture, which only the dev shape serves.");
    expect(both).toContain("links Teams meetings, which needs a Microsoft account connected");
  });
});

describe("profile loader", () => {
  it("builds Teams as a tab when the profile says so: nothing inbound, single sign-on, and a package with no bot (ADR 0014)", async () => {
    const dir = await tempDir("ofrecord-profiles-");
    const dev = await readDev();
    dev.chat.teams = { cloud: "local", surface: "tab" };
    await writeFile(join(dir, "dev.json"), JSON.stringify(dev));
    const dataDir = await tempDir("ofrecord-profile-");
    const profile = await loadProfile({
      name: "dev",
      env: { OFRECORD_DATA_DIR: dataDir },
      profilesDir: dir,
    });
    const teams = profile.ports.chat?.teams;
    expect(teams?.inbound).toBe(false);
    expect(teams?.tab).toBeDefined();
    expect(profile.teamsApp).toMatchObject({ surface: "tab" });
    await expect(teams?.receive({ headers: {}, body: "{}" })).rejects.toSatisfy((e) =>
      isPortError(e, "invalid_token"),
    );
  });

  it("builds SES in its region from its secret, reading only signed reports, and refuses without them", async () => {
    const dir = await tempDir("ofrecord-profiles-");
    const dev = await readDev();
    dev.adapters.email_out = "ses";
    await writeFile(join(dir, "dev.json"), JSON.stringify(dev));
    const dataDir = await tempDir("ofrecord-profile-");
    const ses = {
      SES_REGION: "us-gov-west-1",
      SES_TOPIC_ARN: "arn:aws-us-gov:sns:us-gov-west-1:123456789012:ofrecord-email",
      OFRECORD_SECRET_SES_CREDENTIALS: "AKIDEXAMPLE:secret\n",
    };
    const profile = await loadProfile({
      name: "dev",
      env: { OFRECORD_DATA_DIR: dataDir, ...ses },
      profilesDir: dir,
    });
    const unsigned = new Request("https://app.test/hooks/email", {
      method: "POST",
      body: JSON.stringify({
        Type: "Notification",
        MessageId: "m",
        TopicArn: ses.SES_TOPIC_ARN,
        Message: "{}",
        Timestamp: "2026-10-11T00:00:00Z",
        SignatureVersion: "2",
        Signature: "AAAA",
        SigningCertURL: "https://evil.test/cert.pem",
      }),
    });
    await expect(profile.ports.email.deliveryReports?.read(unsigned)).rejects.toSatisfy((e) =>
      isPortError(e, "unauthorized"),
    );
    await expect(
      loadProfile({ name: "dev", env: { OFRECORD_DATA_DIR: dataDir }, profilesDir: dir }),
    ).rejects.toThrow("The ses adapter needs SES_REGION and SES_TOPIC_ARN.");
    const { OFRECORD_SECRET_SES_CREDENTIALS: _key, ...keyless } = ses;
    await expect(
      loadProfile({
        name: "dev",
        env: {
          OFRECORD_DATA_DIR: dataDir,
          ...keyless,
          AWS_CONTAINER_CREDENTIALS_FULL_URI: "http://127.0.0.1:9/credentials",
        },
        profilesDir: dir,
      }),
    ).rejects.toThrow(
      "The ses adapter has no ses-credentials secret and could not read the container's or instance's role.",
    );
    // Without the secret, the role is read from the container endpoint, and read again before it ends.
    const endpoint = createServer((_req, res) => {
      res.setHeader("content-type", "application/json");
      res.end(
        JSON.stringify({
          AccessKeyId: "ASIAROLE",
          SecretAccessKey: "s",
          Token: "t",
          Expiration: new Date(Date.now() + 3_600_000).toISOString(),
        }),
      );
    });
    await new Promise<void>((done) => endpoint.listen(0, "127.0.0.1", done));
    onTestFinished(() => {
      endpoint.close();
    });
    const { port } = endpoint.address() as AddressInfo;
    const roled = await loadProfile({
      name: "dev",
      env: {
        OFRECORD_DATA_DIR: dataDir,
        ...keyless,
        AWS_CONTAINER_CREDENTIALS_FULL_URI: `http://127.0.0.1:${port}/credentials`,
      },
      profilesDir: dir,
    });
    expect(roled.ports.email.deliveryReports).toBeDefined();
    // Temporary credentials in the secret would end and never be read again.
    await expect(
      loadProfile({
        name: "dev",
        env: {
          OFRECORD_DATA_DIR: dataDir,
          ...keyless,
          OFRECORD_SECRET_SES_CREDENTIALS: "ASIATEMP:secret:session",
        },
        profilesDir: dir,
      }),
    ).rejects.toThrow("The secret ses-credentials holds temporary credentials");
  });

  it("loads the dev profile and builds every port", async () => {
    const dataDir = await tempDir("ofrecord-profile-");
    const documentsDir = await tempDir("ofrecord-documents-");
    await writeFile(join(documentsDir, "quote.txt"), "Six laptops.");
    const profile = await loadProfile({
      name: "dev",
      env: { OFRECORD_DATA_DIR: dataDir, OFRECORD_DOCUMENTS_DIR: documentsDir },
    });
    expect(profile.name).toBe("dev");
    expect(profile.ports.model?.describe().adapter).toBe("fixture");
    expect(profile.ports.meetingPlatforms?.teams?.describe()).toEqual({
      platform: "teams",
      cloud: "local",
      summaryProduct: "Microsoft 365 Copilot",
      homeTenant: "00000000-0000-4000-8000-0000000000bb",
    });
    // No key in dev: the committed replies serve text completion (ADR 0009, section 2).
    expect(profile.ports.text?.describe().adapter).toBe("fixture");
    expect(profile.ports.transcription?.describe().adapter).toBe("fixture");
    expect(profile.ports.transcripts?.("teams").describe().model.name).toBe("teams");
    expect(Object.keys(profile.ports.documentSources)).toEqual(["local"]);
    expect(profile.ports.documentSources.local?.provider).toBe("local");
    expect(profile.ports.chat?.teams?.platform).toBe("teams");
    expect(profile.ports.chat?.slack?.platform).toBe("slack");
    expect(profile.publicUrl).toBe("http://localhost:3000");
    expect(await profile.ports.kms.getSecret("oidc-client-secret")).toBe(
      "ofrecord-dev-client-secret",
    );
    const listing = await profile.ports.documentSources.local?.list({ account: "local" });
    expect(listing?.items.map((i) => i.id)).toEqual(["quote.txt"]);
    const text = await profile.ports.documentProcessing.extractText({
      body: new Blob(["Six laptops."]).stream(),
      contentType: "text/plain",
    });
    expect(text).toEqual({ text: "Six laptops." });
    const filings = await profile.ports.auditFilings?.lookup({
      uei: "DEMO0000FH01",
      since: "2025-01-01",
    });
    // The dev file names the sample's UEIs with no filings; the demo renders its own.
    expect(filings).toEqual([]);
  });

  it("prefers environment secrets and settings over the dev defaults", async () => {
    const dataDir = await tempDir("ofrecord-profile-");
    const profile = await loadProfile({
      name: "dev",
      env: {
        OFRECORD_DATA_DIR: dataDir,
        OFRECORD_PUBLIC_URL: "http://localhost:3100",
        OFRECORD_SECRET_OIDC_CLIENT_SECRET: "from-env",
      },
    });
    expect(await profile.ports.kms.getSecret("oidc-client-secret")).toBe("from-env");
    const upload = await profile.ports.storage.signedUploadUrl({
      key: "o/f",
      contentType: "text/plain",
      maxSizeBytes: 1,
      ttlSeconds: 1,
    });
    expect(upload.url.startsWith("http://localhost:3100/storage/o/f?")).toBe(true);
  });

  it("reads Teams meetings and Outlook calendars in the profile's Teams cloud, the fake in dev alone, and Google calendars outside a boundary (wave 6, slice C)", async () => {
    const problems = async (shape: string, over: ShapeOver) =>
      problemsOf(await asShape(shape, over));
    expect(await problems("saas", { adapters: { meeting_platforms: ["teams"] } })).toContain(
      "selects Teams meetings but names no cloud",
    );
    expect(
      await problems("saas", {
        adapters: {
          meeting_platforms: ["teams"],
          calendars: ["microsoft", "google"],
          context_sources: ["outlook"],
        },
        meeting_platforms: { teams: { cloud: "commercial" } },
      }),
    ).toBe("");
    expect(
      await problems("federal-civilian", {
        adapters: { meeting_platforms: ["teams"], calendars: ["google"] },
        meeting_platforms: { teams: { cloud: "gcc-high" } },
      }),
    ).toContain("calls no public Google service");
    expect(
      await problems("il5", {
        adapters: { meeting_platforms: ["teams"] },
        meeting_platforms: { teams: { cloud: "local" } },
      }),
    ).toContain("uses the local fake Teams");
  });

  it("lets External Participants act by link in each shape as its default says, or as the file sets (2)", async () => {
    const links = async (shape: string, identity_external?: string) =>
      participantLinks(
        parseProfileFile(
          JSON.stringify(await asShape(shape, { adapters: { identity_external } })),
          `${shape}.json`,
        ),
      );
    const shown = [];
    for (const shape of Object.keys(shapes)) shown.push([shape, await links(shape)]);
    expect(shown).toEqual([
      ["dev", true],
      ["saas", true],
      ["state-local", true],
      ["federal-civilian", false],
      ["il5", false],
    ]);
    expect(await links("federal-civilian", "magic-link")).toBe(true);
    expect(await links("saas", "none")).toBe(false);
  });

  it("draws Teams and Slack cards where the profile names, the local fakes in dev alone, and in a boundary only where the agency authorized the inbound path (ADR 0014)", async () => {
    const base = await asShape("dev");
    const chat =
      (shape: string, places: object, adapters: string[] = Object.keys(places)) =>
      () =>
        parseProfileFile(
          JSON.stringify({
            ...base,
            profile: shape,
            shape,
            adapters: { ...base.adapters, chat: adapters },
            chat: places,
          }),
          `${shape}.json`,
        );
    expect(chat("saas", { teams: { cloud: "gcc" }, slack: { host: "slack.com" } })().chat).toEqual({
      teams: { cloud: "gcc", inbound_authorized: false },
      slack: { host: "slack.com", inbound_authorized: false },
    });
    expect(chat("saas", { teams: { cloud: "local" } })).toThrow(
      "uses the local fake Teams, which only the dev profile may",
    );
    expect(chat("saas", { slack: { host: "local" } })).toThrow(
      "uses the local fake Slack, which only the dev profile may",
    );
    expect(chat("saas", {}, ["teams"])).toThrow("selects teams but names where Teams is");
    expect(chat("saas", { teams: { cloud: "commercial" } }, [])).toThrow(
      "says where teams is but does not select it",
    );
    expect(chat("saas", { slack: { host: "slack.com" } }, ["slack", "slack"])).toThrow(
      "names a chat platform twice",
    );
    // A boundary Teams cannot reach gets OfRecord as a tab, never a bot it did not authorize.
    for (const shape of ["state-local", "federal-civilian", "il5"] as const) {
      const tab = chat(shape, { teams: { cloud: "gcc-high" } })();
      expect(teamsSurface(shape, tab.chat.teams ?? { inbound_authorized: false })).toBe("tab");
      expect(chat(shape, { teams: { cloud: "gcc-high", surface: "bot" } })).toThrow(
        "needs inbound_authorized",
      );
      const bot = chat(shape, { teams: { cloud: "dod", inbound_authorized: true } })();
      expect(teamsSurface(shape, bot.chat.teams ?? { inbound_authorized: false })).toBe("bot");
    }
    expect(teamsSurface("saas", { inbound_authorized: false })).toBe("bot");
    // GovSlack is FedRAMP High and Impact Level 4: a federal boundary uses it, an IL5 one has no Slack.
    const govSlack = { slack: { host: "slack-gov.com", inbound_authorized: true } };
    expect(chat("federal-civilian", govSlack)().chat.slack?.host).toBe("slack-gov.com");
    expect(
      chat("federal-civilian", { slack: { host: "slack.com", inbound_authorized: true } }),
    ).toThrow("which uses GovSlack, slack-gov.com");
    expect(chat("il5", govSlack)).toThrow("GovSlack is authorized to Impact Level 4");
    expect(chat("state-local", { slack: { host: "slack.com" } })).toThrow(
      "Slack reaches OfRecord over the public internet, so it needs inbound_authorized",
    );
  });

  it("refuses to start with no profile named, saying how to name one (owner, 2026-10-28; C-1)", async () => {
    for (const OFRECORD_PROFILE of [undefined, ""])
      await expect(loadProfile({ env: { OFRECORD_PROFILE } })).rejects.toThrow(NO_PROFILE);
  });

  it("lets only the dev profile write development data (C-9)", () => {
    expect(() => requireDevProfile({ name: "dev" })).not.toThrow();
    expect(() => requireDevProfile({ name: "pilot" })).toThrow(
      "This command writes development data, so it runs under the dev profile only, and OFRECORD_PROFILE names pilot.",
    );
  });

  it("refuses an unknown profile name", async () => {
    await expect(loadProfile({ name: "nope", env: {} })).rejects.toThrow(
      /Unknown deployment profile nope/,
    );
  });

  it("refuses a file naming an adapter the specification does not list", async () => {
    const dir = await tempDir("ofrecord-profiles-");
    await writeFile(
      join(dir, "bad.json"),
      JSON.stringify({
        profile: "bad",
        shape: "state-local",
        organization_mode: "single-tree",
        adapters: {
          identity: "oidc",
          identity_external: "magic-link",
          email_out: "sendgrid",
          email_in: "none",
          storage: "local",
          kms: "local",
          document_sources: [],
          document_processing: "local",
          pdf_renderer: "chromium",
          model_text: "none",
          model_decisions: "none",
          logs: "stdout",
        },
        defaults: {
          require_sign_in_for_decisions: true,
          mcp_tier4_enabled: false,
        },
      }),
    );
    await expect(loadProfile({ name: "bad", env: {}, profilesDir: dir })).rejects.toThrow(
      /adapters\.email_out/,
    );
    await writeFile(join(dir, "broken.json"), "{ not json");
    await expect(loadProfile({ name: "broken", env: {}, profilesDir: dir })).rejects.toThrow(
      /not valid JSON/,
    );
  });

  it("refuses an adapter the specification lists but this build lacks, the example docs/deployment-profiles.md prints for nothing else (C-12)", async () => {
    const dir = await tempDir("ofrecord-profiles-");
    // The doc's own example, its first JSON block under "## Profile file", so the two never drift.
    const doc = await readFile(join(repoRoot, "docs/deployment-profiles.md"), "utf8");
    const example = /## Profile file[\s\S]*?```json\n([\s\S]*?)\n```/.exec(doc)?.[1] ?? "";
    expect(JSON.parse(example).profile).toBe("federal-civilian");
    await writeFile(join(dir, "federal-civilian.json"), example);
    const boundary = {
      DATABASE_URL: "postgres://ofrecord@db.agency.gov/ofrecord",
      OFRECORD_PUBLIC_URL: "https://reviews.agency.gov",
      OFRECORD_ORGANIZATION: "agency",
      OFRECORD_DATA_DIR: "/var/lib/ofrecord",
      OFRECORD_DOCUMENTS_DIR: "/var/lib/ofrecord/documents",
      OIDC_ISSUER: "https://idp.agency.gov/realms/reviews",
      OIDC_CLIENT_ID: "ofrecord",
      MAILPIT_URL: "https://unused.example",
      EMAIL_FROM: "no-reply@agency.gov",
    };
    await expect(
      loadProfile({ name: join(dir, "federal-civilian.json"), env: boundary }),
    ).rejects.toThrow(/Adapter cloud-kms for kms is not included in this build/);
    // A single tree names its one Organization.
    const { OFRECORD_ORGANIZATION: _o, ...unnamed } = boundary;
    await expect(
      loadProfile({ name: join(dir, "federal-civilian.json"), env: unnamed }),
    ).rejects.toThrow(/OFRECORD_ORGANIZATION/);
    // Plain HTTP to the identity provider is the dev profile's alone.
    const plain = { ...boundary, OIDC_ISSUER: "http://idp.agency.gov/realms/reviews" };
    await expect(
      loadProfile({ name: join(dir, "federal-civilian.json"), env: plain }),
    ).rejects.toThrow(/OIDC_ISSUER must be https outside dev/);
    // Without its settings a non-dev profile refuses before any adapter is built.
    await expect(
      loadProfile({ name: join(dir, "federal-civilian.json"), env: {} }),
    ).rejects.toThrow(/OIDC_ISSUER/);
  });

  it("refuses Extend for document processing until a build includes it", async () => {
    const dir = await tempDir("ofrecord-profiles-");
    const dev = await readDev();
    const dataDir = await tempDir("ofrecord-profile-");
    await writeFile(
      join(dir, "dev.json"),
      JSON.stringify({ ...dev, adapters: { ...dev.adapters, document_processing: "extend" } }),
    );
    await expect(
      loadProfile({ name: "dev", env: { OFRECORD_DATA_DIR: dataDir }, profilesDir: dir }),
    ).rejects.toThrow(/Adapter extend for document_processing is not included in this build/);
    await writeFile(
      join(dir, "dev.json"),
      JSON.stringify({ ...dev, adapters: { ...dev.adapters, document_processing: "tika" } }),
    );
    await expect(
      loadProfile({ name: "dev", env: { OFRECORD_DATA_DIR: dataDir }, profilesDir: dir }),
    ).rejects.toThrow(/adapters\.document_processing/);
  });

  it("withholds the dev secrets from every other profile", async () => {
    const dir = await tempDir("ofrecord-profiles-");
    await writeFile(
      join(dir, "staging.json"),
      JSON.stringify(await asShape("saas", { profile: "staging" })),
    );
    const dataDir = await tempDir("ofrecord-profile-");
    const staging = {
      DATABASE_URL: "postgres://ofrecord@db.example/ofrecord",
      OFRECORD_PUBLIC_URL: "https://reviews.example",
      OFRECORD_DATA_DIR: dataDir,
      OFRECORD_DOCUMENTS_DIR: dataDir,
      OIDC_ISSUER: "https://idp.example/realms/reviews",
      OIDC_CLIENT_ID: "ofrecord",
      MAILPIT_URL: "https://mail.example",
      EMAIL_FROM: "no-reply@reviews.example",
    };
    // A SaaS profile offering sign-up must say how many entries its proxies append (wave 7, S1).
    await expect(loadProfile({ name: "staging", env: staging, profilesDir: dir })).rejects.toThrow(
      /needs OFRECORD_PROXY_HOPS/,
    );
    await expect(
      loadProfile({
        name: "staging",
        env: { ...staging, OFRECORD_PROXY_HOPS: "2" },
        profilesDir: dir,
      }),
    ).rejects.toThrow(/oidc-client-secret/);
  });

  it("runs the PDF renderer sandboxed unless the profile turns the sandbox off, and says so at startup", async () => {
    const dir = await tempDir("ofrecord-profiles-");
    const dev = await readDev();
    const dataDir = await tempDir("ofrecord-profile-");
    const log = vi.spyOn(console, "log").mockImplementation(() => undefined);
    onTestFinished(() => log.mockRestore());
    const said = /without its OS sandbox/;
    await loadProfile({ name: "dev", env: { OFRECORD_DATA_DIR: dataDir } });
    expect(log.mock.calls.flat().some((m) => said.test(String(m)))).toBe(false);
    await writeFile(
      join(dir, "dev.json"),
      JSON.stringify({ ...dev, pdf_renderer: { sandbox: false } }),
    );
    await loadProfile({ name: "dev", env: { OFRECORD_DATA_DIR: dataDir }, profilesDir: dir });
    expect(log).toHaveBeenCalledWith(expect.stringMatching(said));
  });

  it("builds the Chromium PDF renderer without starting it, at the path the environment names", async () => {
    const dir = await tempDir("ofrecord-profiles-");
    const dev = await readDev();
    expect(dev.adapters.pdf_renderer).toBe("chromium");
    const dataDir = await tempDir("ofrecord-profile-");
    // Loading starts no browser; the first render does, and a path with none answers unavailable.
    const profile = await loadProfile({
      name: "dev",
      env: { OFRECORD_DATA_DIR: dataDir, CHROMIUM_PATH: "/nonexistent/chrome-headless-shell" },
    });
    await expect(
      profile.ports.pdfRenderer.render("<p>x</p>", { format: "Letter" }),
    ).rejects.toSatisfy((e) => isPortError(e, "unavailable"));
    await profile.ports.pdfRenderer.close();
    await writeFile(
      join(dir, "dev.json"),
      JSON.stringify({ ...dev, adapters: { ...dev.adapters, pdf_renderer: "wkhtmltopdf" } }),
    );
    await expect(
      loadProfile({ name: "dev", env: { OFRECORD_DATA_DIR: dataDir }, profilesDir: dir }),
    ).rejects.toThrow(/adapters\.pdf_renderer/);
    const { pdf_renderer: _p, ...withoutRenderer } = dev.adapters;
    await writeFile(join(dir, "dev.json"), JSON.stringify({ ...dev, adapters: withoutRenderer }));
    await expect(
      loadProfile({ name: "dev", env: { OFRECORD_DATA_DIR: dataDir }, profilesDir: dir }),
    ).rejects.toThrow(/adapters\.pdf_renderer/);
  });

  it("refuses settings that are not valid", async () => {
    await expect(loadProfile({ name: "dev", env: { OIDC_ISSUER: "not a url" } })).rejects.toThrow(
      /OIDC_ISSUER/,
    );
    await expect(loadProfile({ name: "dev", env: { EMAIL_FROM: "Name <>" } })).rejects.toThrow(
      /EMAIL_FROM/,
    );
  });

  it("refuses a profile whose name and file name differ", async () => {
    const dir = await tempDir("ofrecord-profiles-");
    const text = JSON.stringify(await readDev());
    await writeFile(join(dir, "other.json"), text);
    await expect(loadProfile({ name: "other", env: {}, profilesDir: dir })).rejects.toThrow(
      /names itself dev/,
    );
  });
});

describe("text completion per shape (ADR 0009, section 2)", () => {
  const textEntry = {
    adapter: "claude",
    host: "api.anthropic.com",
    model: "claude-opus-5-5",
    region: "us",
    credentials: "key",
  };
  const withText = async (shape: string, adapter: string, listed: unknown[] = []) => {
    const file = await asShape(shape, { adapters: { model_text: adapter } });
    return JSON.stringify({
      ...file,
      allowed_services: { ...file.allowed_services, model_text: listed },
    });
  };

  it("lets dev take the fixture or claude, SaaS claude alone, and a boundary only its own endpoint", async () => {
    const parsed = async (shape: string, adapter: string, listed: unknown[] = []) =>
      parseProfileFile(await withText(shape, adapter, listed), `${shape}.json`);
    await expect(parsed("saas", "fixture")).rejects.toThrow(/model_text/);
    await expect(parsed("saas", "claude")).rejects.toThrow(
      /selects claude but does not list where it may call/,
    );
    expect((await parsed("saas", "claude", [textEntry])).adapters.model_text).toBe("claude");
    for (const shape of ["state-local", "federal-civilian", "il5"]) {
      await expect(parsed(shape, "claude", [textEntry])).rejects.toThrow(/model_text/);
      // Its endpoint lists nothing for text completion; the builder answers for it.
      expect((await parsed(shape, "endpoint")).adapters.model_text).toBe("endpoint");
    }
  });

  it("serves the committed replies in dev when no Anthropic key is configured, and builds claude when one is", async () => {
    const dir = await tempDir("ofrecord-profiles-");
    await writeFile(join(dir, "dev.json"), await withText("dev", "claude", [textEntry]));
    const dataDir = await tempDir("ofrecord-profile-");
    const log = vi.spyOn(console, "log").mockImplementation(() => undefined);
    onTestFinished(() => log.mockRestore());
    const without = await loadProfile({
      name: "dev",
      env: { OFRECORD_DATA_DIR: dataDir },
      profilesDir: dir,
    });
    expect(without.ports.text?.describe().adapter).toBe("fixture");
    expect(log).toHaveBeenCalledWith(expect.stringMatching(/No Anthropic key is configured/));
    const keyed = await loadProfile({
      name: "dev",
      env: { OFRECORD_DATA_DIR: dataDir, OFRECORD_SECRET_ANTHROPIC_KEY: "fake-key-1" },
      profilesDir: dir,
    });
    // The adapter's version is its own to pin; the profile builds claude when a key is set.
    expect(keyed.ports.text?.describe()).toMatchObject({
      adapter: "claude",
      model: { name: "claude-opus-5-5" },
      maxInputCharacters: 600_000,
    });
  });

  it("refuses claude for text at a model the profile does not list", async () => {
    const dir = await tempDir("ofrecord-profiles-");
    const other = { ...textEntry, model: "claude-sonnet-5-5" };
    await writeFile(join(dir, "dev.json"), await withText("dev", "claude", [other]));
    await expect(
      loadProfile({
        name: "dev",
        env: { OFRECORD_DATA_DIR: await tempDir("ofrecord-profile-") },
        profilesDir: dir,
      }),
    ).rejects.toThrow(
      /does not list claude at api.anthropic.com with model claude-opus-5-5 in region us for text completion/,
    );
  });
});

describe("typed decisions per shape (A)", () => {
  const entries = {
    jev: { adapter: "jev", host: "api.typesafe.ai", model: "jev-1.13.0", region: "us" },
    claude: {
      adapter: "claude",
      host: "api.anthropic.com",
      model: "claude-haiku-5-5",
      region: "us",
      credentials: "key",
    },
    /** An agency's endpoint, the model it serves pinned (owner, 2026-10-30; C-5). */
    endpoint: {
      adapter: "endpoint",
      host: "models.example",
      model: { name: "agency-classifier", version: "2.4.0" },
      answer_types: ["yes_no", "choice"],
      reports_confidence: false,
      max_state_characters: 20000,
    },
  };
  /**
   * Dev's file as `profile` of `shape`, selecting `model` for typed decisions and listing it, and
   * no audit filings.
   */
  const file = async (profile: string, shape: string, model: string, defaults = {}) => {
    const spec = await asShape(shape, { profile, adapters: { model_decisions: model } });
    return {
      ...spec,
      defaults: { ...spec.defaults, ...defaults },
      allowed_services: { model_decisions: model in entries ? [entries[model as "jev"]] : [] },
    };
  };
  /** `spec` listing `listed` as its allowed services, as text. */
  const listing = (spec: object, ...listed: object[]) =>
    JSON.stringify({ ...spec, allowed_services: { model_decisions: listed } });
  const parse = async (shape: string, model: string, defaults = {}) =>
    parseProfileFile(JSON.stringify(await file(shape, shape, model, defaults)), `${shape}.json`);
  const customerShapes = ["state-local", "federal-civilian", "il5"];
  /** Every setting a profile other than dev must set, with its three secrets. */
  const settings = async () => {
    const dataDir = await tempDir("ofrecord-profile-");
    return {
      DATABASE_URL: "postgres://ofrecord@db.example/ofrecord",
      OFRECORD_PUBLIC_URL: "https://reviews.example",
      OFRECORD_DATA_DIR: dataDir,
      OFRECORD_DOCUMENTS_DIR: dataDir,
      OIDC_ISSUER: "https://idp.example/realms/reviews",
      OIDC_CLIENT_ID: "ofrecord",
      MAILPIT_URL: "https://mail.example",
      EMAIL_FROM: "no-reply@reviews.example",
      OFRECORD_SECRET_OIDC_CLIENT_SECRET: "s",
      OFRECORD_SECRET_STORAGE_SIGNING: "s",
      OFRECORD_SECRET_MAIL_REPORT_SIGNING: "s",
      // A SaaS profile offering sign-up names its proxies (S1); every other shape ignores it.
      OFRECORD_PROXY_HOPS: "2",
    };
  };
  const load = async (profile: string, spec: object, extra: Record<string, string> = {}) => {
    const dir = await tempDir("ofrecord-profiles-");
    await writeFile(join(dir, `${profile}.json`), JSON.stringify(spec));
    return loadProfile({
      name: profile,
      env: { ...(await settings()), ...extra },
      profilesDir: dir,
    });
  };

  it("refuses the fixture outside dev", async () => {
    for (const shape of ["saas", ...customerShapes])
      await expect(parse(shape, "fixture")).rejects.toThrow(
        new RegExp(`Profile ${shape} is a ${shape} profile, which allows .* for model_decisions`),
      );
  });

  it("refuses an endpoint in SaaS and accepts one where the customer runs the deployment, and in dev", async () => {
    await expect(parse("saas", "endpoint")).rejects.toThrow(
      /allows jev, claude, none for model_decisions/,
    );
    for (const shape of customerShapes)
      expect((await parse(shape, "endpoint")).adapters.model_decisions).toBe("endpoint");
    expect((await parse("dev", "endpoint")).adapters.model_decisions).toBe("endpoint");
    // The endpoint is listed with the model it serves, as jev and claude are (C-5).
    const unlisted = listing(await file("state-local", "state-local", "endpoint"));
    expect(() => parseProfileFile(unlisted, "state-local.json")).toThrow(
      "Profile state-local selects endpoint but does not list where it may call.",
    );
  });

  it("refuses jev and claude outside dev and SaaS", async () => {
    for (const model of ["jev", "claude"])
      for (const shape of customerShapes)
        await expect(parse(shape, model)).rejects.toThrow(/for model_decisions/);
  });

  /** Dev's own file selecting `model` and listing `listed`, loaded with `extra` settings. */
  const loadDev = async (model: string, extra: Record<string, string>, ...listed: object[]) => {
    const dir = await tempDir("ofrecord-profiles-");
    const spec = await file("dev", "dev", model);
    await writeFile(
      join(dir, "dev.json"),
      listed.length ? listing(spec, ...listed) : JSON.stringify(spec),
    );
    const dataDir = await tempDir("ofrecord-profile-");
    return loadProfile({
      name: "dev",
      env: { OFRECORD_DATA_DIR: dataDir, ...extra },
      profilesDir: dir,
    });
  };
  const secrets = { OFRECORD_SECRET_JEV_KEY: "j", OFRECORD_SECRET_ANTHROPIC_KEY: "a" };

  it("builds jev with jev-key and claude with anthropic-key in dev and SaaS, each describing its pinned model", async () => {
    const pinned = { jev: ["jev-1.13.0", "a1"], claude: ["claude-haiku-5-5", "a3"] };
    for (const [model, [name, version]] of Object.entries(pinned)) {
      const saas = await load("saas", await file("saas", "saas", model), secrets);
      const dev = await loadDev(model, secrets);
      for (const profile of [saas, dev])
        expect(profile.ports.model?.describe()).toMatchObject({
          adapter: model,
          model: { name, version },
          reportsConfidence: false,
        });
    }
  });

  it("refuses jev or claude when the adapter's host or model is not on the profile's list, before it reads a secret", async () => {
    for (const [model, entry] of Object.entries({ jev: entries.jev, claude: entries.claude })) {
      const spec = await file("saas", "saas", model);
      const { adapter, host, model: pinned, region } = entry;
      for (const listed of [
        { ...entry, host: `${host}.example` },
        { ...entry, model: "other-1" },
      ]) {
        const dir = await tempDir("ofrecord-profiles-");
        await writeFile(join(dir, "saas.json"), listing(spec, listed));
        await expect(
          loadProfile({ name: "saas", env: await settings(), profilesDir: dir }),
        ).rejects.toThrow(
          `Profile saas does not list ${adapter} at ${host} with model ${pinned} in region ${region}.`,
        );
      }
    }
  });

  it("refuses claude by federation without its settings, and either without its secret", async () => {
    const federated = { ...entries.claude, credentials: "federation" };
    await expect(loadDev("claude", secrets, federated)).rejects.toThrow(
      "The claude adapter's federation needs ANTHROPIC_FEDERATION_RULE_ID, ANTHROPIC_ORGANIZATION_ID, ANTHROPIC_SERVICE_ACCOUNT_ID, ANTHROPIC_WORKSPACE_ID, ANTHROPIC_IDENTITY_AUDIENCE.",
    );
    const some = { ANTHROPIC_FEDERATION_RULE_ID: "fdrl_01", ANTHROPIC_WORKSPACE_ID: "wrkspc_01" };
    await expect(loadDev("claude", some, federated)).rejects.toThrow(
      "The claude adapter's federation needs ANTHROPIC_ORGANIZATION_ID, ANTHROPIC_SERVICE_ACCOUNT_ID, ANTHROPIC_IDENTITY_AUDIENCE.",
    );
    for (const [model, secret] of Object.entries({ jev: "jev-key", claude: "anthropic-key" }))
      await expect(load("saas", await file("saas", "saas", model))).rejects.toThrow(
        `No secret named ${secret} is configured.`,
      );
  });

  it("sends each key trimmed of the whitespace around it as read", async () => {
    const sent = vi.spyOn(globalThis, "fetch").mockResolvedValue(new Response("", { status: 500 }));
    onTestFinished(() => void sent.mockRestore());
    const padded = { OFRECORD_SECRET_JEV_KEY: " j\n", OFRECORD_SECRET_ANTHROPIC_KEY: "a\n" };
    const scoped = { ...padded, ANTHROPIC_WORKSPACE_ID: "wrkspc_01" };
    for (const [model, settings] of [
      ["jev", padded],
      ["claude", scoped],
    ] as const) {
      const { ports } = await load("saas", await file("saas", "saas", model), settings);
      const question = { id: "q", question: "Is it signed?", type: "yes_no" as const };
      await ports.model
        ?.answer({ state: [], questions: [question], timeoutMs: 1000 })
        .catch(() => {});
    }
    // Read as the request's headers, whatever container the client passes them in.
    const headers = sent.mock.calls.map(([, init]) => new Headers(init?.headers));
    expect(headers.map((h) => h.get("authorization") ?? h.get("x-api-key"))).toEqual([
      "Bearer j",
      "a",
    ]);
    expect(headers.map((h) => h.get("anthropic-workspace-id"))).toEqual([null, "wrkspc_01"]);
  });

  it("builds claude for typed decisions and text when its token exchange fails at startup, each call refused with a port error until a token comes (C-5)", async () => {
    vi.spyOn(globalThis, "fetch").mockRejectedValue(new TypeError("fetch failed"));
    const logged = vi.spyOn(console, "error").mockImplementation(() => {});
    onTestFinished(() => void vi.restoreAllMocks());
    const federated = { ...entries.claude, credentials: "federation" };
    const every = {
      ANTHROPIC_FEDERATION_RULE_ID: "fdrl_01",
      ANTHROPIC_ORGANIZATION_ID: "org",
      ANTHROPIC_SERVICE_ACCOUNT_ID: "svac_01",
      ANTHROPIC_WORKSPACE_ID: "wrkspc_01",
      ANTHROPIC_IDENTITY_AUDIENCE: "https://api.anthropic.com",
    };
    const unreached = "The metadata server could not be reached.";
    const { model } = (await loadDev("claude", every, federated)).ports;
    expect(logged).toHaveBeenCalledWith(
      `No token yet for typed decisions: each call asks for one until it comes. ${unreached}`,
    );
    const asked = model?.answer({
      state: [{ id: "s1", source: "document_text", label: "Quote", text: "Acme.", cut: false }],
      questions: [{ id: "signed", question: "Is the quote signed?", type: "yes_no" }],
      timeoutMs: 2000,
    });
    await expect(asked).rejects.toThrow(unreached);
    await expect(asked?.catch((e) => isPortError(e, "provider_error"))).resolves.toBe(true);

    const dir = await tempDir("ofrecord-profiles-");
    const dev = await asShape("dev", { adapters: { model_text: "claude" } });
    const textEntry = { ...federated, model: "claude-opus-5-5" };
    const services = { ...dev.allowed_services, model_text: [textEntry] };
    await writeFile(join(dir, "dev.json"), JSON.stringify({ ...dev, allowed_services: services }));
    const { text } = (
      await loadProfile({
        name: "dev",
        env: { OFRECORD_DATA_DIR: await tempDir("ofrecord-profile-"), ...every },
        profilesDir: dir,
      })
    ).ports;
    const completed = text?.complete(contractConversation());
    await expect(completed).rejects.toThrow(unreached);
    await expect(completed?.catch((e) => isPortError(e, "provider_error"))).resolves.toBe(true);
  });

  it("refuses jev or claude selected without an allow-list entry", async () => {
    for (const model of ["jev", "claude"]) {
      const text = listing(await file("saas", "saas", model));
      expect(() => parseProfileFile(text, "saas.json")).toThrow(
        `Profile saas selects ${model} but does not list where it may call.`,
      );
    }
  });

  it("refuses an allow-list entry for an adapter its shape does not allow, or the profile does not select", async () => {
    const refused = async (shape: string, model: string, message: string) => {
      const spec = await file(shape, shape, model);
      const text = listing(spec, ...spec.allowed_services.model_decisions, entries.jev);
      expect(() => parseProfileFile(text, `${shape}.json`)).toThrow(`Profile ${shape} ${message}`);
    };
    for (const shape of customerShapes)
      await refused(shape, "none", `is a ${shape} profile, which may not list jev.`);
    await refused("dev", "fixture", "lists jev, which it does not select.");
    await refused("saas", "claude", "lists jev, which it does not select.");
  });

  it("accepts a claude entry with federation, and refuses one without credentials, credentials on a jev entry, and a host, model, or region out of form", async () => {
    const spec = await file("saas", "saas", "claude");
    const { credentials: _c, ...claude } = entries.claude;
    const federation = { ...claude, credentials: "federation" };
    const listed = parseProfileFile(listing(spec, federation), "saas.json").allowed_services;
    expect(listed.model_decisions).toEqual([federation]);
    // A list the file leaves out takes its own default (C-15).
    expect(listed.webhooks).toEqual([]);
    const jev = await file("saas", "saas", "jev");
    const bad: [object, object, string][] = [
      [spec, claude, ".credentials"],
      [jev, { ...entries.jev, credentials: "key" }, ""],
      [jev, { ...entries.jev, host: "https://api.typesafe.ai" }, ".host"],
      [jev, { ...entries.jev, host: "api.typesafe.ai:443" }, ".host"],
      [jev, { ...entries.jev, model: "Jev 1.13" }, ".model"],
      [jev, { ...entries.jev, region: "eu" }, ".region"],
    ];
    for (const [base, entry, field] of bad)
      expect(() => parseProfileFile(listing(base, entry), "saas.json"), field).toThrow(
        new RegExp(`→ at allowed_services\\.model_decisions\\[0\\]${field.replace(".", "\\.")}$`),
      );
  });

  it("names a timestamp authority only at the address it lists, in any shape, or none (wave 5)", async () => {
    const root = (await fakeTimestampAuthority()).root;
    for (const shape of ["saas", "federal-civilian"]) {
      const spec = await file(shape, shape, "none");
      const authority = {
        adapter: "rfc3161",
        url: "http://timestamp.agency.example/tsa",
        trust_anchors: pem("CERTIFICATE", root),
        revocation_hosts: ["ocsp.agency.example"],
      };
      const named = {
        ...spec,
        adapters: { ...spec.adapters, timestamps: "rfc3161" },
        allowed_services: { model_decisions: [], timestamps: [authority] },
      };
      const parsed = parseProfileFile(JSON.stringify(named), `${shape}.json`);
      expect(timestampAuthority(parsed)).toBe("http://timestamp.agency.example/tsa");
      expect(timestampAnchors(parsed)).toEqual([root]);
      expect(timestampRevocationHosts(parsed)).toEqual(["ocsp.agency.example"]);
      // A token is verified against the pinned certificate, so the profile must give one.
      for (const trust_anchors of [
        undefined,
        "",
        "-----BEGIN CERTIFICATE-----\nAAAA\n-----END CERTIFICATE-----\n",
      ]) {
        expect(() =>
          parseProfileFile(
            JSON.stringify({
              ...named,
              allowed_services: {
                model_decisions: [],
                timestamps: [{ ...authority, trust_anchors }],
              },
            }),
            `${shape}.json`,
          ),
        ).toThrow();
      }
      expect(() =>
        parseProfileFile(
          JSON.stringify({ ...named, allowed_services: { model_decisions: [] } }),
          `${shape}.json`,
        ),
      ).toThrow(`Profile ${shape} selects rfc3161 but does not list its authority.`);
      expect(() =>
        parseProfileFile(
          JSON.stringify({ ...named, adapters: { ...named.adapters, timestamps: "none" } }),
          `${shape}.json`,
        ),
      ).toThrow(`Profile ${shape} lists a timestamp authority it does not select.`);
    }
    expect(timestampAuthority(await parse("dev", "fixture"))).toBeUndefined();
  });

  it("allows a service only at the host, model, and region the profile lists", async () => {
    type Used = Parameters<typeof allowedModelService>[1];
    const jev = entries.jev as Used;
    const spec = await parse("dev", "jev");
    expect(allowedModelService(spec, jev)).toEqual(jev);
    const claude = entries.claude as Used;
    expect(allowedModelService(await parse("dev", "claude"), claude)).toEqual(claude);
    const misses: Used[] = [
      { ...jev, adapter: "claude" },
      { ...jev, host: "api.typesafe.ai.example" },
      { ...jev, model: "jev-1.14.0" },
      { ...jev, region: "eu" as "us" },
    ];
    for (const used of misses)
      expect(() => allowedModelService(spec, used)).toThrow(
        `Profile dev does not list ${used.adapter} at ${used.host} with model ${used.model} in region ${used.region}.`,
      );
  });

  it("gives each shape its check defaults when the file sets none", async () => {
    const expected = {
      saas: ["require", "profile"],
      "state-local": ["advise", "off"],
      "federal-civilian": ["require", "off"],
      il5: ["off", "off"],
    };
    for (const [shape, [ceiling, organization]] of Object.entries(expected)) {
      const { defaults } = await load(shape, await file(shape, shape, "none"));
      expect(defaults, shape).toMatchObject({
        checks_ceiling: ceiling,
        checks_timeout_ms: 2000,
        checks_sample_rate: 0.1,
        checks_organization_default: organization,
      });
    }
    const set = { checks_ceiling: "advise", checks_timeout_ms: 500, checks_sample_rate: 0.5 };
    const { defaults } = await load("saas", await file("saas", "saas", "none", set));
    expect(defaults).toMatchObject(set);
  });

  it("lets only the profile named dev be of shape dev, and dev of no other", async () => {
    await expect(load("staging", await file("staging", "dev", "none"))).rejects.toThrow(
      /Profile staging cannot be of shape dev/,
    );
    await expect(load("dev", await file("dev", "saas", "none"))).rejects.toThrow(
      /Profile dev cannot be of shape saas/,
    );
  });

  it("refuses an endpoint without its address, on plain HTTP outside dev, with a password, or without its key", async () => {
    const spec = await file("state-local", "state-local", "endpoint");
    const at = (MODEL_DECISIONS_URL: string) => load("state-local", spec, { MODEL_DECISIONS_URL });
    await expect(load("state-local", spec)).rejects.toThrow(/needs MODEL_DECISIONS_URL/);
    for (const url of ["http://models.example/decide", "https://user:pass@models.example/decide"])
      await expect(at(url)).rejects.toThrow(/MODEL_DECISIONS_URL must be https outside dev/);
    for (const url of ["https://models.example/decide", "HTTPS://models.example/decide"])
      await expect(at(url)).rejects.toThrow(/model-decisions-key/);
  });

  it("builds the endpoint from the description its listing pins, with no call at startup, at plain HTTP in dev only (C-5)", async () => {
    const fetched = vi.spyOn(globalThis, "fetch").mockRejectedValue(new TypeError("fetch failed"));
    onTestFinished(() => void vi.restoreAllMocks());
    const local = { ...entries.endpoint, host: "127.0.0.1" };
    const profile = await loadDev(
      "endpoint",
      {
        MODEL_DECISIONS_URL: "http://127.0.0.1:1/decide",
        OFRECORD_SECRET_MODEL_DECISIONS_KEY: "k",
      },
      local,
    );
    expect(fetched).not.toHaveBeenCalled();
    expect(profile.ports.model?.describe()).toEqual({
      adapter: "endpoint",
      model: local.model,
      answerTypes: local.answer_types,
      reportsConfidence: false,
      maxStateCharacters: 20000,
    });
    // Down, the endpoint fails the call that needs it, and nothing else.
    const asked = profile.ports.model?.answer({
      state: [{ id: "s1", source: "document_text", label: "Quote", text: "Acme.", cut: false }],
      questions: [{ id: "signed", question: "Is the quote signed?", type: "yes_no" }],
      timeoutMs: 2000,
    });
    await expect(asked?.catch((e) => isPortError(e, "provider_error"))).resolves.toBe(true);
    await expect(
      loadDev("endpoint", { MODEL_DECISIONS_URL: "http://other.example/decide" }, local),
    ).rejects.toThrow("Profile dev does not list endpoint at other.example for model_decisions.");
  });

  it("refuses a time limit or a sample rate out of range", async () => {
    for (const checks_timeout_ms of [50, 30_001, 1500.5])
      await expect(parse("saas", "none", { checks_timeout_ms })).rejects.toThrow(
        /checks_timeout_ms/,
      );
    for (const checks_sample_rate of [-0.1, 1.5])
      await expect(parse("saas", "none", { checks_sample_rate })).rejects.toThrow(
        /checks_sample_rate/,
      );
  });

  it("accepts none in dev, and a file ceiling above its shape's, which is then the profile's", async () => {
    expect((await parse("dev", "none")).adapters.model_decisions).toBe("none");
    const { defaults } = await load(
      "il5",
      await file("il5", "il5", "none", { checks_ceiling: "decide" }),
    );
    expect(defaults.checks_ceiling).toBe("decide");
  });

  it("a boundary profile selecting fac refuses to start", async () => {
    const fac = { adapter: "fac", host: "api.fac.gov" };
    for (const shape of customerShapes) {
      const spec = await file(shape, shape, "none");
      const selecting = { ...spec, adapters: { ...spec.adapters, audit_filings: "fac" } };
      await expect(
        load(shape, { ...selecting, allowed_services: { audit_filings: [fac] } }),
      ).rejects.toThrow(
        `Profile ${shape} is a ${shape} profile, which allows file, none for audit_filings.`,
      );
      await expect(
        load(shape, { ...spec, allowed_services: { audit_filings: [fac] } }),
      ).rejects.toThrow(`Profile ${shape} is a ${shape} profile, which may not list fac.`);
    }
  });

  it("a profile selecting file without the file refuses to start naming the variable, and none is the default", async () => {
    const none = await file("state-local", "state-local", "none");
    const spec = { ...none, adapters: { ...none.adapters, audit_filings: "file" } };
    const missing = join(await tempDir("ofrecord-audit-"), "absent.json");
    for (const extra of [{}, { OFRECORD_AUDIT_FILINGS_FILE: missing }])
      await expect(load("state-local", spec, extra)).rejects.toThrow(
        "The file adapter needs OFRECORD_AUDIT_FILINGS_FILE to name a file.",
      );
    const at = { OFRECORD_AUDIT_FILINGS_FILE: join(repoRoot, "dev/audit-filings.json") };
    expect((await load("state-local", spec, at)).ports.auditFilings).toBeDefined();
    const { audit_filings: _a, ...unselected } = spec.adapters;
    const left = await load("state-local", { ...spec, adapters: unselected });
    expect(left.ports.auditFilings).toBeUndefined();
  });

  it("refuses fac in SaaS unless the profile lists its host, and then as not in this build", async () => {
    const spec = await file("saas", "saas", "none");
    const selecting = { ...spec, adapters: { ...spec.adapters, audit_filings: "fac" } };
    const listing = (host: string) => ({
      ...selecting,
      allowed_services: { audit_filings: [{ adapter: "fac", host }] },
    });
    expect(() => parseProfileFile(JSON.stringify(selecting), "saas.json")).toThrow(
      "Profile saas selects fac but does not list where it may call.",
    );
    await expect(load("saas", listing("api.fac.gov.example"))).rejects.toThrow(
      "Profile saas does not list fac at api.fac.gov.",
    );
    await expect(load("saas", listing("https://api.fac.gov"))).rejects.toThrow(
      /allowed_services\.audit_filings\[0\]\.host/,
    );
    await expect(load("saas", listing("api.fac.gov"))).rejects.toThrow(
      "Adapter fac for audit_filings is not included in this build.",
    );
    await expect(
      load("saas", { ...listing("api.fac.gov"), adapters: spec.adapters }),
    ).rejects.toThrow("Profile saas lists fac, which it does not select.");
  });

  it("is the table docs/deployment-profiles.md prints", async () => {
    const doc = await readFile(join(repoRoot, "docs/deployment-profiles.md"), "utf8");
    // Its own section alone: the Agents per shape table after it is not a profile row.
    const section = /### Checks per shape \(A\)([\s\S]*?)\n##+ /.exec(doc)?.[1] ?? "";
    const ticked = (cell = "") => [...cell.matchAll(/`([^`]+)`/g)].map((m) => m[1]);
    const rows = section
      .split("\n")
      .filter((line) => /^\| [A-Z]/.test(line) && !line.startsWith("| Shape"))
      .map((line) => line.split(" | "));
    const printed = rows.map(([, shape, models, ceiling, organization]) => [
      ticked(shape)[0],
      {
        model_decisions: ticked(models),
        checks_ceiling: ticked(ceiling)[0],
        organization_default: ticked(organization)[0] ?? "profile",
      },
    ]);
    const checks = Object.entries(shapes).map(([shape, rule]) => [
      shape,
      {
        model_decisions: rule.model_decisions,
        checks_ceiling: rule.checks_ceiling,
        organization_default: rule.organization_default,
      },
    ]);
    expect(Object.fromEntries(printed)).toEqual(Object.fromEntries(checks));
  });

  it("sends webhooks to public hosts in SaaS, to listed hosts alone in a boundary, and to local receivers in dev (ADR 0014)", async () => {
    const saas = parseProfileFile(JSON.stringify(await file("saas", "saas", "none")), "saas.json");
    expect(webhookDestinations(saas)).toEqual({
      hosts: null,
      private_addresses: false,
      http: false,
    });
    const boundary = await file("federal-civilian", "federal-civilian", "none");
    const listed = {
      ...boundary,
      allowed_services: {
        ...boundary.allowed_services,
        webhooks: [{ host: "flows.agency.gov", purpose: "The agency's Power Automate flows." }],
      },
    };
    expect(
      webhookDestinations(parseProfileFile(JSON.stringify(listed), "federal-civilian.json")),
    ).toEqual({ hosts: ["flows.agency.gov"], private_addresses: true, http: false });
    expect(
      webhookDestinations(parseProfileFile(JSON.stringify(boundary), "federal-civilian.json")),
    ).toEqual({ hosts: [], private_addresses: true, http: false });
  });

  it("serves MCP by the table docs/deployment-profiles.md prints, off in every boundary shape", async () => {
    const printed = (await shapeTable("MCP per shape (wave 5)")).map(([shape, on]) => [
      shape,
      on === "on",
    ]);
    const served = Object.entries(shapes).map(([shape, { mcp }]) => [shape, mcp]);
    expect(Object.fromEntries(printed)).toEqual(Object.fromEntries(served));
  });

  it("offers sign-up by the table docs/deployment-profiles.md prints (C-2)", async () => {
    const printed = (await shapeTable("Self-serve sign-up per shape (wave 7)")).map(
      ([shape, offered = ""]) => [shape, offered.startsWith("offered")],
    );
    const offered = Object.entries(shapes).map(([shape, rule]) => [shape, rule.sign_up]);
    expect(Object.fromEntries(printed)).toEqual(Object.fromEntries(offered));
  });

  it("sends webhooks by the table docs/deployment-profiles.md prints (C-2)", async () => {
    const printed = (await shapeTable("Webhooks per shape (wave 5)")).map(
      ([shape, destinations = "", scheme = "", addresses = ""]) => [
        shape,
        {
          listed: destinations.includes("allowed_services.webhooks"),
          http: scheme.startsWith("http or"),
          private_addresses: addresses.startsWith("allowed"),
        },
      ],
    );
    const kinds = {
      local: { listed: false, http: true, private_addresses: true },
      public: { listed: false, http: false, private_addresses: false },
      listed: { listed: true, http: false, private_addresses: true },
    };
    const sent = Object.entries(shapes).map(([shape, rule]) => [shape, kinds[rule.webhooks]]);
    expect(Object.fromEntries(printed)).toEqual(Object.fromEntries(sent));
  });
  it("selects transcription by shape, and only at the host it lists (wave 6, ADR 0009, section 4)", async () => {
    const google = {
      adapter: "google-stt",
      host: "us-speech.googleapis.com",
      model: "chirp_3",
      region: "us",
    };
    const speech = async (shape: string, transcription: string, listed: object[] = []) => {
      const spec = await file(shape, shape, "none");
      return JSON.stringify({
        ...spec,
        adapters: { ...spec.adapters, transcription },
        allowed_services: { ...spec.allowed_services, transcription: listed },
      });
    };
    const refusal = async (shape: string, transcription: string, listed: object[] = []) => {
      const text = await speech(shape, transcription, listed);
      try {
        parseProfileFile(text, `${shape}.json`);
        return "";
      } catch (error) {
        return (error as Error).message;
      }
    };
    expect(await refusal("saas", "fixture")).toContain(
      "which allows google-stt, device, none for transcription",
    );
    expect(await refusal("saas", "google-stt")).toContain(
      "selects google-stt but does not list where it may call",
    );
    expect(await refusal("saas", "device", [google])).toContain(
      "lists google-stt, which it does not select",
    );
    expect(await refusal("federal-civilian", "endpoint")).toContain(
      "selects endpoint but does not list",
    );
    expect(await refusal("saas", "google-stt", [google])).toBe("");
    expect(await refusal("il5", "device")).toBe("");
    // Listed at another model or region, Speech-to-Text is refused before any token is asked for.
    const other = { ...google, model: "chirp_2" };
    await expect(
      load("saas", JSON.parse(await speech("saas", "google-stt", [other]))),
    ).rejects.toThrow("Profile saas does not list google-stt at us-speech.googleapis.com.");
  });

  it("builds Speech-to-Text with no token at startup, its first write refused with a port error until one comes (C-5), and an endpoint needs its wss address and listed host", async () => {
    const google = {
      adapter: "google-stt",
      host: "us-speech.googleapis.com",
      model: "chirp_3",
      region: "us",
    };
    const saas = await file("saas", "saas", "none");
    vi.spyOn(globalThis, "fetch").mockRejectedValue(new TypeError("fetch failed"));
    const logged = vi.spyOn(console, "error").mockImplementation(() => {});
    onTestFinished(() => void vi.restoreAllMocks());
    const { transcription } = (
      await load(
        "saas",
        {
          ...saas,
          adapters: { ...saas.adapters, transcription: "google-stt" },
          allowed_services: { ...saas.allowed_services, transcription: [google] },
        },
        { GOOGLE_STT_PROJECT: "ofrecord-saas" },
      )
    ).ports;
    const unreached = "The metadata server could not be reached.";
    expect(logged).toHaveBeenCalledWith(
      `No token yet for capture: each session asks for one until it comes. ${unreached}`,
    );
    const session = transcription?.open({ language: "en-US" });
    const written = session?.write({ kind: "audio", channel: 0, pcm: new Uint8Array(32) });
    await expect(written).rejects.toThrow(unreached);
    await expect(written?.catch((e) => isPortError(e, "provider_error"))).resolves.toBe(true);
    session?.abort();
    const boundary = await file("federal-civilian", "federal-civilian", "none");
    const endpoint = {
      ...boundary,
      adapters: { ...boundary.adapters, transcription: "endpoint" },
      allowed_services: {
        ...boundary.allowed_services,
        transcription: [
          {
            adapter: "endpoint",
            host: "speech.agency.gov",
            model: { name: "agency-asr", version: "3.1" },
          },
        ],
      },
    };
    await expect(load("federal-civilian", endpoint)).rejects.toThrow("needs SPEECH_ENDPOINT_URL");
    await expect(
      load("federal-civilian", endpoint, { SPEECH_ENDPOINT_URL: "ws://speech.agency.gov/v1" }),
    ).rejects.toThrow("SPEECH_ENDPOINT_URL must be https outside dev");
    await expect(
      load("federal-civilian", endpoint, { SPEECH_ENDPOINT_URL: "wss://other.agency.gov/v1" }),
    ).rejects.toThrow("does not list endpoint at other.agency.gov");
  });
});
