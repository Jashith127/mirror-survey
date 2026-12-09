# Mirror survey responses (private)

Written by the relay of https://github.com/Jashith127/mirror-survey. Do not edit by hand.

- `raw/<block>/<answer_id>.json`: one file per answer, as the relay received it (plus `submitted_at`).
- `responses.csv`: one row per answered question (and per final note), including the participant's
  name, rebuilt from `raw/` by `.github/workflows/merge.yml` (script `.github/scripts/build_csv.py`)
  after each push. Contains names: keep this repo private.

Pull into AIBIDIY_Interim26 with `uv run tools/pull_survey.py`.
