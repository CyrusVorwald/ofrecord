import { mkdir, mkdtemp, symlink, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { isPortError } from "@ofrecord/ports";
import { documentSourceContract, utf8 } from "@ofrecord/ports/testing";
import { describe, expect, it } from "vitest";
import { contentTypeFor, localFolderSource } from "./folder-source.ts";

async function fixture() {
  const root = await mkdtemp(join(tmpdir(), "ofrecord-source-"));
  await mkdir(join(root, "budget"));
  await writeFile(join(root, "budget", "fy26.csv"), "line,amount\nlaptops,1200\n");
  await writeFile(join(root, "quote.pdf"), "%PDF-1.4 not really");
  await writeFile(join(root, ".hidden.txt"), "ignored");
  return root;
}

documentSourceContract("local folder", async () => {
  const root = await fixture();
  return {
    source: localFolderSource({ root }),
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
    const outside = await mkdtemp(join(tmpdir(), "ofrecord-outside-"));
    await writeFile(join(outside, "secret.txt"), "no");
    await symlink(join(outside, "secret.txt"), join(root, "link.txt"));
    await symlink(outside, join(root, "linkdir"));
    const source = localFolderSource({ root });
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

  it("pages a listing", async () => {
    const root = await fixture();
    const source = localFolderSource({ root });
    const first = await source.list({ account: "local", limit: 1 });
    expect(first.items.map((i) => i.id)).toEqual(["budget"]);
    expect(first.nextCursor).toBe("1");
    const second = await source.list({
      account: "local",
      limit: 1,
      cursor: first.nextCursor as string,
    });
    expect(second.items.map((i) => i.id)).toEqual(["quote.pdf"]);
    expect(second.nextCursor).toBeUndefined();
  });

  it("refuses a bad page size or cursor and reports a missing root", async () => {
    const root = await fixture();
    const source = localFolderSource({ root });
    await expect(source.list({ account: "local", limit: 0 })).rejects.toSatisfy((e) =>
      isPortError(e, "invalid_input"),
    );
    await expect(source.list({ account: "local", cursor: "-1" })).rejects.toSatisfy((e) =>
      isPortError(e, "invalid_input"),
    );
    await expect(source.list({ account: "local", cursor: "9" })).rejects.toSatisfy((e) =>
      isPortError(e, "invalid_input"),
    );
    const missing = localFolderSource({ root: join(root, "nope") });
    await expect(missing.list({ account: "local" })).rejects.toSatisfy((e) =>
      isPortError(e, "provider_error"),
    );
    await expect(missing.head({ account: "local", itemId: "x" })).rejects.toSatisfy((e) =>
      isPortError(e, "provider_error"),
    );
  });

  it("does not list hidden files and does not open a folder as a file", async () => {
    const root = await fixture();
    const source = localFolderSource({ root });
    const ids = (await source.list({ account: "local" })).items.map((i) => i.id);
    expect(ids).not.toContain(".hidden.txt");
    expect(await source.head({ account: "local", itemId: "budget" })).toBeNull();
    await expect(source.list({ account: "local", parentId: "quote.pdf" })).rejects.toSatisfy((e) =>
      isPortError(e, "not_found"),
    );
  });
});
