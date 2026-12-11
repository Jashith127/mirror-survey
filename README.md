# Mirror similarity survey

A phone-friendly survey that asks people which dance clips *look alike*, to tune the scoring of
**Mirror** in Dance Chat Studio (the AIBIDIY_Interim26 project). Each question shows one call clip
and four replies chosen by the current pure Mirror algorithm. The person picks the reply that
is most alike; only then does a rating appear, on that reply only (*Same movement / Somewhat alike /
Different*), and they can say what made it alike. The other three replies are not rated. Ranks and scores are never
shown.

- **Survey:** https://jashith127.github.io/mirror-survey/
- **Answers:** the private repo `Jashith127/mirror-survey-responses`, file `responses.csv`

## What is where

```
site/                  the static survey (served by GitHub Pages)
  index.html, app.js, style.css, config.js
  survey.json          questions as the page loads them (generated)
  clips/<name>.mp4     every library clip: cut after the opening clap, no audio, 480 px high
  posters/<name>.jpg   first frame of each clip, shown while it loads
data/questions.json    the same questions with each shown clip's rank, match and per-feature closeness
relay/                 Cloudflare Worker that saves answers (holds the only token)
responses-repo/        template for the private responses repo (its merge workflow)
.github/workflows/pages.yml   deploys site/ when it changes
```

## How answers are saved

GitHub Pages can only serve files, so the page POSTs each answer to a small Cloudflare Worker
(`relay/worker.js`). The Worker checks the answer (allowed origin, shape, size, a per-address rate
limit) and writes it as **its own file**, `raw/<block>/<answer_id>.json`, in the private responses
repo. A GitHub Action there rebuilds **`responses.csv`** from `raw/` after every push: one row per
answered question (plus one per final note), with the person's name in the `name` column.

- **No token in the page or this repo.** The Worker holds a fine-grained GitHub token limited to the
  responses repo, Contents read and write only, with an expiry date, stored as an encrypted Worker
  secret.
- **Nothing lost when people submit at once.** Each answer is a separate file, so writes never
  overwrite each other; the Worker retries when GitHub reports the branch moved. Writing the same
  `answer_id` twice is refused by GitHub, which the Worker reports as "already saved", so retries
  never duplicate.
- **Nothing lost when a phone drops its connection.** The page keeps each unsent answer in
  `localStorage` and retries until the Worker confirms it.
- **Stop any time, continue later.** Each question is sent the moment the person presses Next, so
  every finished question is in the CSV even if they close the page. Their place is kept in the
  browser: opening the link again on the same device shows "Continue from question N". (A question
  left half done is not saved; a different device starts a new set.)
- **What is stored:** the name the person types before starting, a random participant ID made in the
  browser, and the answers. No email, IP address or user agent. The responses repo is private, and
  `tools/pull_survey.py` writes into `review/survey/`, which is git-ignored, so names stay out of git.

## Regenerate the clips and questions

When the Mirror algorithm or the library changes, run this from the AIBIDIY_Interim26 folder
(this repo cloned next to it as `../mirror-survey`):

```
uv run tools/make_survey.py ../mirror-survey            # questions, plus any missing clips and posters
uv run tools/make_survey.py ../mirror-survey --clips    # also re-encode every clip
```

It runs pure Mirror (`respond.respond(..., force="mirror")`, exactly as the app does) with every
library clip as the call and writes `site/survey.json` and `data/questions.json`. Each question shows
ranks 1 to 3 of the winning reading plus a fourth slot: rank 4 on most questions, a mid-ranked clip
(rank 10 to 25) on about 20% of questions, and a low-ranked control (bottom 10%) on about 20%.
Every library clip is a call, and **every person answers all 70** (one set, `BLOCKS = 1` in
`make_survey.py`; about 65 minutes, saved as they go, so people can stop and come back). When fewer than 4 clips are led by
the same limb (the 3 head calls: only 2 other head clips), the empty slots go to the best clips led by
another part, scored by the same Mirror requests. `data/questions.json` marks them `slot_kind:
"other_limb"` and `in_limb_pool: false`; `site/survey.json` sends them as `top`, because the relay
accepts top / mid / control only. Each answer records `algo_version` (commit, rules hash,
`whole_body_share`) and `questions_version`, so answers from different versions are never mixed by
mistake. Each answer also says `algorithm`: `survey_tuned` (the current Mirror) or
`three_readings` (the earlier one), so answers from a page opened before a switch are easy to filter;
`build_csv.py` fills it in from `algo_version` for answers saved before the field existed. Commit and push: the Pages workflow redeploys `site/`. After changing `app.js`, `style.css` or
`config.js`, bump the `?v=` number on their links in `site/index.html`: Pages lets browsers cache
files for 10 minutes, and the new number makes them fetch the new copy at once. People part way through an old
version start a fresh set.

## Pull the answers into AIBIDIY_Interim26

```
uv run tools/pull_survey.py
```

Needs the GitHub CLI signed in with access to the responses repo. Writes `review/survey/responses.csv`
(a copy of the survey's CSV) and `review/survey/pairs.csv`: one row per shown reply with whether it
was picked, the rating (only the picked reply has one), and that reply's rank and scores under every
reading. That table is what the
Mirror weights get fitted against.

## Checks built into the answers

- Reply order and question order are shuffled for each person; the position shown is recorded.
- The 2nd question of each set comes back as question 70 of 71 (`repeatAt` in `config.js`) with the replies reshuffled, never in the same places as the first time (`is_repeat`,
  `repeat_of`): agreement between the two is a reliability score per person.
- Flags (stored, never used to block anyone): `too_fast` (under 8 s on a question),
  `control_picked`, `control_rated_same`.
- With one set, everyone gets set 0. The relay's `/assign` still answers with one of its 7 blocks
  (`BLOCKS` in `relay/wrangler.toml`); the page ignores a set it does not have and uses set 0, so
  `assigned_by` reads `random`. Set the relay's `BLOCKS` to 1 on its next deploy to tidy this up.

## Set up from scratch

1. **Responses repo (private):** create `mirror-survey-responses`, copy `responses-repo/.github/`
   into it, commit and push. Settings > Actions > General > Workflow permissions: *Read and write*.
2. **Token:** GitHub > Settings > Developer settings > Fine-grained tokens > Generate. Repository
   access: *Only select repositories*, the responses repo. Permissions: *Contents: Read and write*.
   Set an expiry after the survey ends.
3. **Relay:** in `relay/`, run `npx wrangler login`, then `npx wrangler secret put GITHUB_TOKEN`
   (paste the token), then `npx wrangler deploy`. Note the `*.workers.dev` address it prints.
4. **Site:** put that address in `site/config.js` (`relay: "https://…workers.dev"`), commit and push.
   Settings > Pages > Source: *GitHub Actions*.
5. Answer one question on the live site, then check `raw/` and `responses.csv` in the responses repo.

To stop collecting: delete the Worker (`npx wrangler delete`) or revoke the token. The site keeps
working but answers stay queued in each browser.
