// supabase/functions/clock_reminders/index.ts
//
// Sends clock reminders to phones (web push). Called every 5 minutes by the database (public.clock_reminders_kick,
// pg_cron) with a key from Vault in the x-reminder-secret header; the key is checked against the database.
// Who gets what is worked out in public.clock_reminders_due() (each person's own shift, leave, days off,
// "still working"). The reminder keys are made here the first time and kept in public.push_vapid (no one else
// can read that table); the phones get the public half through public.push_public_key().
// Env: SUPABASE_URL, SUPABASE_SERVICE_ROLE_KEY (set by Supabase).

import "jsr:@supabase/functions-js/edge-runtime.d.ts";
import { createClient } from "jsr:@supabase/supabase-js@2";
import webpush from "npm:web-push@3.6.7";

const SUBJECT = "mailto:kaisynctech@gmail.com";

function json(body: unknown, status = 200) {
  return new Response(JSON.stringify(body), { status, headers: { "Content-Type": "application/json" } });
}

type Due = {
  log_id: number;
  employee_id: string;
  kind: string;
  title: string;
  body: string;
  url: string;
  subs: { endpoint: string; p256dh: string; auth: string }[] | null;
};

Deno.serve(async (req) => {
  const admin = createClient(Deno.env.get("SUPABASE_URL")!, Deno.env.get("SUPABASE_SERVICE_ROLE_KEY")!, {
    auth: { persistSession: false },
  });

  const { data: ok } = await admin.rpc("clock_reminders_secret_ok", { p_secret: req.headers.get("x-reminder-secret") ?? "" });
  if (ok !== true) return json({ error: "not allowed" }, 401);

  // Keys: make them once.
  let { data: keys } = await admin.from("push_vapid").select("public_key, private_key").eq("id", 1).maybeSingle();
  if (!keys) {
    const made = webpush.generateVAPIDKeys();
    const ins = await admin.from("push_vapid").insert({ id: 1, public_key: made.publicKey, private_key: made.privateKey })
      .select("public_key, private_key").maybeSingle();
    keys = ins.data ?? (await admin.from("push_vapid").select("public_key, private_key").eq("id", 1).maybeSingle()).data;
    if (!keys) return json({ error: "could not make reminder keys" }, 500);
  }
  webpush.setVapidDetails(SUBJECT, keys.public_key, keys.private_key);

  const { data: due, error } = await admin.rpc("clock_reminders_due");
  if (error) return json({ error: error.message }, 500);

  let sent = 0;
  for (const d of (due ?? []) as Due[]) {
    const gone: string[] = [];
    let delivered = 0;
    const payload = JSON.stringify({ title: d.title, body: d.body, url: d.url, kind: d.kind, tag: `clock-${d.kind.replace(/_\d+$/, "")}` });
    for (const s of d.subs ?? []) {
      try {
        await webpush.sendNotification({ endpoint: s.endpoint, keys: { p256dh: s.p256dh, auth: s.auth } }, payload, { TTL: 3600, urgency: "high" });
        delivered++;
      } catch (e) {
        const code = (e as { statusCode?: number }).statusCode;
        if (code === 404 || code === 410) gone.push(s.endpoint);   // phone unsubscribed or app removed
        else console.error("[clock_reminders] push failed", code, (e as Error).message);
      }
    }
    await admin.rpc("clock_reminder_result", { p_log_id: d.log_id, p_delivered: delivered, p_gone: gone });
    sent += delivered;
  }
  return json({ due: (due ?? []).length, sent });
});

