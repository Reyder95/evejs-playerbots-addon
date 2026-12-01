"use strict";

// Where the brain's words come from. One function per provider, all with the
// same shape, so the rest of the brain does not care which one is chosen on
// the dashboard:
//   ollama     a local or remote Ollama (or Open WebUI's Ollama proxy)
//   openai     any OpenAI-compatible chat API (OpenAI, vLLM, LM Studio,
//              llama.cpp server, OpenRouter...): {url}/chat/completions
//   anthropic  the Claude API: {url}/v1/messages
// The API key is sent only to the address it was saved with, and never
// returned to the dashboard or written to logs.

const DEFAULT_URLS = Object.freeze({
  openai: "https://api.openai.com/v1",
  anthropic: "https://api.anthropic.com",
});
const PROVIDERS = Object.freeze(["ollama", "openai", "anthropic"]);
const ANTHROPIC_VERSION = "2023-06-01";

class ProviderError extends Error {
  constructor(message, status = 0) {
    super(message);
    this.status = status;
  }
}

function trimUrl(value) {
  return String(value || "").trim().replace(/\/+$/, "");
}

function baseUrl(target) {
  const provider = PROVIDERS.includes(target.provider) ? target.provider : "ollama";
  return trimUrl(target.url) || DEFAULT_URLS[provider] || "";
}

function headersFor(target) {
  const key = String(target.apiKey || "").trim();
  if (target.provider === "anthropic") {
    return { "content-type": "application/json", "anthropic-version": ANTHROPIC_VERSION, ...(key ? { "x-api-key": key } : {}) };
  }
  return { "content-type": "application/json", ...(key ? { authorization: `Bearer ${key}` } : {}) };
}

async function request(target, path, body, timeoutMs, method = "POST") {
  const response = await fetch(`${baseUrl(target)}${path}`, {
    method,
    headers: headersFor(target),
    ...(body === undefined ? {} : { body: JSON.stringify(body) }),
    signal: AbortSignal.timeout(Math.max(500, Number(timeoutMs) || 30_000)),
  });
  if (!response.ok) {
    const hint = response.status === 401 || response.status === 403 ? " (check the API key)" : "";
    throw new ProviderError(`${target.provider || "ollama"} ${response.status}${hint}`, response.status);
  }
  return response.json();
}

// One completion. options: { system, prompt, model, maxTokens, temperature,
// json, timeoutMs, keepAlive }. Returns the text.
async function generate(target, options) {
  const provider = target.provider || "ollama";
  const maxTokens = Math.max(1, Math.trunc(Number(options.maxTokens) || 64));
  const temperature = Number.isFinite(Number(options.temperature)) ? Number(options.temperature) : 0.7;
  const system = String(options.system || "");
  const prompt = String(options.prompt || "");
  if (provider === "openai") {
    const result = await request(target, "/chat/completions", {
      model: options.model,
      messages: [...(system ? [{ role: "system", content: system }] : []), { role: "user", content: prompt }],
      max_tokens: maxTokens,
      temperature,
    }, options.timeoutMs);
    const choice = result && Array.isArray(result.choices) ? result.choices[0] : null;
    return String(choice && choice.message && choice.message.content || "");
  }
  if (provider === "anthropic") {
    const result = await request(target, "/v1/messages", {
      model: options.model,
      max_tokens: maxTokens,
      temperature: Math.min(1, temperature),
      ...(system ? { system } : {}),
      messages: [{ role: "user", content: prompt }],
    }, options.timeoutMs);
    return (result && Array.isArray(result.content) ? result.content : [])
      .filter((part) => part && part.type === "text").map((part) => part.text).join("");
  }
  const result = await request(target, "/api/generate", {
    model: options.model,
    prompt,
    ...(system ? { system } : {}),
    stream: false,
    ...(options.json ? { format: "json" } : {}),
    options: { num_predict: maxTokens, temperature },
    ...(options.keepAlive ? { keep_alive: options.keepAlive } : {}),
  }, options.timeoutMs);
  return String(result && result.response || "");
}

// The models a server offers, with sizes where it says (Ollama only).
async function listModels(target, timeoutMs = 8_000) {
  const provider = target.provider || "ollama";
  if (provider === "ollama") {
    const tags = await request(target, "/api/tags", undefined, timeoutMs, "GET");
    return (tags.models || []).map((m) => ({ name: String(m.name || m.model || ""), size: Number(m.size) || 0 })).filter((m) => m.name);
  }
  const listed = await request(target, provider === "anthropic" ? "/v1/models" : "/models", undefined, timeoutMs, "GET");
  return (listed.data || listed.models || []).map((m) => ({ name: String(m.id || m.name || ""), size: 0 })).filter((m) => m.name);
}

// The first JSON object in a model's answer (APIs without a JSON mode wrap
// it in prose or code fences now and then).
function parseJSON(text) {
  const value = String(text || "").trim();
  try { return JSON.parse(value); } catch (_) { /* look inside */ }
  const start = value.indexOf("{");
  const end = value.lastIndexOf("}");
  if (start < 0 || end <= start) return null;
  try { return JSON.parse(value.slice(start, end + 1)); } catch (_) { return null; }
}

module.exports = { DEFAULT_URLS, PROVIDERS, ProviderError, baseUrl, generate, headersFor, listModels, parseJSON };
