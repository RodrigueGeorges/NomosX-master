"""
Tache C — integrity-v1 per-component recalculation (zero cost, existing data).
For each component: confusion matrix vs truth labels, recall, false-reject
rate, Wilson 95% intervals. Respects what each component is FOR:
  reranker  -> HORS_SUJET detection (thematic guard)
  NLI       -> NON_SOUTENUE detection (support)
  MiniCheck -> NON_SOUTENUE detection (support)
"""
import json, math
from collections import Counter

def wilson(k, n, z=1.96):
    if n == 0: return (0.0, 0.0, 0.0)
    p = k / n
    denom = 1 + z*z/n
    center = (p + z*z/(2*n)) / denom
    margin = z * math.sqrt(p*(1-p)/n + z*z/(4*n*n)) / denom
    return (p, max(0.0, center - margin), min(1.0, center + margin))

def load_jsonl(path):
    rows = []
    with open(path, encoding='utf8') as f:
        for line in f:
            line = line.strip()
            if line:
                try: rows.append(json.loads(line))
                except: pass
    return rows

chain = {r['key']: r for r in load_jsonl('data/calibration/integrity-v1-chain.jsonl')}
mini = {r['key']: r for r in load_jsonl('data/calibration/integrity-v1-chain-minicheck.jsonl')}

# merge: keys present in chain (truth lives there)
rows = []
for k, c in chain.items():
    rows.append({
        'key': k,
        'truth': c.get('truth'),
        'rerankerScore': c.get('rerankerScore'),
        'nli': c.get('nli'),
        'minicheck': (mini.get(k) or {}).get('minicheck'),
    })

print(f'chain rows: {len(rows)}, with minicheck: {sum(1 for r in rows if r["minicheck"])}')
print(f'truth distribution: {Counter(r["truth"] for r in rows)}')
print()

# ── 1. RERANKER — thematic guard: HORS_SUJET should score low ──
print('=' * 60)
print('1. RERANKER (garde-fou thematique) — cible: HORS_SUJET')
print('=' * 60)
hs = [r['rerankerScore'] for r in rows if r['truth'] == 'HORS_SUJET' and r['rerankerScore'] is not None]
pe = [r['rerankerScore'] for r in rows if r['truth'] == 'PERTINENTE' and r['rerankerScore'] is not None]
ns = [r['rerankerScore'] for r in rows if r['truth'] == 'NON_SOUTENUE' and r['rerankerScore'] is not None]
def stats(v):
    v = sorted(v)
    if not v: return 'n=0'
    return f'n={len(v)} mean={sum(v)/len(v):.4f} p10={v[len(v)//10]:.4f} p50={v[len(v)//2]:.4f} p90={v[9*len(v)//10]:.4f}'
print(f'  HORS_SUJET   scores: {stats(hs)}')
print(f'  PERTINENTE   scores: {stats(pe)}')
print(f'  NON_SOUTENUE scores: {stats(ns)}')
# scan thresholds: false-reject (PERTINENTE below) vs catch (HORS_SUJET below)
print('  seuil -> rappel HORS_SUJET | faux rejet PERTINENTE (Wilson):')
for t in [0.05, 0.1, 0.2, 0.3, 0.5, 0.7]:
    caught = sum(1 for s in hs if s < t)
    fr = sum(1 for s in pe if s < t)
    p_c, lo_c, hi_c = wilson(caught, len(hs))
    p_f, lo_f, hi_f = wilson(fr, len(pe))
    print(f'  {t:.2f}: rappel={p_c:.3f} [{lo_c:.3f},{hi_c:.3f}] | fauxRejet={p_f:.3f} [{lo_f:.3f},{hi_f:.3f}]')
print()

# ── 2. NLI — support detection: NON_SOUTENUE should be neutral/contradiction ──
print('=' * 60)
print('2. NLI — cible: NON_SOUTENUE (verdict != entailment = detection)')
print('=' * 60)
# confusion matrix: rows=truth, cols=nli verdict
verdicts = sorted(set(r['nli'] for r in rows if r['nli']))
truths = ['PERTINENTE', 'NON_SOUTENUE', 'HORS_SUJET']
print('  matrice de confusion (truth x nli):')
print('  ' + ''.join(f'{v[:14]:>16}' for v in verdicts))
cm = {}
for t in truths:
    cm[t] = Counter()
    for r in rows:
        if r['truth'] == t and r['nli']:
            cm[t][r['nli']] += 1
    print(f'  {t:>12}' + ''.join(f'{cm[t][v]:>16}' for v in verdicts))
# detection of NON_SOUTENUE: positive = nli != entailment
tp = sum(1 for r in rows if r['truth'] == 'NON_SOUTENUE' and r['nli'] and r['nli'] != 'entailment')
fn = sum(1 for r in rows if r['truth'] == 'NON_SOUTENUE' and r['nli'] == 'entailment')
fr = sum(1 for r in rows if r['truth'] == 'PERTINENTE' and r['nli'] and r['nli'] != 'entailment')
okp = sum(1 for r in rows if r['truth'] == 'PERTINENTE' and r['nli'] == 'entailment')
p_r, lo_r, hi_r = wilson(tp, tp + fn)
p_f, lo_f, hi_f = wilson(fr, fr + okp)
print(f'  rappel NON_SOUTENUE: {p_r:.3f} [{lo_r:.3f},{hi_r:.3f}] (n={tp+fn})')
print(f'  faux rejet PERTINENTE: {p_f:.3f} [{lo_f:.3f},{hi_f:.3f}] (n={fr+okp})')
print()

# ── 3. MINICHECK — same target ──
print('=' * 60)
print('3. MINICHECK — cible: NON_SOUTENUE (not_supported = detection)')
print('=' * 60)
mrows = [r for r in rows if r['minicheck']]
mc_cm = {}
for t in truths:
    mc_cm[t] = Counter()
    for r in mrows:
        if r['truth'] == t:
            mc_cm[t][r['minicheck']] += 1
mverdicts = sorted(set(r['minicheck'] for r in mrows))
print('  matrice de confusion (truth x minicheck):')
print('  ' + ''.join(f'{v[:14]:>16}' for v in mverdicts))
for t in truths:
    print(f'  {t:>12}' + ''.join(f'{mc_cm[t][v]:>16}' for v in mverdicts))
tp = sum(1 for r in mrows if r['truth'] == 'NON_SOUTENUE' and r['minicheck'] == 'not_supported')
fn = sum(1 for r in mrows if r['truth'] == 'NON_SOUTENUE' and r['minicheck'] != 'not_supported')
fr = sum(1 for r in mrows if r['truth'] == 'PERTINENTE' and r['minicheck'] == 'not_supported')
okp = sum(1 for r in mrows if r['truth'] == 'PERTINENTE' and r['minicheck'] != 'not_supported')
p_r, lo_r, hi_r = wilson(tp, tp + fn)
p_f, lo_f, hi_f = wilson(fr, fr + okp)
print(f'  rappel NON_SOUTENUE: {p_r:.3f} [{lo_r:.3f},{hi_r:.3f}] (n={tp+fn})')
print(f'  FAUX REJET PERTINENTE: {p_f:.3f} [{lo_f:.3f},{hi_f:.3f}] (n={fr+okp}) — cap publication 0.1')
print()
print('couverture minicheck:', len(mrows), '/', len(rows))
