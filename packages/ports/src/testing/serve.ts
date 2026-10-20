import { createServer, type IncomingMessage, type Server } from "node:http";

/** Serves a fetch handler over HTTP on a free port, since the adapter calls out with `fetch`. */
export async function serve(
  handle: (request: Request) => Promise<Response>,
): Promise<{ server: Server; origin: string }> {
  const server = createServer(async (req: IncomingMessage, res) => {
    const chunks: Buffer[] = [];
    for await (const chunk of req) chunks.push(chunk as Buffer);
    const body = chunks.length ? Buffer.concat(chunks) : undefined;
    const request = new Request(`http://127.0.0.1${req.url}`, {
      method: req.method ?? "GET",
      headers: req.headers as Record<string, string>,
      ...(body && req.method !== "GET" ? { body } : {}),
    });
    const answered = await handle(request);
    res.writeHead(answered.status, Object.fromEntries(answered.headers));
    res.end(Buffer.from(await answered.arrayBuffer()));
  });
  await new Promise<void>((done) => server.listen(0, "127.0.0.1", done));
  const address = server.address();
  if (!address || typeof address === "string") throw new Error("no port");
  return { server, origin: `http://127.0.0.1:${address.port}` };
}
