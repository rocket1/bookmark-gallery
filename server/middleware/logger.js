// One line per request: method, path, status, time taken.
export function logger() {
  return async (ctx, next) => {
    const started = performance.now();
    // Log on "finish" so errors (answered after the chain unwinds) show their real status.
    ctx.res.once("finish", () => {
      const ms = Math.round(performance.now() - started);
      console.log(`${new Date().toLocaleTimeString()} ${ctx.method} ${ctx.path} → ${ctx.res.statusCode} (${ms} ms)`);
    });
    await next();
  };
}
