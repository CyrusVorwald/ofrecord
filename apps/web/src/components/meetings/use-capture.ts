import { useQueryClient } from "@tanstack/react-query";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { ApiError, apiFetch, type Input, type Output } from "@/lib/api";
import { type CaptureSources, openSources, SourceRefused } from "@/lib/capture/browser";
import type { Channel } from "@/lib/capture/frames";
import { browserSocket, CaptureLink, type ServerMessage } from "@/lib/capture/link";
import { type CaptureSupport, captureSupport } from "@/lib/capture/support";
import { keys } from "@/lib/keys";
import type { Meeting } from "@/lib/meetings";

/**
 * Capturing a meeting from the browser (ADR 0018, sections 3 and 6; docs/client-architecture.md,
 * Meetings), never optimistic: the consent gate is asked first, and audio flows only once the
 * server recorded the answer and gave the socket's token; the bar says "Starting" until the
 * server says the notice was spoken. Pause, resume, and stop are each one press and the server's.
 */
type Ask = Extract<Output<"start-capture">, { status: "ask" }>;

export type CapturePhase =
  | { kind: "idle" }
  | { kind: "asking"; ask: Ask; mode: "start" | "resume" }
  | { kind: "opening" }
  | { kind: "live" }
  | { kind: "failed"; message: string };

export interface LiveFinal {
  channel: Channel | null;
  starts_ms: number;
  text: string;
}

const message = (error: unknown) =>
  error instanceof ApiError || error instanceof SourceRefused || error instanceof Error
    ? error.message
    : "Capture could not start.";

export function useCapture(
  at: { project_id: string; meeting_id: string },
  meeting: Meeting | undefined,
) {
  const queryClient = useQueryClient();
  const support: CaptureSupport = useMemo(
    () =>
      typeof navigator === "undefined"
        ? { microphone: false, tabAudio: false, limit: null }
        : captureSupport(navigator),
    [],
  );
  const [phase, setPhase] = useState<CapturePhase>({ kind: "idle" });
  const [interim, setInterim] = useState<Partial<Record<Channel, string>>>({});
  const [finals, setFinals] = useState<LiveFinal[]>([]);
  const [degraded, setDegraded] = useState<string | null>(null);
  const [note, setNote] = useState<string | null>(null);
  const [withTab, setWithTab] = useState(support.tabAudio);
  const [streaming, setStreaming] = useState(false);
  const link = useRef<CaptureLink | null>(null);
  const sources = useRef<CaptureSources | null>(null);
  const refresh = useCallback(
    () => void queryClient.invalidateQueries({ queryKey: keys.meeting(at.meeting_id) }),
    [queryClient, at.meeting_id],
  );

  const close = useCallback(() => {
    link.current?.stop();
    link.current = null;
    sources.current?.stop();
    sources.current = null;
    setInterim({});
    setStreaming(false);
  }, []);
  useEffect(() => close, [close]);

  const heard = useCallback(
    (m: ServerMessage) => {
      const on: {
        [K in ServerMessage["type"]]?: (m: Extract<ServerMessage, { type: K }>) => void;
      } = {
        ready: () => setPhase({ kind: "live" }),
        interim: (x) => {
          if (x.channel !== null) setInterim((i) => ({ ...i, [x.channel as Channel]: x.text }));
        },
        final: (x) => {
          if (x.channel !== null) setInterim((i) => ({ ...i, [x.channel as Channel]: "" }));
          setFinals((f) => [...f, { channel: x.channel, starts_ms: x.starts_ms, text: x.text }]);
        },
        saved: () => {
          setFinals([]);
          void queryClient.invalidateQueries({ queryKey: keys.transcript(at.meeting_id) });
        },
        state: refresh,
        degraded: (x) => setDegraded(x.message),
        recovered: () => setDegraded(null),
        error: (x) => setNote(x.message),
      };
      (on[m.type] as ((m: ServerMessage) => void) | undefined)?.(m);
    },
    [queryClient, at.meeting_id, refresh],
  );

  /** The sources open and the socket connected with the token the gate's answer gave. */
  const begin = useCallback(
    async (first: { token: string; socket: string }) => {
      setPhase({ kind: "opening" });
      let given: { token: string; socket: string } | null = first;
      const capture = new CaptureLink({
        token: async () => {
          if (given) {
            const t = given;
            given = null;
            return t;
          }
          const again = await apiFetch("start-capture", at);
          if (again.status !== "starting") throw new Error("Capture needs confirming again.");
          return again;
        },
        open: browserSocket,
        origin: window.location.origin,
        onMessage: heard,
        onClosed: (reason) => {
          close();
          refresh();
          setPhase(
            reason === "failed"
              ? {
                  kind: "failed",
                  message: "The connection to OfRecord was lost. Reconnect to continue.",
                }
              : { kind: "idle" },
          );
          if (reason === "taken_over") setNote("Capture continues in another tab or window.");
        },
      });
      link.current = capture;
      sources.current = await openSources({
        tab: withTab && support.tabAudio,
        onAudio: (channel, pcm) => link.current?.audio(channel, pcm),
        onEnded: (channel) =>
          setNote(
            channel === 1
              ? "The tab stopped sharing. Only your microphone is captured now."
              : "Your microphone stopped. Stop or reconnect the capture.",
          ),
      });
      await capture.connect();
      setStreaming(true);
      refresh();
    },
    [at, heard, close, refresh, withTab, support.tabAudio],
  );

  const ask = useCallback(
    async (mode: "start" | "resume", confirmed: boolean) => {
      setNote(null);
      setPhase({ kind: "opening" });
      try {
        const input: Input<"start-capture"> = { ...at, ...(confirmed ? { confirmed: true } : {}) };
        const answer = await apiFetch(mode === "start" ? "start-capture" : "resume-capture", input);
        if (answer.status === "ask") return setPhase({ kind: "asking", ask: answer, mode });
        if (mode === "resume" && link.current) {
          sources.current?.hold(false);
          refresh();
          return setPhase({ kind: "live" });
        }
        await begin(answer);
      } catch (error) {
        close();
        refresh();
        setPhase({ kind: "failed", message: message(error) });
      }
    },
    [at, begin, close, refresh],
  );

  const act = useCallback(
    async (name: "pause-capture" | "stop-capture") => {
      try {
        await apiFetch(name, at);
        if (name === "pause-capture") sources.current?.hold(true);
        else {
          close();
          setPhase({ kind: "idle" });
        }
        refresh();
      } catch (error) {
        setNote(message(error));
      }
    },
    [at, close, refresh],
  );

  const consent = useCallback(
    async (kind: "notice_spoken" | "notice_repeated" | "acknowledged") => {
      try {
        await apiFetch("record-consent", { ...at, kind });
        refresh();
      } catch (error) {
        setNote(message(error));
      }
    },
    [at, refresh],
  );

  void meeting;
  return {
    support,
    phase,
    interim,
    finals,
    degraded,
    note,
    withTab,
    setWithTab,
    /** This tab streams audio now. */
    streaming,
    start: (confirmed = false) => void ask("start", confirmed),
    resume: (confirmed = false) => void ask("resume", confirmed),
    cancelAsk: () => setPhase({ kind: "idle" }),
    pause: () => void act("pause-capture"),
    stop: () => void act("stop-capture"),
    noticeSpoken: () => void consent("notice_spoken"),
    noticeRepeated: () => void consent("notice_repeated"),
    acknowledge: () => void consent("acknowledged"),
  };
}

export type Capture = ReturnType<typeof useCapture>;
