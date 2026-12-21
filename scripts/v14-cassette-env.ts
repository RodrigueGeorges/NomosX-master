/**
 * Cassette environment for the v14 run — same mechanics as v13 (record mode,
 * run-tokened cassette under data/cassettes/, OneDrive copy at end of run).
 */
if (!process.env.NOMOSX_LLM_MODE) process.env.NOMOSX_LLM_MODE = 'record';
if (!process.env.NOMOSX_CASSETTE_RUN) process.env.NOMOSX_CASSETTE_RUN = `v14-${Date.now()}`;
if (!process.env.NOMOSX_LLM_CASSETTE) {
  process.env.NOMOSX_LLM_CASSETTE = `data/cassettes/v14/${process.env.NOMOSX_CASSETTE_RUN}.jsonl`;
}
