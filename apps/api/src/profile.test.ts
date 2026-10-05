import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createDb } from "@ofrecord/db";
import { isPortError } from "@ofrecord/ports";
import { describe, expect, it, onTestFinished } from "vitest";
import { createApp } from "./app.ts";
import { parseEmailAddress, parseEnv, repoRoot } from "./env.ts";
import { loadProfile } from "./profile.ts";

const env = { OFRECORD_DATA_DIR: "" };

/** A directory removed when the test ends. */
async function tempDir(prefix: string) {
  const dir = await mkdtemp(join(tmpdir(), prefix));
  onTestFinished(() => rm(dir, { recursive: true, force: true }));
  return dir;
}

describe("profile loader", () => {
  it("loads the dev profile and builds every port", async () => {
    const dataDir = await tempDir("ofrecord-profile-");
    const documentsDir = await tempDir("ofrecord-documents-");
    await writeFile(join(documentsDir, "quote.txt"), "Six laptops.");
    const profile = await loadProfile({
      name: "dev",
      env: { ...env, OFRECORD_DATA_DIR: dataDir, OFRECORD_DOCUMENTS_DIR: documentsDir },
    });
    expect(profile.name).toBe("dev");
    expect(profile.defaults).toEqual({
      require_sign_in_for_decisions: false,
      mcp_tier4_enabled: true,
    });
    expect(Object.keys(profile.ports).sort()).toEqual([
      "clock",
      "documentProcessing",
      "documentSources",
      "email",
      "identity",
      "kms",
      "pdfRenderer",
      "storage",
    ]);
    expect(Object.keys(profile.ports.documentSources)).toEqual(["local"]);
    expect(profile.ports.documentSources.local?.provider).toBe("local");
    expect(profile.http.map((s) => s.path)).toEqual(["/storage"]);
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

  it("refuses an unknown profile name", async () => {
    await expect(loadProfile({ name: "nope", env })).rejects.toThrow(
      /Unknown deployment profile nope/,
    );
  });

  it("refuses a file naming an adapter the specification does not list", async () => {
    const dir = await tempDir("ofrecord-profiles-");
    await writeFile(
      join(dir, "bad.json"),
      JSON.stringify({
        profile: "bad",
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
          model_gateway: "none",
          logs: "stdout",
        },
        defaults: {
          require_sign_in_for_decisions: true,
          mcp_tier4_enabled: false,
        },
      }),
    );
    await expect(loadProfile({ name: "bad", env, profilesDir: dir })).rejects.toThrow(
      /adapters\.email_out/,
    );
    await writeFile(join(dir, "broken.json"), "{ not json");
    await expect(loadProfile({ name: "broken", env, profilesDir: dir })).rejects.toThrow(
      /not valid JSON/,
    );
  });

  it("refuses an adapter the specification lists but this build lacks", async () => {
    const dir = await tempDir("ofrecord-profiles-");
    await writeFile(
      join(dir, "federal-civilian.json"),
      JSON.stringify({
        profile: "federal-civilian",
        organization_mode: "single-tree",
        adapters: {
          identity: "oidc",
          identity_external: "magic-link",
          email_out: "graph",
          email_in: "graph",
          storage: "gcs",
          kms: "cloud-kms",
          document_sources: ["graph"],
          document_processing: "local",
          pdf_renderer: "chromium",
          model_gateway: "none",
          logs: "otel",
        },
        defaults: {
          require_sign_in_for_decisions: true,
          mcp_tier4_enabled: false,
        },
      }),
    );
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
    // Without its settings a non-dev profile refuses before any adapter is built.
    await expect(loadProfile({ name: join(dir, "federal-civilian.json"), env })).rejects.toThrow(
      /OIDC_ISSUER/,
    );
  });

  it("refuses Extend for document processing until a build includes it", async () => {
    const dir = await tempDir("ofrecord-profiles-");
    const dev = JSON.parse(
      await readFile(join(import.meta.dirname, "../profiles/dev.json"), "utf8"),
    );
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
    const dev = JSON.parse(
      await readFile(join(import.meta.dirname, "../profiles/dev.json"), "utf8"),
    );
    await writeFile(join(dir, "staging.json"), JSON.stringify({ ...dev, profile: "staging" }));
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
    await expect(loadProfile({ name: "staging", env: staging, profilesDir: dir })).rejects.toThrow(
      /oidc-client-secret/,
    );
  });

  it("builds the Chromium PDF renderer without starting it, at the path the environment names", async () => {
    const dir = await tempDir("ofrecord-profiles-");
    const dev = JSON.parse(
      await readFile(join(import.meta.dirname, "../profiles/dev.json"), "utf8"),
    );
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
    expect(parseEnv({ OFRECORD_PUBLIC_URL: "" }, { dev: true }).OFRECORD_PUBLIC_URL).toBe(
      "http://localhost:3000",
    );
  });

  it("gives defaults to the dev profile only and resolves directories from the repository root", () => {
    const dev = parseEnv({ OFRECORD_DATA_DIR: "tmp/data" }, { dev: true });
    expect(dev.OFRECORD_DATA_DIR).toBe(join(repoRoot, "tmp/data"));
    expect(dev.OFRECORD_DOCUMENTS_DIR).toBe(join(repoRoot, "dev/documents"));
    expect(() => parseEnv({}, { dev: false })).toThrow(/OIDC_ISSUER/);
    expect(() => parseEnv({}, { dev: false })).toThrow(/MAILPIT_URL/);
  });

  it("refuses a profile whose name and file name differ", async () => {
    const dir = await tempDir("ofrecord-profiles-");
    const text = await readFile(join(import.meta.dirname, "../profiles/dev.json"), "utf8");
    await writeFile(join(dir, "other.json"), text);
    await expect(loadProfile({ name: "other", env, profilesDir: dir })).rejects.toThrow(
      /names itself dev/,
    );
  });

  it("refuses an adapter surface on a reserved or malformed path", async () => {
    const dataDir = await tempDir("ofrecord-profile-");
    const profile = await loadProfile({ name: "dev", env: { ...env, OFRECORD_DATA_DIR: dataDir } });
    const surface = profile.http[0];
    if (!surface) throw new Error("expected a surface");
    for (const path of ["/api", "/api/v1/files", "/healthz", "/", "storage", "/Storage"] as const) {
      expect(() =>
        createApp({
          profile: { ...profile, http: [{ ...surface, path: path as `/${string}` }] },
          db: createDb(profile.databaseUrl).db,
        }),
      ).toThrow(/not allowed/);
    }
  });

  it("parses the sender address", () => {
    expect(parseEmailAddress("OfRecord <no-reply@ofrecord.local>")).toEqual({
      address: "no-reply@ofrecord.local",
      name: "OfRecord",
    });
    expect(parseEmailAddress("no-reply@ofrecord.local")).toEqual({
      address: "no-reply@ofrecord.local",
    });
    expect(parseEmailAddress("<a@b>")).toEqual({ address: "a@b" });
  });
});
