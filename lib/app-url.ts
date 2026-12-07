import process from "node:process";

// Flusso's public address. Sign-in messages are bound to its host, so it comes from configuration and
// never from a request's Host header, which a client can set.
export function appUrl(): URL {
  const base = process.env.PUBLIC_BASE_URL?.trim();
  if (!base) throw new Error("PUBLIC_BASE_URL is not set: add Flusso's public address, such as https://flusso.example, to the environment.");
  return new URL(base);
}
