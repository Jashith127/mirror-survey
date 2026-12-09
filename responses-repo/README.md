# Mirror survey responses (private)

Written by the relay of https://github.com/Jashith127/mirror-survey. Do not edit by hand.

- `raw/<block>/<answer_id>.json`: one file per answer, as the relay received it (plus `submitted_at`).
- `answers.jsonl`: every answer, one per line, rebuilt from `raw/` by `.github/workflows/merge.yml`
  after each push.

Pull into AIBIDIY_Interim26 with `uv run tools/pull_survey.py`.
