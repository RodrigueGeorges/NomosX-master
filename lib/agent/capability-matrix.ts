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
