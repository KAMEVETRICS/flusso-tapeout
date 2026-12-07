import { existsSync, readFileSync } from "node:fs";
import path from "node:path";
import process from "node:process";
import OpenAI from "openai";
import { createOpenRouterClient, isOpenRouterConfigured, textModel } from "./openrouter";

// Chooses who answers Flusso's text model calls. Meterless Nightshift is the primary provider: a
// local OpenAI-compatible runtime (Meterless Runtime 0.90 contract) that routes to the fleet the
// machine has, including NVIDIA Nemotron on NVIDIA's hosted endpoints. OpenRouter is the fallback
// when no Nightshift runtime is configured.

// Environment variables, passed in so tests can supply their own.
export type Env = Record<string, string | undefined>;

export const METERLESS_DEFAULT_BASE_URL = "http://127.0.0.1:8088/v1";
// The campaign stages need large structured answers; meterless/auto can route them to a small
// model, so they ask Nightshift for Nemotron 3 Ultra by name unless METERLESS_MODEL says otherwise.
const METERLESS_DEFAULT_MODEL = "nvidia/nemotron-3-ultra-550b-a55b";
// The contract asks for at least 180 s; a campaign stage on Nemotron 3 Ultra can run past that,
// so the default is 10 minutes (METERLESS_TIMEOUT_MS overrides it).
const METERLESS_TIMEOUT_MS = 600_000;
// Stable lowercase id the runtime uses to keep this app's requests apart.
export const METERLESS_APP_ID = "flusso";
// The evidence agent runs on Nemotron 3 Ultra, through Nightshift or OpenRouter.
const NEMOTRON_AGENT_MODEL = "nvidia/nemotron-3-ultra-550b-a55b";

export type TextProvider = {
  id: "meterless" | "openrouter";
  label: string;
  client: OpenAI;
  // Model (or Meterless routing mode) for the campaign pipeline stages.
  model: string;
  // Model for the evidence-planning reasoning agent.
  agentModel: string;
};

// Accepts a pasted URL with or without a scheme, /v1, /v1/chat/completions, /v1/models, or
// /healthz, and returns <host>/v1 without ever producing /v1/v1.
export function normalizeMeterlessBaseUrl(raw: string) {
  const trimmed = raw.trim();
  const withScheme = /^[a-z]+:\/\//i.test(trimmed) ? trimmed : "http://" + trimmed;
  const url = new URL(withScheme);
  return url.protocol + "//" + url.host + "/v1";
}

// The runtime token: METERLESS_RUNTIME_TOKEN when set, otherwise the proxy-token file the Windows
// runtime writes to %LOCALAPPDATA%\ai.meterless.runtime, so a local Nightshift needs no copying.
export function meterlessToken(env: Env = process.env) {
  const fromEnv = env.METERLESS_RUNTIME_TOKEN?.trim();
  if (fromEnv) return fromEnv;
  if (!env.LOCALAPPDATA) return "";
  const file = path.join(env.LOCALAPPDATA, "ai.meterless.runtime", "proxy-token");
  return existsSync(file) ? readFileSync(file, "utf8").trim() : "";
}

export function isMeterlessConfigured(env: Env = process.env) {
  const token = meterlessToken(env);
  return Boolean(token && token !== "rt-local");
}

export function meterlessHeaders() {
  return { "meterless-app": METERLESS_APP_ID, "meterless-scope": "user" };
}

export function createMeterlessClient(env: Env = process.env) {
  const token = meterlessToken(env);
  if (!token || token === "rt-local") {
    throw new Error("No Nightshift runtime token: start Nightshift, or copy the token from Setup > Providers into METERLESS_RUNTIME_TOKEN.");
  }
  return new OpenAI({
    apiKey: token,
    baseURL: normalizeMeterlessBaseUrl(env.METERLESS_BASE_URL || METERLESS_DEFAULT_BASE_URL),
    timeout: Number(env.METERLESS_TIMEOUT_MS || METERLESS_TIMEOUT_MS),
    defaultHeaders: meterlessHeaders()
  });
}

// FLUSSO_TEXT_PROVIDER: "auto" (the default) prefers a configured Nightshift; "openrouter" never
// uses Nightshift, even when its token file exists; "meterless" always does.
function chosenTextProvider(env: Env): TextProvider["id"] {
  const choice = env.FLUSSO_TEXT_PROVIDER?.trim().toLowerCase() || "auto";
  if (choice === "openrouter" || choice === "meterless") return choice;
  if (choice !== "auto") throw new Error("FLUSSO_TEXT_PROVIDER must be auto, openrouter or meterless, not \"" + choice + "\".");
  return isMeterlessConfigured(env) ? "meterless" : "openrouter";
}

export function isTextProviderConfigured(env: Env = process.env) {
  const choice = env.FLUSSO_TEXT_PROVIDER?.trim().toLowerCase() || "auto";
  if (choice === "auto") return isMeterlessConfigured(env) || isOpenRouterConfigured(env);
  return chosenTextProvider(env) === "meterless" ? isMeterlessConfigured(env) : isOpenRouterConfigured(env);
}

// The model that writes the campaign and its claims.
function mainTextModel(env: Env) {
  return chosenTextProvider(env) === "meterless" ? env.METERLESS_MODEL?.trim() || METERLESS_DEFAULT_MODEL : textModel(env);
}

function agentModel(env: Env) {
  // Pinned to Nemotron 3 Ultra by default; on Nightshift, meterless/auto may route a step to a smaller model.
  return (chosenTextProvider(env) === "meterless" ? env.METERLESS_AGENT_MODEL : env.FLUSSO_AGENT_MODEL)?.trim() || NEMOTRON_AGENT_MODEL;
}

// The models a run would use, without connecting: the writer, the planning agent and the second model.
export function modelsInUse(env: Env = process.env) {
  return { provider: chosenTextProvider(env), writer: mainTextModel(env), agent: agentModel(env), second: env.SECOND_MODEL?.trim() || "" };
}

export function textProvider(env: Env = process.env): TextProvider {
  if (chosenTextProvider(env) === "meterless") {
    return {
      id: "meterless",
      label: "Meterless Nightshift",
      client: createMeterlessClient(env),
      model: mainTextModel(env),
      agentModel: agentModel(env)
    };
  }
  return {
    id: "openrouter",
    label: "OpenRouter",
    client: createOpenRouterClient(env),
    model: mainTextModel(env),
    agentModel: agentModel(env)
  };
}

// "anthropic/claude-sonnet-5.5" -> "anthropic"; OpenRouter's "~" (latest) prefix doesn't count.
const modelVendor = (model: string) => model.replace(/^~/, "").split("/")[0].trim().toLowerCase();

// The second, independent model of the correctness checks (spec §6.5): SECOND_MODEL on OpenRouter,
// from a different provider than the main model so the two don't share blind spots.
export function secondModelProvider(env: Env = process.env): TextProvider {
  const model = env.SECOND_MODEL?.trim();
  if (!model) throw new Error("SECOND_MODEL is not set. Name an OpenRouter model from a different provider than the main model, such as anthropic/claude-sonnet-5.5.");
  const main = mainTextModel(env);
  if (modelVendor(model) === modelVendor(main)) {
    throw new Error("SECOND_MODEL (" + model + ") must come from a different provider than the main model (" + main + ").");
  }
  return { id: "openrouter", label: "OpenRouter (second opinion)", client: createOpenRouterClient(env), model, agentModel: model };
}
