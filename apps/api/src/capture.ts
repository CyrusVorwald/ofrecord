import type { IncomingMessage } from "node:http";
import type { Duplex } from "node:stream";
import { LOWER_UUID } from "@ofrecord/schemas/uuid";
import {
  CAPTURE_CLOSE,
  type CaptureConnection,
  type CaptureSocket,
  type Service,
} from "@ofrecord/service";
import { type WebSocket, WebSocketServer } from "ws";
import { logFailure } from "./caller.ts";

/**
 * The capture socket (ADR 0009, section 4; docs/api-surface.md, Workspace and meetings): the
 * browser and the desktop app stream a meeting's audio, or a device's final text, to the API and
 * nowhere else, and the relay in the service carries it to the profile's transcription adapter.
 * The token `start-capture` answered authenticates the upgrade, offered as a subprotocol so it is
 * in no address and no log; it is good for one connection within two minutes, as this person, to
 * this Meeting. The socket is read only as fast as the adapter takes audio (`pause`, `resume`).
 */
export const CAPTURE_PROTOCOL = "ofrecord.capture.v1";
const TOKEN_PREFIX = "token.";
const PATH = new RegExp(`^/api/v1/meetings/(${LOWER_UUID})/capture$`);
/** A ping every ten seconds; a socket that missed the last one's pong is ended, as Granola's relay checks. */
const HEARTBEAT_MS = 10_000;
/** The largest message: one audio frame's header and 64,000 bytes. */
const MAX_PAYLOAD = 64_005;

/**
 * What a socket may send before the relay has its stream, held in order (static review
 * N-capture-buffer): sixteen frames' worth, a second or two of audio; past it the client is sending
 * faster than a stream opens, and the socket is closed rather than held without end.
 */
const EARLY_BYTES = 16 * MAX_PAYLOAD;

/** Frames that wait for the relay, in order, up to `limit` bytes; `push` is false past it. */
export function earlyFrames(limit = EARLY_BYTES) {
  const held: [Uint8Array, boolean][] = [];
  let bytes = 0;
  return {
    push(frame: Uint8Array, binary: boolean): boolean {
      if (bytes + frame.byteLength > limit) return false;
      bytes += frame.byteLength;
      held.push([frame, binary]);
      return true;
    },
    take(): [Uint8Array, boolean][] {
      bytes = 0;
      return held.splice(0);
    },
  };
}

export interface CaptureServer {
  /** Takes an upgrade on the capture path; false for any other, which the caller refuses. */
  upgrade(request: IncomingMessage, socket: Duplex, head: Buffer): boolean;
  close(): void;
}

/** The token among the offered subprotocols, which the client sends beside the protocol's name. */
const tokenOf = (request: IncomingMessage) =>
  (request.headers["sec-websocket-protocol"] ?? "")
    .split(",")
    .map((p) => p.trim())
    .find((p) => p.startsWith(TOKEN_PREFIX))
    ?.slice(TOKEN_PREFIX.length);

/** The relay's view of one socket. */
function relaySocket(ws: WebSocket): CaptureSocket {
  return {
    send: (m) => {
      if (ws.readyState === ws.OPEN) ws.send(JSON.stringify(m));
    },
    close: (code, reason) => ws.close(code, reason),
    pause: () => ws.pause(),
    resume: () => ws.resume(),
    buffered: () => ws.bufferedAmount,
  };
}

/**
 * Serves capture sockets for `service`. `origin` is the app's public origin: a browser's upgrade
 * from any other page is refused, as a cross-site WebSocket would otherwise ride the token.
 */
export function captureServer(service: Pick<Service, "capture">, origin: string): CaptureServer {
  const wss = new WebSocketServer({
    noServer: true,
    maxPayload: MAX_PAYLOAD,
    handleProtocols: (offered) => (offered.has(CAPTURE_PROTOCOL) ? CAPTURE_PROTOCOL : false),
  });
  const alive = new WeakMap<WebSocket, boolean>();
  const heartbeat = setInterval(() => {
    for (const ws of wss.clients) {
      if (alive.get(ws) === false) {
        ws.terminate();
        continue;
      }
      alive.set(ws, false);
      ws.ping();
    }
  }, HEARTBEAT_MS);
  heartbeat.unref();

  const serve = (ws: WebSocket, meetingId: string, token: string) => {
    alive.set(ws, true);
    ws.on("pong", () => alive.set(ws, true));
    // What arrives before the relay has the stream waits for it, in order, up to a bound.
    const early = earlyFrames();
    let connection: CaptureConnection | null = null;
    let gone = false;
    ws.on("message", (data: Buffer, binary: boolean) => {
      const bytes = new Uint8Array(data.buffer, data.byteOffset, data.byteLength);
      if (connection) connection.receive(bytes, binary);
      else if (!early.push(bytes, binary)) ws.close(1009, "Sent faster than the capture opens.");
    });
    ws.on("close", () => {
      gone = true;
      void connection?.closed();
    });
    // The relay answers its own failures and never rejects (quality api B-1); what is left to
    // catch is a fault here, logged rather than left to end the process.
    void service.capture
      .connect(token, meetingId, relaySocket(ws))
      .then((c) => {
        connection = c;
        if (!c) return;
        for (const [bytes, binary] of early.take()) c.receive(bytes, binary);
        if (gone) void c.closed();
      })
      .catch((error: unknown) => logFailure("capture", error));
  };

  return {
    upgrade(request, socket, head) {
      const url = new URL(request.url ?? "/", "http://capture");
      const meetingId = PATH.exec(url.pathname)?.[1];
      if (!meetingId) return false;
      const from = request.headers.origin;
      const token = tokenOf(request);
      if ((from && from !== origin) || !token) {
        socket.end("HTTP/1.1 403 Forbidden\r\nConnection: close\r\n\r\n");
        return true;
      }
      wss.handleUpgrade(request, socket, head, (ws) => serve(ws, meetingId, token));
      return true;
    },
    close() {
      clearInterval(heartbeat);
      for (const ws of wss.clients) ws.close(CAPTURE_CLOSE.done, "OfRecord is restarting.");
      wss.close();
    },
  };
}
