// POST /v1/tasks/shutdown — Insights' "Stop helper" button.
//
// Input: nothing. Output: { stopping: true }, then the helper exits.
// Only the extension (or a local tool) gets this far: see middleware/security.js.

export function shutdown({ onStop }) {
  return async (input, ctx) => {
    // Answer first. The logger's "finish" listener was added earlier, so it logs this request before we go.
    ctx.res.once("finish", onStop);
    return { stopping: true };
  };
}
