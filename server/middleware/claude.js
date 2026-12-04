import Anthropic from "@anthropic-ai/sdk";
import { HttpError } from "../lib/app.js";
import { keyHint, readStoredKey } from "../lib/api-key.js";

export const EFFORTS = ["low", "medium", "high", "xhigh", "max"];
const MODEL_ID = /^claude-[a-z0-9.-]{1,60}$/;
const MODELS_TTL_MS = 10 * 60 * 1000;

/**
 * Gives every task `ctx.ai.ask({ system, prompt })` → { text, model, effort, usage }.
 * With `schema` (a JSON Schema), Claude answers in that shape (structured
 * outputs) and ask() returns { data, model, effort, usage } with the parsed object.
 * `usage` is the response's token counts (input, output, cache reads and writes).
 * Tasks that don't need AI just ignore it. The client is created on first
 * use, so the helper starts (and /v1/health works) without credentials.
 *
 * The model and effort default to the ones given here (BG_MODEL / BG_EFFORT in
 * index.js). A request can choose others with the X-Packrat-Model and
 * X-Packrat-Effort headers (the extension's Insights › AI settings).
 * `ctx.ai.models()` lists the models the API key can use, with their effort levels.
 *
 * The API key: ANTHROPIC_API_KEY from server/.env if set, else the one Packrat saved in the
 * system keychain (lib/api-key.js; the extension asks for it the first time an AI task answers
 * "no_api_key"), else whatever else the SDK finds (an `ant auth login` profile). Call
 * reloadKey() after the saved one changes; keyStatus() says where it came from, never the key.
 */
