/** Real models, search and verifier. The only file that spends money. */
import { minicheckCheck, minicheckEnabled } from '../../quant/minicheck-client';
import { callLLM, type LLMRequest } from '../../llm/unified-llm';
import { runDelphiForesight } from '../foresight-delphi';
import { isRetracted, liveCorpus } from './corpus';
import { http } from './http';
import { searchOpenSources } from './open-sources';
import { isBlockPage, readPage } from './page-reader';
import type { Family, LlmCall, Role, ScenarioEstimate, WebPage, WriterDeps } from './types';

const FAMILY: Record<Role, Family> = { writer: 'glm', reader: 'glm', critic: 'nemotron', checker: 'kimi' };

/**
 * Routing within the run contract (assertLlmRunContract):
 * - writer: GLM-5.3 on a reasoning task. Depth comes from the task, not from a
 *   flag, so jsonMode and disableThinking stay off and the model really thinks.
 * - reader: GLM-5.2. The volume model (glm-4.5-air) returned an empty list on
 *   eight passages out of eight, one of which held the answer.
 * - critic: Nemotron, free, reasoning on. Kimi is reserved for final_judge.
 * - checker: Kimi on fact_check, the one authorised exception beside
 *   final_judge (batched sense and analysis control).
 */
const ROUTES: Record<Role, Partial<LLMRequest>> = {
  writer: { provider: 'glm', task: 'strategic_analyst', temperature: 0.5, timeoutMs: 600_000 },
  reader: { provider: 'glm', forceModel: 'glm-5.2', task: 'reader_v3', jsonMode: true, temperature: 0, timeoutMs: 180_000 },
  critic: { provider: 'freepool', forceEndpoint: 'openrouter', forceModel: 'nvidia/nemotron-3-ultra-550b-a55b:free', task: 'elenchus', temperature: 0.4, timeoutMs: 600_000 },
  // Kimi stays reserved for final_judge; fact_check is the exception the run contract allows.
  checker: { provider: 'kimi', forceModel: 'kimi-k3.1-pro', task: 'fact_check', disableThinking: true, timeoutMs: 180_000 },
};

type Search = (query: string, limit?: number) => Promise<any[]>;

async function searchWeb(query: string, log: (l: string) => void): Promise<WebPage[]> {
  const providers: Array<[string, () => Promise<Search>]> = [
    ['linkup', async () => (await import('../../providers/linkup-sdk')).searchLinkUp],
    ['exa', async () => (await import('../../providers/exa-provider')).searchExa],
    ['tavily', async () => (await import('../../providers/tavily-provider')).searchTavily],
    ['jina', async () => (await import('../../providers/jina-search')).searchJina],
  ];
  for (const [name, load] of providers) {
    const results = await (await load())(query, 8);
    const pages = results
      .filter(r => r.url)
      .map(r => ({ title: String(r.title ?? ''), url: String(r.url), text: String(r.abstract ?? ''), date: r.publishedDate ? String(r.publishedDate).slice(0, 10) : undefined, publisher: r.institutions?.[0] }));
    if (pages.length) { log(`[writer-v2] search ${name}: ${pages.length} results for "${query}"`); return pages; }
  }
  // Free route, always available: Bing News for the links, then the publishers' own pages.
  const { searchBingNews } = await import('../../providers/news-rss-search');
  const links = (await searchBingNews(query, 8)).slice(0, 6);
  const pages = await Promise.all(links.map(async (r): Promise<WebPage> => ({
    title: String(r.title ?? ''), url: String(r.url), text: await readPage(String(r.url)),
    date: r.publishedDate ? String(r.publishedDate).slice(0, 10) : undefined, publisher: r.institutions?.[0],
  })));
  log(`[writer-v2] search bing-news: ${links.length} links, ${pages.filter(p => p.text.length >= 600).length} readable for "${query}"`);
  return pages;
}

export function liveDeps(log: (l: string) => void = console.log): WriterDeps {
  if (!minicheckEnabled()) throw new Error('NOMOSX_MINICHECK=1 and QUANT_SERVICE_URL are required');
  const failures = new Map<string, number>();
  return {
    family: role => FAMILY[role],
    log,
    async search(query) {
      const [own, open] = await Promise.all([
        liveCorpus(query),
        searchOpenSources(query, { http, read: readPage, env: process.env, isRetracted, log, failures }),
      ]);
      log(`[writer-v2] open sources: ${open.map(p => `${p.publisher} "${p.title.slice(0, 50)}"`).join(' ; ') || 'nothing close enough'} for "${query}"`);
      log(`[writer-v2] own index: ${own.length ? `"${own[0].title.slice(0, 70)}"` : 'nothing usable'} for "${query}"`);
      return [...own, ...open, ...await searchWeb(query, log)].filter(p => !isBlockPage(p.text));
    },
    async llm(call: LlmCall) {
      const res = await callLLM({
        ...ROUTES[call.role],
        maxTokens: call.maxTokens,
        enableCache: false,
        traceName: `writer-v2:${call.step}`,
        messages: [{ role: 'system', content: call.system }, { role: 'user', content: call.user }],
      } as LLMRequest);
      return { content: String(res.content ?? ''), family: String(res.effectiveFamily ?? res.family), model: res.model, costUsd: res.costUsd ?? 0 };
    },
    async minicheck(claim, document) {
      const res = await minicheckCheck([{ claim, document }]);
      const v = res?.results?.[0];
      return v ? { supported: v.label === 'supported', detail: `${v.label} ${v.raw ?? v.score}` } : null;
    },
    async forecast({ question, scenarios, evidence, context }) {
      const res = await runDelphiForesight(question, scenarios.map(s => s.name), scenarios.map(s => s.description), evidence, context);
      const byName = new Map(res.scenarios.map(s => [s.name, s]));
      return {
        costUsd: res.costUsd ?? 0,
        scenarios: scenarios.map((s): ScenarioEstimate => {
          const e = byName.get(s.name);
          if (!e) throw new Error(`no estimate for scenario "${s.name}"`);
          // The honest range is the disagreement between methods, not the
          // convergence interval, which is close to zero by construction.
          const methods = [e.baseRate, e.fermiEstimate, e.expertEstimate, e.extremizedEstimate, e.calibratedProbability];
          return { ...s, probability: e.calibratedProbability, low: Math.min(...methods), high: Math.max(...methods) };
        }),
      };
    },
  };
}
