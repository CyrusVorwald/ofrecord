import { Hono } from "hono";
import { describe, expect, it } from "vitest";
import { compress } from "./compress.ts";

/** The compression middleware's own rules (runtime audit R4-1), on a bare app. */
describe("compress", () => {
  const app = new Hono();
  app.use(compress());
  const json = (size: number) => JSON.stringify({ text: "x".repeat(size) });
  app.get("/small", (c) =>
    c.body(json(100), 200, {
      "content-type": "application/json",
      "content-length": String(json(100).length),
    }),
  );
  app.get("/large", (c) =>
    c.body(json(4000), 200, {
      "content-type": "application/json",
      "content-length": String(json(4000).length),
    }),
  );
  app.get("/stream", (c) => c.body("data: {}\n\n", 200, { "content-type": "text/event-stream" }));
  const get = (path: string) => app.request(path, { headers: { "accept-encoding": "br, gzip" } });

  it("sends a body under 1 KiB as it is", async () => {
    const small = await get("/small");
    expect(small.headers.get("content-encoding")).toBeNull();
    expect((await get("/large")).headers.get("content-encoding")).toBe("br");
  });

  it("never compresses an event stream", async () => {
    const stream = await get("/stream");
    expect(stream.headers.get("content-encoding")).toBeNull();
    expect(await stream.text()).toBe("data: {}\n\n");
  });
});
