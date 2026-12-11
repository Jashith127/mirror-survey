/**
 * Mirror survey relay (Cloudflare Worker).
 *
 * The survey page is static (GitHub Pages) and holds no credential. It POSTs each answer here; this
 * Worker checks it and writes it as its own file in the PRIVATE responses repo:
 *
 *   raw/<block>/<answer_id>.json
 *
 * GET /progress?pid=<participant id>&name=<name>&qv=<questions_version> lists the calls already answered
 * in that question set by that device ID or that name, read from responses.csv, so a person whose saved
 * progress was lost is not asked the same questions again. It returns clip IDs only, never answers.
 *
 * One file per answer means two people submitting at once never touch the same file, and writing the
 * same answer_id twice is refused by GitHub (422), which we report as "already saved": retries are
 * idempotent. A GitHub Action in the responses repo rebuilds responses.csv from raw/ after each push.
 *
 * Secrets / vars (wrangler.toml and `wrangler secret put`):
 *   GITHUB_TOKEN     fine-grained token: ONLY the responses repo, Contents read and write, with an expiry
 *   RESPONSES_REPO   owner/name of the private responses repo
 *   ALLOWED_ORIGINS  comma-separated origins allowed to post (the Pages site; localhost for testing)
 *   BLOCKS           number of question blocks (7)
 */

const MAX_BYTES = 16 * 1024;
const ID_RE = /^[a-z0-9-]{6,40}$/;
const RATING = new Set(["same", "somewhat", "different"]);
const WHY = new Set(["path", "body_part", "energy", "timing", "whole_body"]);
const SLOT = new Set(["top", "mid", "control"]);
const CLIP_RE = /^[A-Za-z0-9_-]{1,40}$/;
const hits = new Map();          // per-isolate rate limit: a soft brake, not a guarantee

export default {
  async fetch(req, env) {
    const origin = req.headers.get("Origin") || "";
    const allowed = (env.ALLOWED_ORIGINS || "").split(",").map(s => s.trim()).filter(Boolean);
    const cors = allowed.includes(origin)
      ? { "Access-Control-Allow-Origin": origin, "Access-Control-Allow-Methods": "GET, POST, OPTIONS",
          "Access-Control-Allow-Headers": "Content-Type", "Access-Control-Max-Age": "86400", Vary: "Origin" }
      : {};
    const reply = (status, body) => new Response(JSON.stringify(body), {
      status, headers: { "Content-Type": "application/json", ...cors } });

    if (req.method === "OPTIONS") return new Response(null, { status: allowed.includes(origin) ? 204 : 403, headers: cors });
    if (!allowed.includes(origin)) return reply(403, { error: "origin not allowed" });

    const url = new URL(req.url);
    try {
      if (req.method === "GET" && url.pathname === "/assign") return reply(200, await assign(env));
      if (req.method === "GET" && url.pathname === "/progress") {
        if (limited(req.headers.get("CF-Connecting-IP") || "?")) return reply(429, { error: "too many requests" });
        const p = url.searchParams;
        return reply(200, await progress(env, p.get("pid") || "", p.get("name") || "", p.get("qv") || ""));
      }
      if (req.method === "POST" && url.pathname === "/answer") {
        const ip = req.headers.get("CF-Connecting-IP") || "?";
        if (limited(ip)) return reply(429, { error: "too many requests" });
        const text = await req.text();
        if (text.length > MAX_BYTES) return reply(400, { error: "too large" });
        let a;
        try { a = JSON.parse(text); } catch { return reply(400, { error: "not JSON" }); }
        const problem = check(a, Number(env.BLOCKS || 7));
        if (problem) return reply(400, { error: problem });
        a.submitted_at = new Date().toISOString();       // server time; no IP address or user agent is stored
        return reply(200, await write(env, a));
      }
      return reply(404, { error: "not found" });
    } catch (e) {
      return reply(502, { error: "could not save, please retry", detail: String(e.message || e).slice(0, 200) });
    }
  },
};

function limited(ip) {
  const now = Date.now(), w = hits.get(ip) || [];
  const recent = w.filter(t => now - t < 60_000);
  recent.push(now);
  hits.set(ip, recent);
  if (hits.size > 5000) hits.clear();
  return recent.length > 40;                         // 40 answers a minute from one address
}

function check(a, blocks) {
  const str = (v, max) => typeof v === "string" && v.length <= max;
  if (!a || typeof a !== "object" || Array.isArray(a)) return "not an object";
  if (!ID_RE.test(a.answer_id || "")) return "answer_id";
  if (!/^[0-9a-f-]{36}$/.test(a.participant_id || "")) return "participant_id";
  if (!ID_RE.test(a.session_id || "")) return "session_id";
  if (!Number.isInteger(a.block) || a.block < 0 || a.block >= blocks) return "block";
  if (!str(a.questions_version || "", 40)) return "questions_version";
  if (typeof a.name !== "string" || !a.name.trim() || a.name.length > 80) return "name";
  if (a.kind === "final_note") return str(a.note, 2000) ? null : "note";
  if (a.kind !== "answer") return "kind";
  // a set is every question plus the repeat (71 now); 300 leaves room if the library grows
  if (!Number.isInteger(a.q_index) || a.q_index < 0 || a.q_index > 300) return "q_index";
  if (!CLIP_RE.test(a.call || "")) return "call";
  if (!Array.isArray(a.shown) || a.shown.length !== 4) return "shown";
  for (const s of a.shown) {
    if (!s || !CLIP_RE.test(s.clip || "") || !SLOT.has(s.slot_kind) || !Number.isInteger(s.display_pos)) return "shown item";
  }
  const clips = new Set(a.shown.map(s => s.clip));
  if (!clips.has(a.choice)) return "choice";
  // one rating, on the clip picked as most alike
  if (!a.ratings || Object.keys(a.ratings).length !== 1 || !RATING.has(a.ratings[a.choice])) return "ratings";
  if (!Array.isArray(a.why_chips) || !a.why_chips.every(w => WHY.has(w))) return "why_chips";
  if (!str(a.note ?? "", 1000)) return "note";
  if (!Number.isFinite(a.ms_on_question) || a.ms_on_question < 0) return "ms_on_question";
  return null;
}

