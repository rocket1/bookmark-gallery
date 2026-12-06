// One line per request: method, path, status, time taken. `quiet(ctx)` true: not logged when it
// succeeds (polls like video-status, which come every second while a video downloads).
export function logger({ quiet = () => false } = {}) {
  return async (ctx, next) => {
    const started = performance.now();
    // Log on "finish" so errors (answered after the chain unwinds) show their real status.
    ctx.res.once("finish", () => {
      if (ctx.res.statusCode < 400 && quiet(ctx)) return;
      const ms = Math.round(performance.now() - started);
      console.log(`${new Date().toLocaleTimeString()} ${ctx.method} ${ctx.path} → ${ctx.res.statusCode} (${ms} ms)`);
    });
    await next();
  };
}
