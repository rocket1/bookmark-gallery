/**
 * Quits the helper after `minutes` without a request, so one the extension
 * started (server/launcher) doesn't run forever. `minutes` 0 or unset: never.
 * A request still running when the time is up postpones it.
 *
 * Put it after the security middleware so only accepted requests count.
 */
export function idleShutdown({ minutes, onIdle }) {
  if (!(minutes > 0)) return (ctx, next) => next();
  const ms = minutes * 60_000;
  let active = 0;
  let timer = null;
  const arm = () => {
    clearTimeout(timer);
    timer = setTimeout(() => (active ? arm() : onIdle()), ms);
  };
  arm();

  return async (ctx, next) => {
    active += 1;
    try {
      await next();
    } finally {
      active -= 1;
      arm();
    }
  };
}
