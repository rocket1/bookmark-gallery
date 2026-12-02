import Anthropic from "@anthropic-ai/sdk";
import { HttpError } from "../lib/app.js";

/**
 * Gives every task `ctx.ai.ask({ system, prompt })` → { text, model }.
 * With `schema` (a JSON Schema), Claude answers in that shape (structured
 * outputs) and ask() returns { data, model } with the parsed object.
 * Tasks that don't need AI just ignore it. The client is created on first
 * use, so the helper starts (and /v1/health works) without credentials.
 *
 * Credentials come from the environment: ANTHROPIC_API_KEY (see server/.env.example),
 * or an `ant auth login` profile.
 */
export function claude({ model = "claude-opus-5-5", effort = "low" } = {}) {
  let client = null;

  async function ask({ system, prompt, maxTokens = 16000, schema = null }) {
    let response;
    try {
      client ??= new Anthropic();
      response = await client.beta.messages.create({
        model,
        max_tokens: maxTokens,
        output_config: { effort, ...(schema ? { format: { type: "json_schema", schema } } : {}) },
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
    if (!schema) return { text, model: response.model };

    if (response.stop_reason === "max_tokens") throw new HttpError(502, "Claude's answer was cut off. Try again.");
    try {
      return { data: JSON.parse(text), model: response.model };
    } catch {
      throw new HttpError(502, "Claude's answer wasn't in the expected format. Try again.");
    }
  }

  return async (ctx, next) => {
    ctx.ai = { ask, model };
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
