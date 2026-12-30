# Writer v2

Chooses a thesis, attacks it, completes the dossier, plans, writes in prose, verifies, reads once more.
It adds no gate, changes no threshold and never publishes. Final judge and jury run afterwards, unchanged.

| Step | File | Model | Output |
|---|---|---|---|
| 0. Collection, when only a question is given: ten queries, official pages first | `intake.ts` | reader + MiniCheck | `0a` to `0c` |
| 1. Three rival theses, one chosen | `thesis.ts` | writer | `1-theses.json` |
| 2. Hostile specialist, at most 8 weaknesses | `critic.ts` | Nemotron, free | `2-critic.json` |
| 3. One round of research: stored sources, then the web | `research.ts` | reader + MiniCheck | `3-research.json` |
| 4. Argument plan, scenarios, four dated tests | `plan.ts` | writer | `4-plan.json` |
| 5. Probabilities: plain average of three blind forecasters, range = their disagreement | `forecast.ts` | writer, Nemotron, Qwen | `5-scenarios.json` |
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

Test C starts from `{"question": "...", "today": "..."}` alone. Below 40 facts, 8 sources or one official or institutional source, the run stops.

`--until`: `dossier` (collection only), `research` (steps 1 to 3), `plan` (to 5), `draft` (to 6), `all`.
`runs/` is not committed.

## Known limits

- The critic, Nemotron, also sits on the jury. It never sees the note as critic, but the two roles are not fully independent.
- Then one document of each kind from the free sources in `open-sources.ts`. Official: Federal Register, govinfo, EUR-Lex, gov.uk, World Bank. Analysis: Congressional Research Service, institute feeds, ReliefWeb. Research: OpenAlex (core or DOAJ-listed journals only), HAL, arXiv, OSTI, Europe PMC, Harvard Dataverse through DataCite. Press: GDELT, one request every six seconds. Each service has its own quota: none of them stops the others, and our own index asks nobody. The other connectors of the first engine query OpenAlex under another name and are left out. govinfo and ReliefWeb need a free key or name. The Springer Nature API is left out: its free access is for non-commercial use. Check them all with `scripts/probe-open-sources.mts`.
- OpenAlex rows stored before 30 December 2026 hold each word once, so negations can be missing. Such a row is never read: the exact abstract is fetched again, or the paper is left out. `scripts/index/repair-openalex-abstracts.ts` counts them, and repairs them with `--apply`.
- A model answer cut at its length limit, or made of private reasoning only, is asked once more, then stops the run.
- A site that serves a block page with HTTP 200 is treated as a refusal. Federal Register texts are read on govinfo and EU texts on Cellar, the addresses meant for programs.
- Research papers are checked against three local controls, all free. Retraction Watch: a retracted paper is dropped. FLoRA (CC BY 4.0): failed or mixed replications are shown to every model and printed in the references. `stats-check.ts`: p-values, confidence intervals and percentages that do not add up are shown to the models, never printed.
- The two lists are local copies: `git clone --depth 1 https://gitlab.com/crossref/retraction-watch-data data/retraction-watch-data` and `git clone --depth 1 https://github.com/forrtproject/flora-validation data/flora-validation`.
- Not used: the Forensic Metascience AI Toolkit. Its licence forbids use for a commercial purpose.
- Each query first asks our own index for one paper, retracted papers excluded, and then the web.
- Search tries Linkup, Exa, Tavily and Jina, then a free route: Bing News links, then one direct read of each page, robots.txt respected, no archive and no proxy reader. The free route favours recent press and will miss older official texts.
- Sources are classified by host. An institute or a state agency that is not in the list counts as press: strict, never generous.

## From the radar

    node --import tsx scripts/radar-subjects.mts --dir runs/radar-1 --max 3

Radar, editor-in-chief, question checks. Each kept question is a `subject-N.json` that `writer-v2.mts` takes as `--input`. Nothing is published.

## Judge and jury

    node --import tsx scripts/judge-note.mts --run runs/note-1 --input runs/radar-1/subject-1.json --cap 0.40

Kimi compares every cited sentence with its extracts, then each juror votes on the eight criteria. Votes are saved one by one: if a juror is silent, run the same command later. `judgement/verdict.json` is tied to the note by its SHA-256. Nothing is published.
