// POST /v1/tasks/reload-key
//
// Input: {} (nothing)
// Output: { key: { source, hint } }  (where the key comes from, and its last four characters)
// The extension calls this after the launcher saved or removed the API key (Insights › AI),
// so a running helper picks the change up. It re-reads the key; nothing is sent anywhere.
export async function reloadKey(input, ctx) {
  return { key: await ctx.ai.reloadKey() };
}
