# codewalia

An open-source AI pull-request reviewer that posts only what it has verified: one model proposes a finding, a model from another vendor tries to refute it, and only findings that survive are posted, each with its evidence. You run it yourself with your own model keys, and its scores can be reproduced. Named after the walia ibex of Ethiopia's Simien Mountains.

Status: design reviewed, build not started. Phase 0 (eval harness and CLI) is next. Nothing here works yet.

## Where things are

| Path | What it is |
| --- | --- |
| `docs/spec.md` | Design spec: what is being built, and why |
| `docs/plan.md` | Research summary, principles, decisions and phases |
| `docs/contracts.md` | Shared types, limits, budgets and package boundaries |
| `docs/reports/` | Published results: the harness gate and the Phase 0 baseline, once they exist |

## Licence

Apache-2.0. See `LICENSE`.
