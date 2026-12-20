/**
 * A2 — Capability matrix at run start. Before any spend, probe which family
 * can serve each pipeline role, and refuse the run when the verdict layer
 * cannot be independent or the producer has no capable path.
 *
 * Degradation is explicit and measured — a run that cannot be judged
 * properly never starts, it dies as `capability_insufficient` before the
 * scout, with the reason in stats. Never a silent degradation.
 *
 * Honest limit: availability is INFERRED (key present + not pre-suspended),
 * not live-probed — a live probe per family would cost latency/spend at
 * every run start. Credit-death mid-run is still caught per-call by the
 * breaker machinery; this matrix catches the known-dead at t=0.
 */

export type PipelineRole = 'producer' | 'judge' | 'verifier' | 'utility';

export interface FamilyCapability {
  family: string;
  available: boolean;
  reason?: string;
  tier: 'P' | 'F' | 'L'; // payant / free-api / local
}

export interface CapabilityMatrix {
  computedAt: string;
  families: FamilyCapability[];
  producerPaths: string[];       // families that can write (strong reasoning)
  judgeFamilies: string[];       // available families usable as jurors
  verdict: { ok: boolean; reason?: string };
}

const FAMILY_ENV_KEYS: Record<string, { key?: string; tier: 'P' | 'F' | 'L'; anyOf?: string[] }> = {
  anthropic: { key: 'ANTHROPIC_API_KEY', tier: 'P' },
  glm: { key: 'GLM_API_KEY', tier: 'P' },
  kimi: { key: 'KIMI_API_KEY', tier: 'P' },
  deepseek: { key: 'DEEPSEEK_API_KEY', tier: 'P' },
  openai: { key: 'OPENAI_API_KEY', tier: 'P' },
  google: { key: 'GOOGLE_API_KEY', tier: 'F' },
  freepool: { tier: 'F', anyOf: ['GROQ_API_KEY', 'CEREBRAS_API_KEY', 'NVIDIA_API_KEY', 'OPENROUTER_API_KEY', 'MISTRAL_API_KEY'] },
  local: { tier: 'L' }, // always declared — the local service is the living floor (A6); probed live once wired
};

/** Producer-capable families: long-form synthesis needs a strong writing
 *  model. Freepool/local small models do NOT qualify — the plan is explicit:
 *  no local floor for the analyst, better a `producer_unavailable` stop than
 *  a note written by a too-weak model. */
const PRODUCER_FAMILIES = ['anthropic', 'glm', 'kimi', 'deepseek', 'openai', 'google'];

export function computeCapabilityMatrix(env: NodeJS.ProcessEnv = process.env): CapabilityMatrix {
  const preSuspended = (env.LLM_PRE_SUSPENDED ?? 'anthropic,google').split(',').map(s => s.trim()).filter(Boolean);

  const families: FamilyCapability[] = Object.entries(FAMILY_ENV_KEYS).map(([family, cfg]) => {
    if (preSuspended.includes(family)) {
      return { family, available: false, reason: 'pre-suspended (known dead credit/auth)', tier: cfg.tier };
    }
    if (cfg.anyOf) {
      const alive = cfg.anyOf.some(k => !!env[k]);
      return { family, available: alive, reason: alive ? undefined : 'no endpoint key', tier: cfg.tier };
    }
    if (family === 'local') {
      // L floor: declared once the service exists (A6) — not counted as
      // judge-capable until measured live; never producer-capable.
      return { family, available: false, reason: 'local service not yet wired (A6 pending)', tier: cfg.tier };
    }
    const hasKey = cfg.key ? !!env[cfg.key] : false;
    return { family, available: hasKey, reason: hasKey ? undefined : 'no key configured', tier: cfg.tier };
  });

  const availableFamilies = families.filter(f => f.available).map(f => f.family);
  const producerPaths = availableFamilies.filter(f => PRODUCER_FAMILIES.includes(f));
  // Judges: any available family can potentially juror (independence vs the
  // producer is enforced at seating time, not here).
  const judgeFamilies = [...availableFamilies];

  // Gate logic (A2): the run starts only if
  //  - the producer has at least one capable path, AND
  //  - at least 3 DISTINCT families can jury — knowing one will be excluded
  //    as the producer at seating time, 3 available means ≥2 independent votes
  //    are at least possible; full independence enforcement happens per-run
  //    once the actual producer family is known.
  let verdict: CapabilityMatrix['verdict'];
  if (producerPaths.length === 0) {
    verdict = { ok: false, reason: 'producer_unavailable: no capable writing family — refusing before any spend' };
  } else if (judgeFamilies.length < 3) {
    verdict = { ok: false, reason: `capability_insufficient: ${judgeFamilies.length} judge-capable families (${judgeFamilies.join('+') || 'none'}) < 3 required — the jury cannot be both quorate and independent` };
  } else {
    verdict = { ok: true };
  }

  return {
    computedAt: new Date().toISOString(),
    families,
    producerPaths,
    judgeFamilies,
    verdict,
  };
}

