import { ZodError } from "zod";

// An error a route answers with its own status and message, such as 401 or 403.
export class HttpError extends Error {
  readonly status: number;

  constructor(status: number, message: string) {
    super(message);
    this.name = "HttpError";
    this.status = status;
  }
}

// The JSON error response for a route. HttpError and invalid input say what went wrong; anything else
// is logged and answered with a generic 500, so internals never reach the client.
export function errorResponse(error: unknown, fallback = "Something went wrong. Try again."): Response {
  if (error instanceof HttpError) return Response.json({ error: error.message }, { status: error.status });
  if (error instanceof ZodError) {
    const issue = error.issues[0];
    return Response.json({ error: "Invalid request" + (issue ? ": " + (issue.path.join(".") || "body") + " " + issue.message : ".") }, { status: 400 });
  }
  console.error(error);
  return Response.json({ error: fallback }, { status: 500 });
}

// JSON with bigints as decimal strings (circuit IDs, deadlines and typed-data numbers).
export function jsonResponse(value: unknown, init: ResponseInit = {}): Response {
  const headers = new Headers(init.headers);
  headers.set("content-type", "application/json");
  return new Response(JSON.stringify(value, (_key, item) => (typeof item === "bigint" ? item.toString() : item)), { ...init, headers });
}

// The same limit as the MCP endpoint. Uploaded files go through the studio's own route.
export const MAX_JSON_BYTES = 1_000_000;

// A JSON body of at most MAX_JSON_BYTES: a larger one is refused with 413, whatever length it declares,
// and reading stops as soon as it passes the limit.
export async function readJson(request: Request, invalid = "Send a JSON body."): Promise<unknown> {
  const tooLarge = () => new HttpError(413, "The request body is too large.");
  if (Number(request.headers.get("content-length")) > MAX_JSON_BYTES) throw tooLarge();
  const chunks: Uint8Array[] = [];
  let size = 0;
  if (request.body) {
    const reader = request.body.getReader();
    for (;;) {
      const { done, value } = await reader.read();
      if (done) break;
      size += value.byteLength;
      if (size > MAX_JSON_BYTES) {
        await reader.cancel();
        throw tooLarge();
      }
      chunks.push(value);
    }
  }
  const bytes = new Uint8Array(size);
  let offset = 0;
  for (const chunk of chunks) {
    bytes.set(chunk, offset);
    offset += chunk.byteLength;
  }
  try {
    return JSON.parse(new TextDecoder().decode(bytes));
  } catch {
    throw new HttpError(400, invalid);
  }
}