async function gh(env, path, init = {}) {
  return fetch(`https://api.github.com/repos/${env.RESPONSES_REPO}${path}`, {
    ...init,
    headers: { Authorization: `Bearer ${env.GITHUB_TOKEN}`, Accept: "application/vnd.github+json",
               "X-GitHub-Api-Version": "2022-11-28", "User-Agent": "mirror-survey-relay", ...(init.headers || {}) },
  });
}

async function write(env, a) {
  const path = `raw/${a.block}/${a.answer_id}.json`;
  const body = JSON.stringify({
    message: `answer ${a.answer_id}`,
    content: b64(JSON.stringify(a) + "\n"),
  });
  // A create needs no sha. 409 = the branch moved under us (another answer landed): retry.
  for (let attempt = 0; attempt < 6; attempt++) {
    const r = await gh(env, `/contents/${path}`, { method: "PUT", body });
    if (r.status === 201 || r.status === 200) return { saved: true, answer_id: a.answer_id };
    const text = r.status === 409 || r.status >= 500 ? "" : await r.text();
    // 422 "sha wasn't supplied" = a file with this answer_id exists: the answer is already saved
    if (r.status === 422 && /sha/i.test(text)) return { saved: true, duplicate: true, answer_id: a.answer_id };
    if (r.status !== 409 && r.status < 500) throw new Error(`GitHub ${r.status}: ${text.slice(0, 120)}`);
    await new Promise(res => setTimeout(res, 150 * 2 ** attempt + Math.random() * 200));
  }
  throw new Error("GitHub kept refusing the write");
}

async function assign(env) {
  // Count started sessions per block from the file names (raw/<block>/<session>-00.json), pick the smallest.
  const blocks = Number(env.BLOCKS || 7);
  const counts = Array(blocks).fill(0);
  const r = await gh(env, `/git/trees/HEAD?recursive=1`);
  if (r.ok) {
    const { tree = [] } = await r.json();
    for (const t of tree) {
      const m = /^raw\/(\d+)\/[a-z0-9-]+-00\.json$/.exec(t.path);
      if (m && +m[1] < blocks) counts[+m[1]] += 1;
    }
  }
  const min = Math.min(...counts);
  const least = counts.map((c, i) => [c, i]).filter(([c]) => c === min).map(([, i]) => i);
  return { block: least[Math.floor(Math.random() * least.length)], counts };
}

// Same person = same device ID, or the same name ignoring case and extra spaces.
const sameName = s => s.normalize("NFKC").trim().replace(/\s+/g, " ").toLowerCase();

async function progress(env, pid, name, qv) {
  pid = /^[0-9a-f-]{36}$/.test(pid) ? pid : "";
  name = sameName(name.slice(0, 80));
  if ((!pid && !name) || !/^[0-9a-f]{12}$/.test(qv)) return { answered: [] };
  const r = await gh(env, `/contents/responses.csv`, { headers: { Accept: "application/vnd.github.raw" } });
  if (r.status === 404) return { answered: [] };            // no answers yet
  if (!r.ok) throw new Error(`GitHub ${r.status}`);
  const rows = parseCsv((await r.text()).replace(/^\uFEFF/, ""));
  const head = rows.shift() || [];
  const col = k => head.indexOf(k);
  const [cKind, cPid, cName, cCall, cRepeat, cQv] =
    ["kind", "participant_id", "name", "call", "is_repeat", "questions_version"].map(col);
  const answered = new Set();
  for (const row of rows) {
    if (row[cKind] !== "answer" || /^true$/i.test(row[cRepeat] || "") || row[cQv] !== qv) continue;
    if ((pid && row[cPid] === pid) || (name && sameName(row[cName] || "") === name)) answered.add(row[cCall]);
  }
  return { answered: [...answered] };
}

// RFC 4180 CSV: quoted fields may hold commas, quotes ("") and line breaks (notes do).
function parseCsv(text) {
  const rows = []; let row = [], field = "", quoted = false;
  for (let i = 0; i < text.length; i++) {
    const c = text[i];
    if (quoted) {
      if (c === '"') { if (text[i + 1] === '"') { field += '"'; i++; } else quoted = false; }
      else field += c;
    } else if (c === '"') quoted = true;
    else if (c === ",") { row.push(field); field = ""; }
    else if (c === "\n" || c === "\r") {
      if (c === "\r" && text[i + 1] === "\n") i++;
      row.push(field); rows.push(row); row = []; field = "";
    } else field += c;
  }
  if (field || row.length) { row.push(field); rows.push(row); }
  return rows;
}

function b64(s) {
  const bytes = new TextEncoder().encode(s);
  let bin = "";
  for (const b of bytes) bin += String.fromCharCode(b);
  return btoa(bin);
}
