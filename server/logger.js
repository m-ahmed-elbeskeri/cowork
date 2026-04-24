// Minimal zero-dependency structured logger.
// Emits one JSON object per line to stderr with { level, ts, msg, ...ctx }.
// Errors are normalized to { message, stack, name } so stack traces survive JSON.stringify.

const LEVELS = { debug: 10, info: 20, warn: 30, error: 40 };
const MIN_LEVEL = LEVELS[(process.env.LOG_LEVEL || 'info').toLowerCase()] ?? LEVELS.info;

function serializeErr(err) {
  if (!err) return undefined;
  if (err instanceof Error) {
    return { name: err.name, message: err.message, stack: err.stack };
  }
  return err;
}

function emit(level, a, b) {
  if (LEVELS[level] < MIN_LEVEL) return;
  // Two call shapes supported:
  //   logger.info('msg')
  //   logger.info({ sessionId, err }, 'msg')
  let ctx = {};
  let msg;
  if (typeof a === 'string') {
    msg = a;
  } else if (a && typeof a === 'object') {
    ctx = { ...a };
    if (ctx.err !== undefined) ctx.err = serializeErr(ctx.err);
    msg = typeof b === 'string' ? b : '';
  } else {
    msg = String(a ?? '');
  }
  const line = JSON.stringify({ level, ts: new Date().toISOString(), msg, ...ctx });
  // Use stderr so stdout stays clean for lifecycle banners.
  process.stderr.write(line + '\n');
}

export const logger = {
  debug: (a, b) => emit('debug', a, b),
  info:  (a, b) => emit('info',  a, b),
  warn:  (a, b) => emit('warn',  a, b),
  error: (a, b) => emit('error', a, b),
};

export default logger;
