import Anthropic from "@anthropic-ai/sdk";
import { HttpError } from "../lib/app.js";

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
 * Credentials come from the environment: ANTHROPIC_API_KEY (see server/.env.example),
 * or an `ant auth login` profile.
 */
export function claude({ model: defaultModel = "claude-opus-5-5", effort: defaultEffort = "low" } = {}) {
  let client = null;
  let modelsCache = null; // { at, list }

  async function ask({ system, prompt, maxTokens = 16000, schema = null, model = defaultModel, effort = defaultEffort }) {
    // Some models take no effort setting (or not this level), and the API rejects it there.
    if (model !== defaultModel) await models().catch(() => null);
    const info = modelsCache && modelsCache.list.find((m) => m.id === model);
    if (info && !info.efforts.includes(effort)) effort = null;
    let response;
    try {
      client ??= new Anthropic();
      response = await client.beta.messages.create({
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
      throw toHttpError(err);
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
      client ??= new Anthropic();
      for await (const m of client.models.list()) {
        const caps = m.capabilities;
        if (caps && caps.structured_outputs && caps.structured_outputs.supported === false) continue;
        const effort = caps && caps.effort;
        const efforts = effort && effort.supported ? EFFORTS.filter((level) => effort[level] && effort[level].supported) : [];
        list.push({ id: m.id, name: m.display_name || m.id, efforts });
      }
    } catch (err) {
      throw toHttpError(err);
    }
    modelsCache = { at: Date.now(), list };
    return list;
  }

  return async (ctx, next) => {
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
    };
    await next();
  };
}

function toHttpError(err) {
  if (err instanceof Anthropic.AuthenticationError || err instanceof Anthropic.PermissionDeniedError) {
    return new HttpError(502, "Anthropic rejected the credentials. Check ANTHROPIC_API_KEY in server/.env.");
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
    console.error(err);
    return new HttpError(502, /authentication|credential/i.test(err.message)
      ? "No Anthropic credentials found. Set ANTHROPIC_API_KEY in server/.env."
      : `Anthropic client error: ${err.message}`);
  }
  return err;
}
