import { createHash } from "node:crypto";
import { mkdir, mkdtemp, rm, symlink, truncate, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { isPortError } from "@ofrecord/ports";
import { documentSourceContract, utf8 } from "@ofrecord/ports/testing";
import { describe, expect, it, onTestFinished } from "vitest";
import { contentTypeFor, localFolderSource } from "./folder-source.ts";

/** The upload maximum, 64 MiB, as the profile passes it. */
const MAX_BYTES = 64 * 1024 * 1024;

async function fixture() {
  const root = await mkdtemp(join(tmpdir(), "ofrecord-source-"));
  onTestFinished(() => rm(root, { recursive: true, force: true }));
  await mkdir(join(root, "budget"));
  await writeFile(join(root, "budget", "fy26.csv"), "line,amount\nlaptops,1200\n");
  await writeFile(join(root, "quote.pdf"), "%PDF-1.4 not really");
  await writeFile(join(root, ".hidden.txt"), "ignored");
  return root;
}

documentSourceContract("local folder", async () => {
  const root = await fixture();
  return {
    source: localFolderSource({ root, maxBytes: MAX_BYTES }),
    account: "local",
    folder: { id: "budget", name: "budget" },
    nested: {
      id: "budget/fy26.csv",
      name: "fy26.csv",
      bytes: utf8("line,amount\nlaptops,1200\n"),
      contentType: "text/csv",
    },
    top: { id: "quote.pdf", name: "quote.pdf" },
    change: () => writeFile(join(root, "budget", "fy26.csv"), "line,amount\nlaptops,1300\n"),
    remove: () => rm(join(root, "budget", "fy26.csv")),
  };
});

describe("local folder source", () => {
  it("maps extensions to content types", () => {
    expect(contentTypeFor("a.PDF")).toBe("application/pdf");
    expect(contentTypeFor("a.docx")).toContain("wordprocessingml");
    expect(contentTypeFor("a.unknown")).toBe("application/octet-stream");
  });

  it("refuses a symbolic link that leaves the root", async () => {
    const root = await fixture();
    // Shares the root's prefix, so only a check on the separator refuses it.
    const outside = `${root}-evil`;
    await mkdir(outside);
    onTestFinished(() => rm(outside, { recursive: true, force: true }));
    await writeFile(join(outside, "secret.txt"), "no");
    await symlink(join(outside, "secret.txt"), join(root, "link.txt"));
    await symlink(outside, join(root, "linkdir"));
    const source = localFolderSource({ root, maxBytes: MAX_BYTES });
    await expect(source.head({ account: "local", itemId: "link.txt" })).rejects.toSatisfy((e) =>
      isPortError(e, "invalid_item"),
    );
    await expect(source.list({ account: "local", parentId: "linkdir" })).rejects.toSatisfy((e) =>
      isPortError(e, "invalid_item"),
    );
    await expect(
      source.fetch({ account: "local", itemId: "linkdir/secret.txt", version: "v" }),
    ).rejects.toSatisfy((e) => isPortError(e, "invalid_item"));
  });

  it("refuses a bad page size or cursor and reports a missing root", async () => {
    const root = await fixture();
    const source = localFolderSource({ root, maxBytes: MAX_BYTES });
    for (const page of [
      { limit: 0 },
      { limit: 1.5 },
      ...["-1", "9", "abc", "1.5"].map((cursor) => ({ cursor })),
    ]) {
      await expect(source.list({ account: "local", ...page })).rejects.toSatisfy((e) =>
        isPortError(e, "invalid_input"),
      );
    }
    // A cursor past the end of the folder is a valid, empty page.
    expect(await source.list({ account: "local", cursor: "1:zzz" })).toEqual({ items: [] });
    const missing = localFolderSource({ root: join(root, "nope"), maxBytes: MAX_BYTES });
    await expect(missing.list({ account: "local" })).rejects.toSatisfy((e) =>
      isPortError(e, "provider_error"),
    );
    await expect(missing.head({ account: "local", itemId: "x" })).rejects.toSatisfy((e) =>
      isPortError(e, "provider_error"),
    );
  });

  it("pages on the last name read, in code-unit order, so a change between pages skips and repeats nothing", async () => {
    const root = await fixture();
    const source = localFolderSource({ root, maxBytes: MAX_BYTES });
    await writeFile(join(root, "B.txt"), "b");
    await writeFile(join(root, "a.txt"), "a");
    const ids = async (cursor?: string) => {
      const page = await source.list({ account: "local", limit: 2, ...(cursor ? { cursor } : {}) });
      return { ids: page.items.map((i) => i.id), next: page.nextCursor };
    };
    const first = await ids();
    expect(first.ids).toEqual(["budget", "B.txt"]);
    // A file that sorts before the cursor arrives, and one already read leaves.
    await writeFile(join(root, "0.txt"), "0");
    await rm(join(root, "B.txt"));
    expect((await ids(first.next)).ids).toEqual(["a.txt", "quote.pdf"]);
  });

  it("does not list hidden files and does not open a folder as a file", async () => {
    const root = await fixture();
    const source = localFolderSource({ root, maxBytes: MAX_BYTES });
    const ids = (await source.list({ account: "local" })).items.map((i) => i.id);
    expect(ids).not.toContain(".hidden.txt");
    for (const itemId of [".hidden.txt", "budget/.x", "budget\\fy26.csv", "a\0b"]) {
      await expect(source.head({ account: "local", itemId })).rejects.toSatisfy((e) =>
        isPortError(e, "invalid_item"),
      );
    }
    expect(await source.head({ account: "local", itemId: "quote.pdf/x" })).toBeNull();
    expect(await source.head({ account: "local", itemId: "budget" })).toBeNull();
    await expect(source.list({ account: "local", parentId: "quote.pdf" })).rejects.toSatisfy((e) =>
      isPortError(e, "not_found"),
    );
  });

  it("answers a name longer than the filesystem allows as not in the folder", async () => {
    const source = localFolderSource({ root: await fixture(), maxBytes: MAX_BYTES });
    const long = "a".repeat(256);
    await expect(source.list({ account: "local", parentId: long })).rejects.toSatisfy((e) =>
      isPortError(e, "not_found"),
    );
    await expect(source.fetch({ account: "local", itemId: long, version: "v" })).rejects.toSatisfy(
      (e) => isPortError(e, "not_found"),
    );
    expect(await source.head({ account: "local", itemId: long })).toBeNull();
  });

  it("gives each file one id, refusing another spelling of its path", async () => {
    const root = await fixture();
    const source = localFolderSource({ root, maxBytes: MAX_BYTES });
    const page = await source.list({ account: "local", parentId: "budget" });
    expect(page.items.map((i) => i.id)).toEqual(["budget/fy26.csv"]);
    await expect(source.list({ account: "local", parentId: "BUDGET" })).rejects.toSatisfy((e) =>
      isPortError(e, "not_found"),
    );
    expect(await source.head({ account: "local", itemId: "BUDGET/fy26.csv" })).toBeNull();
    await expect(
      source.fetch({ account: "local", itemId: "BUDGET/fy26.csv", version: "v" }),
    ).rejects.toSatisfy((e) => isPortError(e, "not_found"));
  });

  it("refuses to fetch a file over the upload maximum without reading it", async () => {
    const root = await fixture();
    // Sparse, so it takes no space on disk.
    await truncate(join(root, "quote.pdf"), MAX_BYTES + 1);
    const source = localFolderSource({ root, maxBytes: MAX_BYTES });
    await expect(
      source.fetch({ account: "local", itemId: "quote.pdf", version: "v" }),
    ).rejects.toMatchObject({
      code: "invalid_item",
      message: "That file is larger than 64 MB, the most an upload may be.",
    });
  });

  it("returns the bytes of the version it checked, though the file changes before they are read", async () => {
    const root = await fixture();
    const source = localFolderSource({ root, maxBytes: MAX_BYTES });
    const head = await source.head({ account: "local", itemId: "quote.pdf" });
    const got = await source.fetch({
      account: "local",
      itemId: "quote.pdf",
      version: head?.version ?? "",
    });
    await writeFile(join(root, "quote.pdf"), "changed");
    const bytes = new Uint8Array(await new Response(got.body).arrayBuffer());
    expect(createHash("sha256").update(bytes).digest("hex")).toBe(got.version);
  });
});
