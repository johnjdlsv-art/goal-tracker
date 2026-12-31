// The one address the iPhone sends to. It takes sleep from Health Auto Export (JSON) and Strong's workouts (its CSV export, or one
// workout shared as text), nothing else.
// The phone proves itself with a key made on the page. Only the key's SHA-256 is stored, and it can only add sleep, lifts and
// workout ticks for the person who made it. It never deletes. "imports.js" is the copy in the top folder.
import { createClient } from "npm:@supabase/supabase-js@2.121.0";
import "./imports.js";
// deno-lint-ignore no-explicit-any
const I = (globalThis as any).Imports;
const db = createClient(Deno.env.get("SUPABASE_URL")!, Deno.env.get("SUPABASE_SERVICE_ROLE_KEY")!, { auth: { persistSession: false } });
const MAX = 8_000_000;
const say = (status: number, text: string) => new Response(text, { status, headers: { "content-type": "text/plain; charset=utf-8", "cache-control": "no-store" } });
// deno-lint-ignore no-explicit-any
const ok = ({ data, error }: any) => { if (error) throw new Error(error.message); return data; };

async function read(req: Request) { // stops at the limit instead of trusting the stated length
  const parts: Uint8Array[] = []; let n = 0;
  if (req.body) for await (const p of req.body) { n += p.length; if (n > MAX) return null; parts.push(p); }
  const all = new Uint8Array(n); let at = 0;
  for (const p of parts) { all.set(p, at); at += p.length; }
  return all;
}

Deno.serve(async (req) => {
  try {
    if (req.method !== "POST") return say(405, "This address only takes data from your iPhone.");
    const key = req.headers.get("x-key")?.trim() ?? "";
    if (!/^[0-9a-f]{40}$/.test(key)) return say(401, "The key is missing or wrong. Copy it again from the goal tracker.");
    const hash = [...new Uint8Array(await crypto.subtle.digest("SHA-256", new TextEncoder().encode(key)))].map((b) => b.toString(16).padStart(2, "0")).join("");
    const who = ok(await db.from("device_keys").select("owner").eq("hash", hash).maybeSingle());
    if (!who) return say(401, "This key is turned off. Make a new one on the goal tracker.");
    const owner = who.owner, raw = await read(req);
    if (!raw) return say(413, "That file is too large.");
    let text = new TextDecoder().decode(raw);
    const type = req.headers.get("content-type") ?? "";
    if (/^multipart\/form-data/i.test(type)) {
      const form = await new Response(raw, { headers: { "content-type": type } }).formData();
      const file = [...form.values()].find((v) => v instanceof File) as File | undefined;
      text = file ? await file.text() : "";
    }
    text = text.replace(/^\uFEFF/, "").trim();
    // deno-lint-ignore no-explicit-any
    const rows = async (kind: string) => { const out: any[] = [];
      for (let from = 0;; from += 1000) {
        const got = ok(await db.from("entries").select("id,data").eq("owner", owner).eq("kind", kind).order("id").range(from, from + 999));
        // deno-lint-ignore no-explicit-any
        out.push(...got.map((r: any) => ({ ...r.data, id: r.id }))); if (got.length < 1000) return out;
      } };
    // deno-lint-ignore no-explicit-any
    const save = async (jobs: any[]) => { if (jobs.length) ok(await db.from("entries").upsert(jobs.map(([kind, id, data]) => ({ owner, kind, id, data })), { onConflict: "owner,kind,id" })); };
    const seen = async (what: string, more = {}) => ok(await db.from("device_keys").update({ [what]: new Date().toISOString(), ...more }).eq("hash", hash));

    if (text.startsWith("{")) {
      let body; try { body = JSON.parse(text); } catch { return say(400, "That isn't complete JSON."); }
      const list = I.sleepIn(body);
      const plan = list.length ? I.planSleep(list, await rows("sleep")) : { jobs: [], say: "No sleep in this export" };
      // The fields that came, with every digit as 0, so a new format can be told from the log.
      if (plan.unread) console.warn("unread sleep", JSON.stringify(list[0], (k, v) => k === "source" ? undefined : typeof v === "string" ? v.replace(/\d/g, "0") : typeof v === "number" ? 0 : v)?.slice(0, 900));
      await save(plan.jobs); await seen("sleep_at", { sleep_say: plan.say });
      return say(200, plan.say + ".");
    }
    const f = I.readStrong(text);
    if (!f) return say(400, /^https?:\/\/link\.strong\.app\/\S+$/.test(text) ? "Strong only sent a link, not the workout. Use Export Workouts instead." : "That isn't a Strong workout. Nothing was changed.");
    const [lifts, ticks, goals, settings] = await Promise.all(["lifts", "ticks", "goals", "settings"].map(rows));
    const goal = goals.find((g) => g.id === lifts[0]?.goal) ?? goals.find((g) => g.mode === "streak" && g.plan);
    if (!goal) return say(409, "There is no lifting goal on the goal tracker.");
    // deno-lint-ignore no-explicit-any
    const task = (goal.tasks ?? []).find((t: any) => !t.hidden)?.id, start = settings.find((s) => s.id === "block")?.start ?? "9999";
    const today = new Date(Date.now() + 14 * 36e5).toISOString().slice(0, 10); // the furthest-ahead time zone
    const plan = I.planStrong(f, { lifts, ticks, goal: goal.id, task, start, today });
    await save(plan.jobs); await seen("strong_at");
    return say(200, plan.say + ".");
  } catch (e) {
    console.error(e instanceof Error ? e.message : "failed");
    return say(500, "The goal tracker couldn't save this. Try again in a minute.");
  }
});
