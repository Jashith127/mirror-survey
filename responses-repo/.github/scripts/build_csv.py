"""Build responses.csv: one row per answered question (and one per final note), from raw/*/*.json."""
import csv, glob, json

LETTERS = "ABCD"
COLUMNS = ["submitted_at", "name", "kind", "participant_id", "session_id", "answer_id", "block", "q_index",
           "total_questions", "is_repeat", "repeat_of", "call"]
for L in LETTERS:
    COLUMNS += [f"reply_{L}_clip", f"reply_{L}_slot", f"reply_{L}_rank", f"reply_{L}_match",
                f"reply_{L}_main_movement", f"reply_{L}_whole_body"]
COLUMNS += ["choice_letter", "choice_clip", "choice_slot", "choice_rank", "rating", "why_chips", "note",
            "seconds_on_question", "synced_replays", "flags", "device", "algorithm", "reading", "algo_commit",
            "algo_uncommitted_changes", "rules_hash", "whole_body_share", "questions_version", "assigned_by",
            "client_time"]

rows = []
for path in glob.glob("raw/*/*.json"):
    with open(path, encoding="utf-8") as f:
        a = json.loads(f.read())
    algo = a.get("algo_version") or {}
    r = {k: a.get(k, "") for k in COLUMNS if k in a}
    # survey_tuned / three_readings; answers saved before the page sent it are told apart by their
    # algo_version: only the survey-tuned Mirror lists mirror_features
    r.update(algorithm=a.get("algorithm") or ("survey_tuned" if algo.get("mirror_features") else "three_readings"))
    r.update(kind=a.get("kind", ""), note=a.get("note", ""),
             algo_commit=algo.get("commit", ""), algo_uncommitted_changes=algo.get("uncommitted_changes", ""),
             rules_hash=algo.get("rules_hash", ""), whole_body_share=algo.get("whole_body_share", ""))
    if a.get("kind") == "answer":
        shown = sorted(a["shown"], key=lambda s: s["display_pos"])
        for L, s in zip(LETTERS, shown):
            r.update({f"reply_{L}_clip": s["clip"], f"reply_{L}_slot": s.get("slot_kind", ""),
                      f"reply_{L}_rank": s.get("rank", ""), f"reply_{L}_match": s.get("match", ""),
                      f"reply_{L}_main_movement": s.get("main_movement", ""),
                      f"reply_{L}_whole_body": s.get("whole_body", "")})
            if s["clip"] == a["choice"]:
                r.update(choice_letter=L, choice_clip=s["clip"], choice_slot=s.get("slot_kind", ""),
                         choice_rank=s.get("rank", ""))
        r.update(rating=a["ratings"].get(a["choice"], ""), why_chips="|".join(a.get("why_chips", [])),
                 seconds_on_question=round(a.get("ms_on_question", 0) / 1000, 1),
                 synced_replays="|".join(a.get("synced_replays", [])), flags="|".join(a.get("flags", [])),
                 reading=shown[0].get("reading", ""))
    rows.append(r)

def safe(v):
    # a typed name or note starting with = + - @ would run as a formula in Excel: make it plain text
    return "'" + v if isinstance(v, str) and v[:1] in ("=", "+", "-", "@") else v


rows = [{k: safe(v) if k in ("name", "note") else v for k, v in r.items()} for r in rows]
rows.sort(key=lambda r: (r.get("submitted_at", ""), r.get("answer_id", "")))
with open("responses.csv", "w", newline="", encoding="utf-8-sig") as f:   # utf-8-sig: Excel reads names right
    w = csv.DictWriter(f, fieldnames=COLUMNS, extrasaction="ignore")
    w.writeheader()
    w.writerows(rows)
print(len(rows), "rows -> responses.csv")
