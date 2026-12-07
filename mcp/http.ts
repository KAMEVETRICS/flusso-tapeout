// The MCP endpoint over HTTP: POST /mcp with Authorization: Bearer flk_…, stateless (a fresh server and
// transport per request, so any number of instances can serve it).
import { Buffer } from "node:buffer";
import type { IncomingMessage, ServerResponse } from "node:http";
import { StreamableHTTPServerTransport } from "@modelcontextprotocol/sdk/server/streamableHttp.js";
import { createFlussoMcpServer, type McpContext, type McpDeps } from "./tools";

const MAX_BODY_BYTES = 1_000_000;
const KEY_PATTERN = /^Bearer (flk_[A-Za-z0-9_-]{43})$/;

function send(res: ServerResponse, status: number, body: object, headers: Record<string, string> = {}) {
  res.writeHead(status, { "content-type": "application/json", ...headers }).end(JSON.stringify(body));
}

async function readJsonBody(req: IncomingMessage): Promise<unknown> {
  const chunks: Buffer[] = [];
  let size = 0;
  for await (const chunk of req) {
    size += (chunk as Buffer).length;
    if (size > MAX_BODY_BYTES) throw new Error("request body too large");
    chunks.push(chunk as Buffer);
  }
  return JSON.parse(Buffer.concat(chunks).toString("utf8") || "null");
}

export function createMcpHttpHandler(options: { resolveApiKey(key: string): Promise<McpContext | null>; deps: McpDeps }) {
  return async (req: IncomingMessage, res: ServerResponse) => {
    try {
      const path = new URL(req.url ?? "/", "http://localhost").pathname;
      if (path !== "/mcp") return send(res, 404, { error: "The MCP endpoint is /mcp." });
      const key = KEY_PATTERN.exec(req.headers.authorization ?? "")?.[1];
      const ctx = key ? await options.resolveApiKey(key) : null;
      if (!ctx) return send(res, 401, { error: "Send Authorization: Bearer <your Flusso API key>." }, { "www-authenticate": "Bearer realm=\"flusso\"" });
      if (req.method !== "POST") return send(res, 405, { error: "This endpoint is stateless: POST JSON-RPC to it." }, { allow: "POST" });
      let body: unknown;
      try {
        body = await readJsonBody(req);
      } catch {
        return send(res, 400, { error: "Send a JSON-RPC body of at most 1 MB." });
      }
      const server = createFlussoMcpServer(ctx, options.deps);
      const transport = new StreamableHTTPServerTransport({ sessionIdGenerator: undefined, enableJsonResponse: true });
      res.on("close", () => {
        void transport.close();
        void server.close();
      });
      await server.connect(transport);
      await transport.handleRequest(req, res, body);
    } catch (error) {
      console.error("Flusso MCP: " + (error instanceof Error ? error.stack ?? error.message : String(error)));
      if (!res.headersSent) send(res, 500, { error: "Internal error." });
    }
  };
}
