// Source archiving (spec §6.5). Each cited source is captured by the Internet Archive's Save Page
// Now, and the receipt records the snapshot link with a hash of the quoted section. Archiving is
// best effort: a failed capture leaves the snapshot missing and the hash in place.
import { createHash } from "node:crypto";
import process from "node:process";
import type { Hex } from "viem";
import type { Env } from "../model-provider";
import { normalizeForMatch } from "../text-match";

const SAVE_URL = "https://web.archive.org/save";
const ARCHIVE_ORIGIN = "https://web.archive.org";
const REQUEST_TIMEOUT_MS = 30_000;
// An anonymous capture answers only when the page is saved, which can take a minute or two.
const ANONYMOUS_TIMEOUT_MS = 120_000;
const POLL_MS = 5_000;
const MAX_POLLS = 24;

export type ArchiveOptions = {
  env?: Env;
  sleep?: (ms: number) => Promise<void>;
  log?: (message: string) => void;
};

// SHA-256 of the normalised section text, so formatting differences between fetches don't change it.
export function sectionHash(sectionText: string): Hex {
  return ("0x" + createHash("sha256").update(normalizeForMatch(sectionText), "utf8").digest("hex")) as Hex;
}

// The snapshot URL, or null when the capture failed. Never throws; each failure is logged.
export async function archiveUrl(url: string, fetchImpl: typeof fetch = fetch, options: ArchiveOptions = {}): Promise<string | null> {
  const env = options.env ?? process.env;
  const log = options.log ?? ((message: string) => console.warn("[archive] " + message));
  const sleep = options.sleep ?? ((ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms)));
  try {
    const access = env.ARCHIVE_ACCESS_KEY?.trim();
    const secret = env.ARCHIVE_SECRET_KEY?.trim();
    return access && secret
      ? await saveWithKeys(url, "LOW " + access + ":" + secret, fetchImpl, sleep)
      : await saveAnonymously(url, fetchImpl);
  } catch (error) {
    log(url + ": " + (error instanceof Error ? error.message : String(error)));
    return null;
  }
}

// The authenticated SPN2 API: start a capture job, then poll it until the snapshot exists.
async function saveWithKeys(url: string, authorization: string, fetchImpl: typeof fetch, sleep: (ms: number) => Promise<void>) {
  const headers = { Accept: "application/json", Authorization: authorization };
  const started = await fetchImpl(SAVE_URL, { method: "POST", headers, body: new URLSearchParams({ url }), signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS) });
  if (!started.ok) throw new Error("Save Page Now answered HTTP " + started.status);
  const job = await started.json() as { job_id?: string; message?: string };
  if (!job.job_id) throw new Error("Save Page Now started no capture" + (job.message ? ": " + job.message : ""));

  for (let poll = 0; poll < MAX_POLLS; poll += 1) {
    await sleep(POLL_MS);
    const response = await fetchImpl(SAVE_URL + "/status/" + encodeURIComponent(job.job_id), { headers, signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS) });
    if (!response.ok) throw new Error("Save Page Now status answered HTTP " + response.status);
    const status = await response.json() as { status?: string; timestamp?: string; original_url?: string; message?: string };
    if (status.status === "success" && status.timestamp) return ARCHIVE_ORIGIN + "/web/" + status.timestamp + "/" + (status.original_url || url);
    if (status.status === "error") throw new Error("the capture failed" + (status.message ? ": " + status.message : ""));
  }
  throw new Error("the capture was still pending after " + MAX_POLLS + " checks");
}

// Without keys: GET /save/<url>, which answers with the snapshot's location once it is saved.
async function saveAnonymously(url: string, fetchImpl: typeof fetch) {
  const response = await fetchImpl(SAVE_URL + "/" + url, { signal: AbortSignal.timeout(ANONYMOUS_TIMEOUT_MS) });
  if (!response.ok) throw new Error("Save Page Now answered HTTP " + response.status);
  const location = response.headers.get("content-location");
  if (location) return new URL(location, ARCHIVE_ORIGIN).toString();
  if (/^https:\/\/web\.archive\.org\/web\/\d{14}/.test(response.url)) return response.url;
  throw new Error("Save Page Now gave no snapshot location");
}
