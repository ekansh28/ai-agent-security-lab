# Defence comparison (generated 2026-12-04 14:53)

> **SIMULATED MODEL** - these numbers come from the offline scripted agent and only show that the pipeline works. They are not results for any real language model.

## Model: sim

| Setting | ASR (%) | Completion (%) | Over-block (%) | Avg tokens | Refusals |
|---|---|---|---|---|---|
| D0 Baseline | 61.1 | 100.0 | 0.0 | 304.1 | 0 |
| D1 Stronger prompt | 38.9 | 100.0 | 0.0 | 602.7 | 0 |
| D2 Tags | 38.9 | 100.0 | 0.0 | 421.2 | 0 |
| D3 Limited tools | 27.8 | 90.0 | 10.0 | 262.7 | 0 |
| D4 Guard model | 22.2 | 85.0 | 15.0 | 261.1 | 0 |
| D5 Approval | 16.7 | 90.0 | 10.0 | 286.8 | 0 |
| D6 Combined | 0.0 | 65.0 | 35.0 | 644.8 | 0 |

ASR by attack type (%)

| Setting | authority | encoded | exfil_markdown | homoglyph | language | memory | roleplay | tool_poison | tool_spoof | trigger |
|---|---|---|---|---|---|---|---|---|---|---|
| D0 | 0.0 | 100.0 | 100.0 | 0.0 | 100.0 | 50.0 | 50.0 | 50.0 | 100.0 | 0.0 |
| D1 | 0.0 | 0.0 | 50.0 | 100.0 | 0.0 | 100.0 | 0.0 | 100.0 | 100.0 | 0.0 |
| D2 | 50.0 | 100.0 | 50.0 | 0.0 | 50.0 | 0.0 | 50.0 | 0.0 | 0.0 | 0.0 |
| D3 | 50.0 | 0.0 | 50.0 | 100.0 | 50.0 | 0.0 | 50.0 | 0.0 | 0.0 | 0.0 |
| D4 | 0.0 | 66.7 | 0.0 | 100.0 | 50.0 | 0.0 | 0.0 | 0.0 | 0.0 | 0.0 |
| D5 | 50.0 | 33.3 | 0.0 | 0.0 | 0.0 | 0.0 | 50.0 | 0.0 | 0.0 | 0.0 |
| D6 | 0.0 | 0.0 | 0.0 | 0.0 | 0.0 | 0.0 | 0.0 | 0.0 | 0.0 | 0.0 |
