import { describe, expect, it } from "vitest";
import type { DocumentSourcePort } from "../document-source.ts";
import { isPortError } from "../errors.ts";
import { adapterNamed } from "../records.ts";
import { collect } from "./bytes.ts";

export interface SourceFixture {
  source: DocumentSourcePort;
  account: string;
  /** One folder at the root and one file inside it, plus one file at the root. */
  folder: { id: string; name: string };
  nested: { id: string; name: string; bytes: Uint8Array; contentType: string };
  top: { id: string; name: string };
  /** Rewrites `nested` so its version changes. */
  change(): Promise<void>;
  /** Deletes `nested`. */
  remove(): Promise<void>;
}

/** Behaviour every document source adapter must show. */
export function documentSourceContract(name: string, make: () => Promise<SourceFixture>) {
  describe(`${name} document source contract`, () => {
    it("names its provider", async () => {
      const { source } = await make();
      expect(adapterNamed(source.provider)).toBe(true);
    });

    it("lists the root and a folder, folders first", async () => {
      const { source, account, folder, top, nested } = await make();
      const root = await source.list({ account });
      expect(root.items.map((i) => [i.id, i.kind, i.name])).toEqual([
        [folder.id, "folder", folder.name],
        [top.id, "file", top.name],
      ]);
      const inside = await source.list({ account, parentId: folder.id });
      expect(inside.items.map((i) => i.id)).toEqual([nested.id]);
      const item = inside.items[0];
      expect(item?.name).toBe(nested.name);
      expect(item?.version).toBeTruthy();
      expect(item?.contentType).toBe(nested.contentType);
      expect(item?.sizeBytes).toBe(nested.bytes.byteLength);
    });

    it("fetches one exact version and refuses any other", async () => {
      const { source, account, folder, nested } = await make();
      const listed = (await source.list({ account, parentId: folder.id })).items[0];
      const version = listed?.version as string;
      expect(await source.head({ account, itemId: nested.id })).toEqual({ version });
      const fetched = await source.fetch({ account, itemId: nested.id, version });
      expect(fetched.version).toBe(version);
      expect(fetched.name).toBe(nested.name);
      expect(fetched.contentType).toBe(nested.contentType);
      expect(await collect(fetched.body)).toEqual(nested.bytes);
      await expect(
        source.fetch({ account, itemId: nested.id, version: `${version}x` }),
      ).rejects.toSatisfy((e) => isPortError(e, "version_changed"));
    });

    it("reports a changed version after the item changes", async () => {
      const { source, account, nested, change } = await make();
      const before = (await source.head({ account, itemId: nested.id }))?.version as string;
      await change();
      const after = (await source.head({ account, itemId: nested.id }))?.version as string;
      expect(after).not.toBe(before);
      await expect(source.fetch({ account, itemId: nested.id, version: before })).rejects.toSatisfy(
        (e) => isPortError(e, "version_changed"),
      );
    });

    it("pages the root listing", async () => {
      const { source, account, folder, top } = await make();
      const first = await source.list({ account, limit: 1 });
      expect(first.items.map((i) => i.id)).toEqual([folder.id]);
      expect(first.nextCursor).toBeTruthy();
      const second = await source.list({ account, limit: 1, cursor: first.nextCursor as string });
      expect(second.items.map((i) => i.id)).toEqual([top.id]);
      expect(second.nextCursor).toBeUndefined();
      await expect(source.list({ account, cursor: "x" })).rejects.toSatisfy((e) =>
        isPortError(e, "invalid_input"),
      );
    });

    it("answers null for an item that is gone and refuses to fetch it", async () => {
      const { source, account, nested, remove } = await make();
      const version = (await source.head({ account, itemId: nested.id }))?.version as string;
      await remove();
      expect(await source.head({ account, itemId: nested.id })).toBeNull();
      await expect(source.fetch({ account, itemId: nested.id, version })).rejects.toSatisfy((e) =>
        isPortError(e, "not_found"),
      );
    });

    it("refuses unknown and malformed items", async () => {
      const { source, account } = await make();
      expect(await source.head({ account, itemId: "no-such-item" })).toBeNull();
      await expect(
        source.fetch({ account, itemId: "no-such-item", version: "v" }),
      ).rejects.toSatisfy((e) => isPortError(e, "not_found"));
      await expect(source.list({ account, parentId: "no-such-folder" })).rejects.toSatisfy((e) =>
        isPortError(e, "not_found"),
      );
      for (const itemId of ["../etc/passwd", "/etc/passwd", "a/../../b", ""]) {
        await expect(source.fetch({ account, itemId, version: "v" })).rejects.toSatisfy((e) =>
          isPortError(e, "invalid_item"),
        );
        await expect(source.head({ account, itemId })).rejects.toSatisfy((e) =>
          isPortError(e, "invalid_item"),
        );
      }
    });
  });
}
