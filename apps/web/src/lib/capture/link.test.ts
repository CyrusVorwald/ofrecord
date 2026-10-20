import { describe, expect, it } from "vitest";
import { CAPTURE_RATE, FRAME_HEADER_BYTES } from "./frames";
import { CaptureLink, type ServerMessage, type SocketEvents, type SocketLike } from "./link";

class FakeSocket implements SocketLike {
  open = false;
  sent: Uint8Array<ArrayBuffer>[] = [];
  readonly url: string;
  readonly protocols: string[];
  private readonly on: SocketEvents;
  constructor(url: string, protocols: string[], on: SocketEvents) {
    this.url = url;
    this.protocols = protocols;
    this.on = on;
  }
  isOpen() {
    return this.open;
  }
  send(data: Uint8Array<ArrayBuffer>) {
    this.sent.push(data);
  }
  close() {}
  say(message: ServerMessage) {
    this.open = true;
    this.on.message(JSON.stringify(message));
  }
  drop(code: number) {
    this.open = false;
    this.on.close(code);
  }
}

function link() {
  const sockets: FakeSocket[] = [];
  const closed: string[] = [];
  const heard: string[] = [];
  let n = 0;
  const l = new CaptureLink({
    token: async () => ({ token: `t${++n}`, socket: "/api/v1/meetings/m/capture" }),
    open: (url, protocols, on) => {
      const s = new FakeSocket(url, protocols, on);
      sockets.push(s);
      return s;
    },
    origin: "https://ofrecord.example.com",
    onMessage: (m) => heard.push(m.type),
    onClosed: (r) => closed.push(r),
    wait: async () => {},
  });
  return { l, sockets, closed, heard };
}

const second = () => new Int16Array(CAPTURE_RATE).fill(7);
const placeOf = (frame: Uint8Array) => new DataView(frame.buffer).getUint32(1);

describe("CaptureLink", () => {
  it("offers the token as a subprotocol on the secure socket, and sends audio once ready", async () => {
    const { l, sockets } = link();
    await l.connect();
    const s = sockets[0];
    expect(s?.url).toBe("wss://ofrecord.example.com/api/v1/meetings/m/capture");
    expect(s?.protocols).toEqual(["ofrecord.capture.v1", "token.t1"]);
    l.audio(0, second());
    expect(s?.sent).toEqual([]);
    s?.say({ type: "ready", resume_from_ms: { 0: 0, 1: 0 } });
    expect(s?.sent).toEqual([]);
    l.audio(0, second());
    l.audio(0, second());
    expect(s?.sent.map(placeOf)).toEqual([0, 1000]);
    expect(s?.sent[1]?.length).toBe(FRAME_HEADER_BYTES + CAPTURE_RATE * 2);
  });

  it("starts a new page's clock where the stored transcript ends", async () => {
    const { l, sockets } = link();
    await l.connect();
    sockets[0]?.say({ type: "ready", resume_from_ms: { 0: 61_000, 1: 59_500 } });
    l.audio(1, second());
    expect(sockets[0]?.sent.map(placeOf)).toEqual([61_000]);
  });

  it("reconnects with a fresh token after a drop and replays what was not saved", async () => {
    const { l, sockets, closed } = link();
    await l.connect();
    sockets[0]?.say({ type: "ready", resume_from_ms: {} });
    for (let i = 0; i < 3; i++) l.audio(0, second());
    sockets[0]?.say({ type: "saved", saved_through_ms: { 0: 1000 } });
    sockets[0]?.drop(1006);
    await new Promise((r) => setTimeout(r, 0));
    const again = sockets[1];
    expect(again?.protocols[1]).toBe("token.t2");
    again?.say({ type: "ready", resume_from_ms: { 0: 2000 } });
    expect(again?.sent.map(placeOf)).toEqual([2000]);
    expect(closed).toEqual([]);
  });

  it("gives up as the server says: ended, taken over, or not this person's", async () => {
    for (const [code, reason] of [
      [1000, "ended"],
      [4000, "taken_over"],
      [4409, "not_capturing"],
    ] as const) {
      const { l, sockets, closed } = link();
      await l.connect();
      sockets[0]?.drop(code);
      expect(closed).toEqual([reason]);
      expect(sockets).toHaveLength(1);
    }
  });

  it("passes the server's words on, and keeps no audio after a stop", async () => {
    const { l, sockets, heard } = link();
    await l.connect();
    sockets[0]?.say({ type: "ready", resume_from_ms: {} });
    sockets[0]?.say({ type: "interim", channel: 1, text: "the second" });
    sockets[0]?.say({
      type: "degraded",
      message: "Audio is arriving but nothing is being transcribed.",
    });
    l.stop();
    l.audio(0, second());
    expect(heard).toEqual(["ready", "interim", "degraded"]);
    expect(sockets[0]?.sent).toEqual([]);
  });
});
