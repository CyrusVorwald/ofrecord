import { describe, expect, it } from "vitest";
import { mainFirst } from "./rank.ts";

const now = new Date("2026-10-11T12:00:00.000Z");
const hoursAgo = (h: number) => new Date(now.getTime() - h * 3_600_000);
const notice = (id: string, kind: string, hours: number, unread = true) => ({
  id,
  kind,
  created_at: hoursAgo(hours),
  unread,
});
const ids = (list: { id: string }[]) => list.map((n) => n.id);

describe("the main notice of an inbox row", () => {
  it("is the newest when nothing ranks above it, the rest newest first", () => {
    expect(ids(mainFirst([notice("a", "commented", 3), notice("b", "decided", 1)], now))).toEqual([
      "b",
      "a",
    ]);
  });

  it("is an unread notice before a read one, whatever else it is", () => {
    const list = [notice("old", "commented", 5), notice("new", "overdue", 1, false)];
    expect(ids(mainFirst(list, now))).toEqual(["old", "new"]);
  });

  it("is a Return or an overdue deadline before a newer one", () => {
    const list = [notice("r", "returned", 9), notice("c", "commented", 1)];
    expect(ids(mainFirst(list, now))).toEqual(["r", "c"]);
  });

  it("is a mention or a reply from the last 72 hours, but not an older one", () => {
    const recent = [notice("m", "mentioned", 70), notice("d", "decided", 1)];
    expect(ids(mainFirst(recent, now))).toEqual(["m", "d"]);
    const stale = [notice("m", "mentioned", 73), notice("d", "decided", 1)];
    expect(ids(mainFirst(stale, now))).toEqual(["d", "m"]);
  });

  it("is a mention before a newer reply, which may only answer it (daily walkthrough D-6)", () => {
    const list = [
      notice("m", "mentioned", 2),
      notice("r", "replied", 1),
      notice("c", "commented", 0),
    ];
    expect(ids(mainFirst(list, now))).toEqual(["m", "c", "r"]);
    // A read mention does not lead an unread reply.
    const read = [notice("m", "mentioned", 2, false), notice("r", "replied", 1)];
    expect(ids(mainFirst(read, now))[0]).toBe("r");
    // Past 72 hours the mention no longer leads; a recent reply does.
    const old = [notice("m", "mentioned", 80), notice("r", "replied", 1)];
    expect(ids(mainFirst(old, now))[0]).toBe("r");
  });

  it("is none for no notices", () => {
    expect(mainFirst([], now)).toEqual([]);
  });
});
