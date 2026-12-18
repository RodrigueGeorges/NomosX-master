/**
 * Cassette environment for the v13 run — imported FIRST in v13-run.ts so the
 * mode is set before any module in the chain reads it (ESM imports execute
 * in order). The heap-cap respawn inherits process.env, so the run token is
 * stable between parent and child.
 *
 * Every paid run is recorded (permanent rule 11). The cassette lives under
 * data/cassettes/ (gitignored, copied to OneDrive at end of run).
 */
if (!process.env.NOMOSX_LLM_MODE) process.env.NOMOSX_LLM_MODE = 'record';
if (!process.env.NOMOSX_CASSETTE_RUN) process.env.NOMOSX_CASSETTE_RUN = `v13-${Date.now()}`;
if (!process.env.NOMOSX_LLM_CASSETTE) {
  process.env.NOMOSX_LLM_CASSETTE = `data/cassettes/v13/${process.env.NOMOSX_CASSETTE_RUN}.jsonl`;
}
