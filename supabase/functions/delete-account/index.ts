// CravePing account deletion (Apple Guideline 5.1.1(v)).
// Deploy: Supabase -> Edge Functions -> New function "delete-account"
// -> paste this file -> Verify JWT ON (default) -> Deploy.
// SUPABASE_URL / SUPABASE_SERVICE_ROLE_KEY are auto-injected by
// Supabase; the service role key never leaves the server.
import { createClient } from 'jsr:@supabase/supabase-js@2';

const cors = {
  'Access-Control-Allow-Origin': '*',
  'Access-Control-Allow-Headers': 'authorization, x-client-info, apikey, content-type',
  'Access-Control-Allow-Methods': 'POST, OPTIONS',
};
const json = (body: unknown, status = 200) =>
  new Response(JSON.stringify(body), { status, headers: { ...cors, 'Content-Type': 'application/json' } });

Deno.serve(async (req) => {
  if (req.method === 'OPTIONS') return new Response('ok', { headers: cors });
  if (req.method !== 'POST') return json({ error: 'POST only' }, 405);

  const authHeader = req.headers.get('Authorization') ?? '';
  if (!authHeader.startsWith('Bearer ')) return json({ error: 'sign-in required' }, 401);

  const url = Deno.env.get('SUPABASE_URL')!;
  const serviceKey = Deno.env.get('SUPABASE_SERVICE_ROLE_KEY')!;
  const anonKey = Deno.env.get('SUPABASE_ANON_KEY')!;

  // Identify the caller from their own JWT — a user can only ever
  // delete themselves; no user id is accepted from the request body.
  const caller = createClient(url, anonKey, {
    global: { headers: { Authorization: authHeader } },
  });
  const { data: { user }, error: userError } = await caller.auth.getUser();
  if (userError || !user) return json({ error: 'invalid session' }, 401);

  const admin = createClient(url, serviceKey, {
    auth: { autoRefreshToken: false, persistSession: false },
  });

  // Explicit deletes first (pins/profiles also cascade from auth.users,
  // but explicit = auditable and works even if FKs change).
  const pins = await admin.from('pins').delete().eq('user_id', user.id);
  if (pins.error) return json({ error: 'could not delete pins' }, 500);
  const profile = await admin.from('profiles').delete().eq('id', user.id);
  if (profile.error) return json({ error: 'could not delete profile' }, 500);

  const { error: deleteError } = await admin.auth.admin.deleteUser(user.id);
  if (deleteError) return json({ error: 'could not delete account' }, 500);

  return json({ deleted: true });
});