/**
 * A2b — Verifier startup probes. An ENABLED verifier (reranker, NLI,
 * MiniCheck) that does not answer its startup check hard-stops the run as
 * `capability_insufficient` — never a silent degradation to a weaker path.
 * The production chain's integrity measurements are only meaningful when
 * every verifier in the chain actually serves; a dead verifier that
 * degrades quietly turns "verified" into a lie.
 *
 * Probes are real checks, not pings: reranker must report ready, NLI must
 * answer from the local model itself (the embedding fallback IS the
 * degradation this probe exists to forbid), MiniCheck must return a verdict.
 */
export interface VerifierProbeResult {
  verifier: 'reranker' | 'nli' | 'minicheck' | 'embeddings';
  enabled: boolean;
  ok: boolean;
  detail?: string;
}

export interface VerifierVerdict {
  ok: boolean;
  probes: VerifierProbeResult[];
  reason?: string;
}

export interface VerifierProbeDeps {
  fetchImpl?: typeof fetch;
  nliProbe?: () => Promise<{ source: string } | null>;
  minicheckProbe?: () => Promise<boolean>;
  embeddingProbe?: () => Promise<{ ok: boolean; model: string; simClose?: number; simFar?: number }>;
  env?: NodeJS.ProcessEnv;
}

export async function probeVerifierCapabilities(deps: VerifierProbeDeps = {}): Promise<VerifierVerdict> {
  const env = deps.env ?? process.env;
  const fetchImpl = deps.fetchImpl ?? fetch;
  const probes: VerifierProbeResult[] = [];

  // ── reranker — always part of the chain (hybrid search + citation bench) ──
  {
    const base = env.EMBED_SERVICE_URL || env.NOMOSX_EMBED_URL || 'http://127.0.0.1:8090';
    let ok = false, detail: string | undefined;
    try {
      const r = await fetchImpl(`${base}/rerank-health`, { signal: AbortSignal.timeout(10_000) });
      const j = await r.json().catch(() => ({})) as { ready?: boolean; error?: string };
      ok = r.ok && j.ready === true && !j.error;
      detail = ok ? undefined : `rerank-health: ready=${j.ready} error=${j.error ?? 'none'} status=${r.status}`;
    } catch (e) {
      detail = `unreachable: ${(e as Error).message?.slice(0, 120)}`;
    }
    probes.push({ verifier: 'reranker', enabled: true, ok, detail });
  }

  // ── NLI — always part of the chain; must answer from the LOCAL model.
  // The embedding-fallback path is exactly the degradation this probe forbids ──
  {
    let ok = false, detail: string | undefined;
    try {
      const probe = deps.nliProbe ?? (async () => {
        const { classifyNLI } = await import('./nli-engine');
        const r = await classifyNLI('The sky is blue.', 'On a clear day the sky appears blue due to Rayleigh scattering.');
        return { source: r.source };
      });
      const r = await probe();
      ok = r?.source === 'local-nli';
      detail = ok ? undefined : `NLI answered from '${r?.source ?? 'null'}' — local model unavailable, only the degraded embedding fallback remains`;
    } catch (e) {
      detail = `probe threw: ${(e as Error).message?.slice(0, 120)}`;
    }
    probes.push({ verifier: 'nli', enabled: true, ok, detail });
  }

  // ── MiniCheck — probed only when the operator enabled it; an enabled-but-
  // dead optional verifier is worse than a disabled one (fail-closed) ──
  {
    const enabled = env.NOMOSX_MINICHECK === '1';
    let ok = !enabled, detail: string | undefined;
    if (enabled) {
      try {
        // known-answer test, not a ping: a verifier that cannot tell a true
        // pair from a false one would certify garbage all run long
        const probe = deps.minicheckProbe ?? (async () => {
          const { minicheckCheck } = await import('../quant/minicheck-client');
          const r = await minicheckCheck([
            // Direct-entailment pairs, validated against the official
            // MiniCheck scoring path 2026-12-20 (true P(yes)=0.96, false
            // P(yes)=0.018). The earlier 'sea level' wording demanded a
            // world-knowledge inference step the model deliberately scores
            // borderline (0.45) — a calibrator must test discrimination,
            // not inference chaining.
            { claim: 'Water boils at exactly 100 degrees Celsius at standard atmospheric pressure.', document: 'At standard atmospheric pressure, water boils at exactly 100 degrees Celsius.' },
            { claim: 'Water boils at exactly 50 degrees Celsius at standard atmospheric pressure.', document: 'At standard atmospheric pressure, water boils at exactly 100 degrees Celsius.' },
          ]);
          if (!r || r.results.length < 2) return false;
          return r.results[0].label === 'supported' && r.results[1].label === 'not_supported';
        });
        ok = await probe();
        detail = ok ? undefined : 'enabled but the service did not return a verdict';
      } catch (e) {
        detail = `probe threw: ${(e as Error).message?.slice(0, 120)}`;
      }
    }
    probes.push({ verifier: 'minicheck', enabled, ok, detail: enabled ? detail : 'disabled (NOMOSX_MINICHECK≠1) — not probed' });
  }

  // ── embeddings — known-answer separation test on the ACTUALLY configured
  // provider: a near pair must outscore an unrelated pair. Zero vectors,
  // wrong-space fallbacks and dead backends all fail this — semantic search
  // is the corpus's spine, and a degraded embedding path is exactly how
  // v12's recall silently rotted ──
  {
    let ok = false, detail: string | undefined;
    try {
      const probe = deps.embeddingProbe ?? (async () => {
        const { embedBatchDetailed } = await import('./semantic-engine');
        const q = await embedBatchDetailed(['What drives lithium battery prices?'], 'search_query');
        const d = await embedBatchDetailed([
          'Lithium prices are driven by battery demand, mining supply and electric-vehicle adoption.',
          'A good sourdough bread needs flour, water, salt and a patient fermentation.',
        ], 'search_document');
        const cos = (a: number[], b: number[]): number => {
          let dot = 0, na = 0, nb = 0;
          for (let i = 0; i < a.length; i++) { dot += a[i] * b[i]; na += a[i] * a[i]; nb += b[i] * b[i]; }
          const denom = Math.sqrt(na) * Math.sqrt(nb);
          return denom > 0 ? dot / denom : 0;
        };
        if (q.model === 'none' || d.model === 'none' || !q.embeddings[0] || d.embeddings.length < 2) {
          return { ok: false, model: q.model === 'none' ? 'none' : d.model };
        }
        const simClose = cos(q.embeddings[0], d.embeddings[0]);
        const simFar = cos(q.embeddings[0], d.embeddings[1]);
        return { ok: simClose > 0.05 && simClose > simFar, model: q.model, simClose, simFar };
      });
      const r = await probe();
      ok = r.ok;
      detail = ok
        ? `provider '${r.model}' — close ${r.simClose?.toFixed(3)} > unrelated ${r.simFar?.toFixed(3)}`
        : `provider '${r.model}' failed the known-answer separation test (close ${r.simClose?.toFixed(3) ?? 'n/a'} vs unrelated ${r.simFar?.toFixed(3) ?? 'n/a'}) — embeddings unusable`;
    } catch (e) {
      detail = `probe threw: ${(e as Error).message?.slice(0, 120)}`;
    }
    probes.push({ verifier: 'embeddings', enabled: true, ok, detail });
  }

  const failed = probes.filter(p => p.enabled && !p.ok);
  return {
    ok: failed.length === 0,
    probes,
    reason: failed.length
      ? `capability_insufficient: enabled verifier(s) failing startup probe — ${failed.map(p => `${p.verifier} (${p.detail})`).join('; ')} — refusing to start, degradation is not an option`
      : undefined,
  };
}
