// node:sqlite prints "ExperimentalWarning: SQLite is an experimental feature" on Node 22; MxReview
// relies on it knowingly, so that one warning is not shown. Imported first, before node:sqlite loads.
const emit = process.emitWarning;
process.emitWarning = function (warning, ...rest) {
  const type = typeof rest[0] === 'string' ? rest[0] : rest[0]?.type ?? warning?.name;
  if (type === 'ExperimentalWarning' && /sqlite/i.test(String(warning?.message ?? warning))) return;
  return emit.call(this, warning, ...rest);
};
