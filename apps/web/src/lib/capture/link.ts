import { type Channel, captureFrame, msOf, ReplayBuffer } from "./frames";

/**
 * The capture socket's client (docs/api-surface.md, Workspace and meetings, the transcription
 * stream): it connects with the token `start-capture` gave, offered as a subprotocol so it is in no
 * address; on `ready` it sends what the server has not heard from its 120-second replay buffer;
 * as `saved` arrives it forgets what is stored; and a dropped connection (a network blip, a closed
 * lid, a restarted API) is reconnected with a fresh token, the replay making it whole. Interim text
 * is shown and never kept. Granola's transcription session reconnects the same way.
 */
export const CAPTURE_PROTOCOL = "ofrecord.capture.v1";

export type ServerMessage =
  | { type: "ready"; resume_from_ms: Partial<Record<Channel, number>> }
  | { type: "interim"; channel: Channel | null; text: string }
  | { type: "final"; channel: Channel | null; starts_ms: number; ends_ms: number; text: string }
  | { type: "saved"; saved_through_ms: Partial<Record<Channel, number>> }
  | { type: "state"; capture_state: "capturing" | "paused" | "ended" }
  | { type: "degraded"; message: string }
  | { type: "recovered" }
  | { type: "error"; message: string };

/** The socket as the link uses it; the browser's WebSocket in the page, a fake in tests. */
export interface SocketLike {
  isOpen(): boolean;
  send(data: Uint8Array<ArrayBuffer>): void;
  close(code?: number, reason?: string): void;
}

export interface SocketEvents {
  message(data: unknown): void;
  close(code: number): void;
}

/** The browser's own WebSocket, binary as array buffers. */
export function browserSocket(url: string, protocols: string[], on: SocketEvents): SocketLike {
  const ws = new WebSocket(url, protocols);
  ws.binaryType = "arraybuffer";
  ws.onmessage = (event) => on.message(event.data);
  ws.onclose = (event) => on.close(event.code);
  return {
    isOpen: () => ws.readyState === WebSocket.OPEN,
    send: (data) => ws.send(data),
    close: (code, reason) => ws.close(code, reason),
  };
}

export interface LinkOptions {
  /** A fresh token and the socket's path, from `start-capture` (the person capturing reconnects). */
  token(): Promise<{ token: string; socket: string }>;
  open(url: string, protocols: string[], on: SocketEvents): SocketLike;
  /** The page's origin, whose `ws:` or `wss:` the socket is reached on. */
  origin: string;
  onMessage(message: ServerMessage): void;
  /** The link gave up: the meeting ended, another tab took over, or it cannot reconnect. */
  onClosed(reason: "ended" | "taken_over" | "not_capturing" | "failed"): void;
  /** Waits before a reconnect; a test's own. */
  wait?: (ms: number) => Promise<void>;
}

/** Close codes (docs/api-surface.md): done, another connection, not this person's, or retry. */
const FINAL: Record<number, "ended" | "taken_over" | "not_capturing"> = {
  1000: "ended",
  4000: "taken_over",
  4409: "not_capturing",
};
const RETRIES = 6;

export class CaptureLink {
  private readonly buffer = new ReplayBuffer();
  private socket: SocketLike | null = null;
  private ready = false;
  private stopped = false;
  private tries = 0;
  /** Where each channel's next audio sits, in milliseconds from the capture's start. */
  private readonly at: Record<Channel, number> = { 0: 0, 1: 0 };
  private started = false;

  private readonly o: LinkOptions;
  constructor(options: LinkOptions) {
    this.o = options;
  }

  async connect(): Promise<void> {
    const { token, socket } = await this.o.token();
    const url = new URL(socket, this.o.origin);
    url.protocol = url.protocol === "https:" ? "wss:" : "ws:";
    this.ready = false;
    this.socket = this.o.open(url.toString(), [CAPTURE_PROTOCOL, `token.${token}`], {
      message: (data) => this.heard(data),
      close: (code) => void this.closed(code),
    });
  }

  /**
   * A chunk of a channel's audio, kept for replay and sent while the server is ready. Before the
   * first `ready` the capture has no clock yet, so nothing is taken.
   */
  audio(channel: Channel, pcm: Int16Array): void {
    if (!pcm.length || this.stopped || !this.started) return;
    const offset = this.at[channel];
    this.at[channel] = offset + msOf(pcm.length);
    this.buffer.add(channel, offset, pcm);
    if (this.ready && this.socket?.isOpen()) this.socket.send(captureFrame(channel, offset, pcm));
  }

  stop(): void {
    this.stopped = true;
    this.socket?.close(1000, "Stopped.");
  }

  private heard(data: unknown): void {
    if (typeof data !== "string") return;
    let message: ServerMessage;
    try {
      message = JSON.parse(data) as ServerMessage;
    } catch {
      return;
    }
    if (message.type === "ready") this.resume(message.resume_from_ms);
    if (message.type === "saved") this.buffer.dropBefore(message.saved_through_ms);
    this.o.onMessage(message);
  }

  /** The server's transcript ends where it says: a new page starts its clock there, a reconnect replays. */
  private resume(from: Partial<Record<Channel, number>>): void {
    if (!this.started) {
      const start = Math.max(from[0] ?? 0, from[1] ?? 0);
      this.at[0] = start;
      this.at[1] = start;
      this.started = true;
    }
    for (const frame of this.buffer.from(from)) this.socket?.send(frame);
    this.ready = true;
    this.tries = 0;
  }

  private async closed(code: number): Promise<void> {
    this.ready = false;
    if (this.stopped) return;
    const final = FINAL[code];
    if (final) return this.o.onClosed(final);
    if (this.tries >= RETRIES) return this.o.onClosed("failed");
    this.tries += 1;
    await (this.o.wait ?? ((ms) => new Promise((r) => setTimeout(r, ms))))(
      Math.min(8000, 500 * 2 ** (this.tries - 1)),
    );
    if (this.stopped) return;
    try {
      await this.connect();
    } catch {
      await this.closed(1006);
    }
  }
}
