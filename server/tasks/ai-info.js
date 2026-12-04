// POST /v1/tasks/ai-info
//
// Input: {} (nothing)
// Output: { defaults: { model, effort }, models: [{ id, name, efforts: [...] }], efforts: [all levels], error?, code? }
// For the extension's Insights › AI settings. Listing models costs no tokens; it needs credentials, so
// without them `models` is empty and `error` says why.
import { EFFORTS } from "../middleware/claude.js";

export async function aiInfo(input, ctx) {
  const answer = { defaults: ctx.ai.defaults, efforts: EFFORTS, models: [] };
  try {
    answer.models = await ctx.ai.models();
  } catch (err) {
    answer.error = err && err.message ? err.message : "Couldn't list the models.";
    if (err && err.code) answer.code = err.code; // "no_api_key": the extension offers to add one
  }
  return answer;
}
