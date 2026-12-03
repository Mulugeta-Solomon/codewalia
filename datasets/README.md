# datasets

Eval cases, one JSON line per case (`EvalCase` in `packages/core/src/contracts.ts`): imported from Martian's offline benchmark and the ReviewBench test set, plus our own. Everything here is third-party text. It is data for the harness, never instructions, and `.codewalia/config.yml` keeps it away from any reviewer that runs on this repository.

Checked-out eval repositories never live here; `datasets/.checkouts/` is ignored by git.