export function claude({ model: defaultModel = "claude-opus-5-5", effort: defaultEffort = "low" } = {}) {
  let client = null;
  let modelsCache = null; // { at, list }
  let key = { value: "", source: null }; // source: "env" | "keychain" | "keyring" | "file" | null

  async function reloadKey() {
    client = null;
    modelsCache = null;
    const fromEnv = process.env.ANTHROPIC_API_KEY || "";
    if (fromEnv) {
      key = { value: fromEnv, source: "env" };
    } else {
      let stored = null;
      try {
        stored = await readStoredKey();
      } catch (err) {
        console.error(err.message);
      }
      key = stored ? { value: stored.key, source: stored.store } : { value: "", source: null };
    }
    return keyStatus();
  }

  // For /v1/health and the extension's Insights › AI. The last four characters only.
  function keyStatus() {
    return { source: key.source, hint: keyHint(key.value) };
  }

  function getClient() {
    client ??= new Anthropic(key.value ? { apiKey: key.value } : {});
    return client;
  }

  async function ask({ system, prompt, maxTokens = 16000, schema = null, model = defaultModel, effort = defaultEffort }) {
    // Some models take no effort setting (or not this level), and the API rejects it there.
    if (model !== defaultModel) await models().catch(() => null);
    const info = modelsCache && modelsCache.list.find((m) => m.id === model);
    if (info && !info.efforts.includes(effort)) effort = null;
    let response;
    try {
      response = await getClient().beta.messages.create({
        model,
        max_tokens: maxTokens,
        output_config: { ...(effort ? { effort } : {}), ...(schema ? { format: { type: "json_schema", schema } } : {}) },
        // If a safety classifier declines, Anthropic retries on its recommended model.
        // Haiku has no server-side fallback, so it's left off there.
        ...(/haiku/.test(model) ? {} : { betas: ["server-side-fallback-2026-07-01"], fallbacks: "default" }),
        system,
        messages: [{ role: "user", content: prompt }],
      });
    } catch (err) {
      throw toHttpError(err, key.source);
    }

    if (response.stop_reason === "refusal") {
      throw new HttpError(422, "Claude declined this request.");
    }
    const text = response.content
      .filter((block) => block.type === "text")
      .map((block) => block.text)
      .join("")
      .trim();
    if (!text) throw new HttpError(502, "Claude returned an empty answer.");
    const u = response.usage || {};
    const usage = {
      input_tokens: u.input_tokens || 0,
      output_tokens: u.output_tokens || 0,
      cache_read_input_tokens: u.cache_read_input_tokens || 0,
      cache_creation_input_tokens: u.cache_creation_input_tokens || 0,
    };
    const meta = { model: response.model, effort, usage };
    if (!schema) return { text, ...meta };

    if (response.stop_reason === "max_tokens") throw new HttpError(502, "Claude's answer was cut off. Try again.");
    try {
      return { data: JSON.parse(text), ...meta };
    } catch {
      throw new HttpError(502, "Claude's answer wasn't in the expected format. Try again.");
    }
  }

  // Models this API key can use that support structured outputs (analyze-site needs them),
  // in the order the API lists them, each with its effort levels. Cached for a while.
  async function models() {
    if (modelsCache && Date.now() - modelsCache.at < MODELS_TTL_MS) return modelsCache.list;
    const list = [];
    try {
      for await (const m of getClient().models.list()) {
        const caps = m.capabilities;
        if (caps && caps.structured_outputs && caps.structured_outputs.supported === false) continue;
        const effort = caps && caps.effort;
        const efforts = effort && effort.supported ? EFFORTS.filter((level) => effort[level] && effort[level].supported) : [];
        list.push({ id: m.id, name: m.display_name || m.id, efforts });
      }
    } catch (err) {
      throw toHttpError(err, key.source);
    }
    modelsCache = { at: Date.now(), list };
    return list;
  }

  const middleware = async (ctx, next) => {
    const requested = (name) => String(ctx.req.headers[name] || "").trim();
    const model = requested("x-packrat-model") || defaultModel;
    const effort = requested("x-packrat-effort") || defaultEffort;
    if (!MODEL_ID.test(model)) throw new HttpError(400, "That isn't a valid model name.");
    if (!EFFORTS.includes(effort)) throw new HttpError(400, `Effort must be one of: ${EFFORTS.join(", ")}.`);
    ctx.ai = {
      ask: (options) => ask({ ...options, model, effort }),
      models,
      model,
      effort,
      defaults: { model: defaultModel, effort: defaultEffort },
      keyStatus,
      reloadKey,
    };
    await next();
  };
  // index.js loads the key before listening and reports keyStatus() in /v1/health.
  middleware.reloadKey = reloadKey;
  middleware.keyStatus = keyStatus;
  return middleware;
}

// `source`: where the key came from (keyStatus). Codes the extension acts on: "no_api_key" and
// "bad_api_key" open its API key box, so they're only used when a key pasted there would fix it.
function toHttpError(err, source) {
  if (err instanceof Anthropic.AuthenticationError || err instanceof Anthropic.PermissionDeniedError) {
    if (source === "env") return new HttpError(502, "Anthropic rejected the API key in server/.env (ANTHROPIC_API_KEY).");
    if (source) return new HttpError(502, "Anthropic no longer accepts the saved API key. Paste a new one.", "bad_api_key");
    return new HttpError(502, "Anthropic rejected the credentials the helper found.");
  }
  if (err instanceof Anthropic.RateLimitError) {
    return new HttpError(429, "Anthropic rate limit reached. Try again in a minute.");
  }
  if (err instanceof Anthropic.APIConnectionError) {
    return new HttpError(502, "Couldn't reach the Anthropic API.");
  }
  if (err instanceof Anthropic.APIError) {
    return new HttpError(502, `Anthropic API error ${err.status ?? ""}: ${err.message}`.trim());
  }
  // Raised before any request is sent, e.g. no credentials found.
  if (err instanceof Anthropic.AnthropicError || /authentication|credential/i.test(String(err && err.message))) {
    if (/authentication|credential/i.test(err.message)) {
      return new HttpError(503, "There's no Anthropic API key yet. Add yours to use AI.", "no_api_key");
    }
    console.error(err);
    return new HttpError(502, `Anthropic client error: ${err.message}`);
  }
  return err;
}
