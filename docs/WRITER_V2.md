# Writer v2

Chooses a thesis, attacks it, completes the dossier, plans, writes in prose, verifies, reads once more.
It adds no gate, changes no threshold and never publishes. Final judge and jury run afterwards, unchanged.

| Step | File | Model | Output |
|---|---|---|---|
| 1. Three rival theses, one chosen | `thesis.ts` | writer | `1-theses.json` |
| 2. Hostile specialist, at most 8 weaknesses | `critic.ts` | Nemotron, free | `2-critic.json` |
| 3. One round of research: stored sources, then the web | `research.ts` | reader + MiniCheck | `3-research.json` |
| 4. Argument plan, scenarios, four dated tests | `plan.ts` | writer | `4-plan.json` |
| 5. Probabilities | `foresight-delphi.ts` | Delphi | `5-scenarios.json` |
| 6. Draft in Markdown, reasoning on, no JSON | `draft.ts` | writer | `6-draft.json` |
| 7. Checks, block repair, final read | `verify.ts` | Kimi + MiniCheck, writer | `7-verified.json` |
| 8. Citations and bibliography, by code | `assemble.ts` | none | `note.md` |

Rules held by the code:
- a checkpoint is reused only if its inputs have not changed;
- every call is written to `ledger.jsonl`; the cap is tested before each call, across restarts;
- another model family answering, an unavailable MiniCheck or an unreadable verdict stops the run;
- a fact enters the dossier only with an exact extract, matching names and numbers, and MiniCheck;
- no topic-specific data in `lib/agent/writer-v2/` (tested).

## Run

    npx jest __tests__/lib/agent/writer-v2.test.ts          # $0, recorded answers
    node --import tsx scripts/writer-v2.mts --input scripts/writer-v2-test-a.json --dir runs/test-a --cap 0.50 --until research

`--until`: `research` (steps 1 to 3), `plan` (to 5), `draft` (to 6), `all`.
`runs/` is not committed.

## Known limits

- The critic, Nemotron, also sits on the jury. It never sees the note as critic, but the two roles are not fully independent.
- Search depends on the credits of Linkup, Exa, Tavily or Jina. No result is reported as "not settled", never guessed.
- `scripts/fact-chain-v17-verify.mts` still filters facts with a hard-coded topic vocabulary. It must be replaced before test C.
