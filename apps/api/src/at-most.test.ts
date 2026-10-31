import { describe, expect, it } from "vitest";
import { inTurn, TurnSkipped } from "./at-most.ts";

/** Work that runs until the test lets it go, counting how many run at once. */
function gated() {
  let running = 0;
  let most = 0;
  const held: (() => void)[] = [];
  const work = async () => {
    running += 1;
    most = Math.max(most, running);
    await new Promise<void>((go) => held.push(go));
    running -= 1;
  };
  return { work, most: () => most, running: () => running, release: () => held.shift()?.() };
}

const tick = () => new Promise((done) => setTimeout(done, 0));

describe("inTurn", () => {
  it("runs at most n at once, in order", async () => {
    const turn = inTurn(1);
    const g = gated();
    const all = [turn(g.work), turn(g.work), turn(g.work)];
    for (let i = 0; i < 3; i++) {
      await tick();
      expect(g.running()).toBe(1);
      g.release();
    }
    await Promise.all(all);
    expect(g.most()).toBe(1);
  });

  it("drops a waiter whose signal aborts, and never runs its work", async () => {
    const turn = inTurn(1);
    const g = gated();
    const first = turn(g.work);
    const ended = new AbortController();
    let ran = false;
    const second = turn(async () => {
      ran = true;
    }, ended.signal);
    ended.abort();
    await expect(second).rejects.toBeInstanceOf(TurnSkipped);
    await tick();
    g.release();
    await first;
    expect(ran).toBe(false);
    await expect(turn(async () => {}, ended.signal)).rejects.toBeInstanceOf(TurnSkipped);
  });

  it("borrows past n while enough stays spare, and stops when it does not", async () => {
    let spare = 6;
    const turn = inTurn(1, { spare: () => spare, keep: 4 });
    const g = gated();
    const all = Array.from({ length: 5 }, () => turn(g.work));
    await tick();
    // One in its share, then three borrowers, while spare less those borrowed is at least 4.
    expect(g.running()).toBe(4);
    spare = 0;
    // The share passes to the one waiting; nothing more is borrowed.
    g.release();
    await tick();
    expect(g.running()).toBe(4);
    for (let i = 0; i < 4; i++) {
      g.release();
      await tick();
    }
    await Promise.all(all);
  });
});
