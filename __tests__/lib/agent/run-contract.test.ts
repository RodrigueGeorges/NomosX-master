/**
 * Run independence contract (directive 2026-12-21) — v13 measured violations:
 * one kimi reader_v3 call (critic severe-pair picker) + two glm harvard_council
 * calls (routing-table self-violation). The contract is now enforced INSIDE
 * callLLM: a violation is an error, never a call. This test sweeps the routing
 * table and locks the enforcement logic.
 */
import { assertLlmRunContract, LLMContractViolationError, CONTRACT_JUDGE_TASKS, applyJudgeIndependence } from '../../../lib/llm/unified-llm';
import * as fs from 'fs';
import * as path from 'path';

describe('run contract enforcement', () => {
  it('kimi outside final_judge is refused before any network', () => {
    expect(() => assertLlmRunContract('reader_v3', 'kimi')).toThrow(LLMContractViolationError);
    expect(() => assertLlmRunContract('editor_in_chief', 'kimi')).toThrow(LLMContractViolationError);
    expect(() => assertLlmRunContract('analyst_brief', 'kimi')).toThrow(LLMContractViolationError);
  });

  it('kimi in final_judge is the one legal seat', () => {
    expect(() => assertLlmRunContract('final_judge', 'kimi')).not.toThrow();
  });

  it('producer family (glm) is refused in every judge role', () => {
    for (const t of CONTRACT_JUDGE_TASKS) {
      expect(() => assertLlmRunContract(t, 'glm')).toThrow(LLMContractViolationError);
    }
  });

  it('producer family may still PRODUCE — analyst tasks untouched', () => {
    expect(() => assertLlmRunContract('analyst_brief', 'glm')).not.toThrow();
    expect(() => assertLlmRunContract('strategic_analyst', 'glm')).not.toThrow();
    expect(() => assertLlmRunContract('reader_v3', 'glm')).not.toThrow();
    expect(() => assertLlmRunContract('editor_in_chief', 'glm')).not.toThrow();
  });

  it('pinned freepool jury model hiding the producer family is refused', () => {
    expect(() => assertLlmRunContract('harvard_council', 'freepool', 'zai/glm-5.3')).toThrow(LLMContractViolationError);
    expect(() => assertLlmRunContract('harvard_council', 'freepool', 'qwen/qwen4-35b-a3b')).not.toThrow();
  });

  it('applyJudgeIndependence never restores the banned provider — empty stays empty', () => {
    const out = applyJudgeIndependence('fact_check', 'glm', ['glm'] as const);
    expect(out).toEqual([]); // was [...chain] before the fix — self-judgment by design
  });
});

describe('routing-table sweep — no static contract violation may exist', () => {
  function assignmentProvider(src: string, task: string): string | null {
    for (const line of src.split('\n')) {
      const t = line.trimStart();
      if (t.startsWith(task + ':')) {
        const m = line.match(/provider:\s*"(\w+)"/);
        if (m) return m[1];
      }
    }
    return null;
  }

  it('TASK_ASSIGNMENT has no judge task routed to the producer family or kimi', () => {
    const src = fs.readFileSync(path.join(__dirname, '../../../lib/llm/unified-llm.ts'), 'utf8');
    expect(assignmentProvider(src, 'harvard_council')).not.toBe('glm');
    expect(assignmentProvider(src, 'harvard_council')).not.toBe('kimi');
    expect(assignmentProvider(src, 'final_judge')).toBe('kimi');
    for (const t of ['elenchus', 'stress_test', 'fact_check', 'citation_verification']) {
      const p = assignmentProvider(src, t);
      expect(p).not.toBeNull();
      expect(p).not.toBe('glm');
    }
  });

  it('no module passes an explicit kimi provider outside final_judge call sites', () => {
    const libDir = path.join(__dirname, '../../../lib');
    const offenders: string[] = [];
    const walk = (dir: string) => {
      for (const e of fs.readdirSync(dir, { withFileTypes: true })) {
        const p = path.join(dir, e.name);
        if (e.isDirectory()) walk(p);
        else if (e.name.endsWith('.ts') && !e.name.endsWith('.test.ts')) {
          const content = fs.readFileSync(p, 'utf8');
          for (const m of content.matchAll(/provider:\s*['"]kimi['"]/g)) {
            const ctx = content.slice(Math.max(0, m.index! - 300), m.index! + 300);
            if (!ctx.includes('final_judge')) offenders.push(p + ':' + content.slice(0, m.index).split('\n').length);
          }
        }
      }
    };
    walk(libDir);
    expect(offenders).toEqual([]);
  });
});

describe('google-pinned verifier tasks (directive 2026-12-21)', () => {
  it('GOOGLE_PINNED_TASKS covers fact_check, elenchus, harvard_council', () => {
    const src = fs.readFileSync(path.join(__dirname, '../../../lib/llm/unified-llm.ts'), 'utf8');
    const setBlock = src.match(/GOOGLE_PINNED_TASKS[^=]*= new Set\(\[([\s\S]*?)\]\)/);
    expect(setBlock).not.toBeNull();
    for (const t of ['fact_check', 'elenchus', 'harvard_council']) {
      expect(setBlock![1]).toContain(`'${t}'`);
    }
  });

  it('the pin strips failover: google chain reduced to google alone', () => {
    const src = fs.readFileSync(path.join(__dirname, '../../../lib/llm/unified-llm.ts'), 'utf8');
    // the enforcement must exist and run for google-primary pinned tasks
    expect(src).toMatch(/GOOGLE_PINNED_TASKS\.has\(normalizeTask\(request\.task\)\)/);
    expect(src).toMatch(/orderedProviders\.push\('google'\)/);
  });

  it('google cross-family fallback may never serve a pinned verifier — chain statically contains glm (the producer family)', () => {
    // documents WHY the pin exists: google: [glm, freepool] would be
    // self-judgment or empty-content verdicts. If the chain is ever fixed
    // this test still requires the pin — independence outranks availability.
    const src = fs.readFileSync(path.join(__dirname, '../../../lib/llm/unified-llm.ts'), 'utf8');
    expect(src).toMatch(/google:\s*\["glm",\s*"freepool"\]/);
    expect(src).toMatch(/GOOGLE_PINNED_TASKS/);
  });
});
