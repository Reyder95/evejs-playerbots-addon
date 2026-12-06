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

// Reasoning models (qwen3, deepseek-r1, ...) think before they answer: on
// Ollama the thinking takes the token budget (a 64-token chat line came back
// empty) and the time. The brain asks them not to think (BRAIN_THINK=1 lets
// them), and drops any thinking that still comes back in the text.
const THINKING_MODELS = /qwen3|deepseek-r1|qwq|magistral|gpt-oss|reasoning|cogito|exaone-deep/i;
function thinkOff(model) {
  return String(process.env.BRAIN_THINK || "").trim() !== "1" && THINKING_MODELS.test(String(model || ""));
}
function withoutThinking(text) {
  return String(text || "").replace(/<think>[\s\S]*?<\/think>/gi, "").replace(/^[\s\S]*?<\/think>/i, "").trim();
}
// An Ollama request with think: false; an Ollama too old (or a model) that
// refuses the field is asked again without it.
async function ollamaRequest(target, path, body, timeoutMs) {
  if (!thinkOff(body.model)) return request(target, path, body, timeoutMs);
  try {
    return await request(target, path, { ...body, think: false }, timeoutMs);
  } catch (error) {
    // Ollama answers 400 to a field it (or the model) does not take.
    const refused = Number(error && (error.status ?? error.statusCode)) === 400 || /think/i.test(String(error && error.message || ""));
    if (!refused) throw error;
    return request(target, path, body, timeoutMs);
  }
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
    return withoutThinking(choice && choice.message && choice.message.content);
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
  const result = await ollamaRequest(target, "/api/generate", {
    model: options.model,
    prompt,
    ...(system ? { system } : {}),
    stream: false,
    ...(options.json ? { format: "json" } : {}),
    options: { num_predict: maxTokens, temperature },
    ...(options.keepAlive ? { keep_alive: options.keepAlive } : {}),
  }, options.timeoutMs);
  return withoutThinking(result && result.response);
}

// The models a server offers, with sizes where it says (Ollama only). With
// options.capabilities an Ollama server is asked what each model can do
// (/api/show): tools: true marks a model that can call the bots' game tools
// (fleet up, share a location, change fits); null means the server did not say.
async function listModels(target, timeoutMs = 8_000, options = {}) {
  const provider = target.provider || "ollama";
  if (provider === "ollama") {
    const tags = await request(target, "/api/tags", undefined, timeoutMs, "GET");
    const models = (tags.models || []).map((m) => ({ name: String(m.name || m.model || ""), size: Number(m.size) || 0, tools: null })).filter((m) => m.name);
    if (options.capabilities) {
      await Promise.all(models.slice(0, 60).map(async (model) => {
        try {
          const shown = await request(target, "/api/show", { model: model.name }, timeoutMs);
          if (Array.isArray(shown && shown.capabilities)) model.tools = shown.capabilities.includes("tools");
          else if (typeof (shown && shown.template) === "string") model.tools = /\.Tools\b|tool_call|<tools>/i.test(shown.template);
        } catch (_) { model.tools = null; }
      }));
    }
    return models;
  }
  const listed = await request(target, provider === "anthropic" ? "/v1/models" : "/models", undefined, timeoutMs, "GET");
  return (listed.data || listed.models || []).map((m) => ({ name: String(m.id || m.name || ""), size: 0 })).filter((m) => m.name);
}

// A chat turn that may call tools. options: { system, prompt, model, tools
// ([{ name, description, parameters }]), maxTokens, temperature, timeoutMs,
// keepAlive }. Returns { text, toolCalls: [{ name, arguments }] }. The Claude
// API and OpenAI-compatible servers take the same tool list.
async function chatWithTools(target, options) {
  const provider = target.provider || "ollama";
  const maxTokens = Math.max(1, Math.trunc(Number(options.maxTokens) || 96));
  const temperature = Number.isFinite(Number(options.temperature)) ? Number(options.temperature) : 0.7;
  const system = String(options.system || "");
  const prompt = String(options.prompt || "");
  const tools = Array.isArray(options.tools) ? options.tools : [];
  const parseArgs = (value) => {
    if (value && typeof value === "object") return value;
    try { return JSON.parse(String(value || "{}")); } catch (_) { return {}; }
  };
  if (provider === "anthropic") {
    const result = await request(target, "/v1/messages", {
      model: options.model, max_tokens: maxTokens, temperature: Math.min(1, temperature),
      ...(system ? { system } : {}),
      messages: [{ role: "user", content: prompt }],
      ...(tools.length ? { tools: tools.map((tool) => ({ name: tool.name, description: tool.description, input_schema: tool.parameters })) } : {}),
    }, options.timeoutMs);
    const parts = result && Array.isArray(result.content) ? result.content : [];
    return {
      text: parts.filter((part) => part && part.type === "text").map((part) => part.text).join(""),
      toolCalls: parts.filter((part) => part && part.type === "tool_use").map((part) => ({ name: String(part.name), arguments: parseArgs(part.input) })),
    };
  }
  const messages = [...(system ? [{ role: "system", content: system }] : []), { role: "user", content: prompt }];
  const openaiTools = tools.map((tool) => ({ type: "function", function: { name: tool.name, description: tool.description, parameters: tool.parameters } }));
  if (provider === "openai") {
    const result = await request(target, "/chat/completions", {
      model: options.model, messages, max_tokens: maxTokens, temperature, ...(openaiTools.length ? { tools: openaiTools } : {}),
    }, options.timeoutMs);
    const message = (result && Array.isArray(result.choices) && result.choices[0] && result.choices[0].message) || {};
    return {
      text: String(message.content || ""),
      toolCalls: (message.tool_calls || []).map((call) => ({ name: String(call.function && call.function.name || ""), arguments: parseArgs(call.function && call.function.arguments) })),
    };
  }
  const result = await ollamaRequest(target, "/api/chat", {
    model: options.model, messages, stream: false,
    ...(openaiTools.length ? { tools: openaiTools } : {}),
    options: { num_predict: maxTokens, temperature },
    ...(options.keepAlive ? { keep_alive: options.keepAlive } : {}),
  }, options.timeoutMs);
  const message = (result && result.message) || {};
  return {
    text: withoutThinking(message.content),
    toolCalls: (message.tool_calls || []).map((call) => ({ name: String(call.function && call.function.name || ""), arguments: parseArgs(call.function && call.function.arguments) })),
  };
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

module.exports = { DEFAULT_URLS, PROVIDERS, ProviderError, baseUrl, chatWithTools, generate, headersFor, listModels, parseJSON, thinkOff, withoutThinking };
