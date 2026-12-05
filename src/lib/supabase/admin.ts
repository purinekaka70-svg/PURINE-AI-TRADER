import { createClient as createSupabaseClient } from "@supabase/supabase-js";

/** Server-only Admin API client. Never import this module from a Client Component. */
export function createAdminClient() {
  const url = process.env.NEXT_PUBLIC_SUPABASE_URL;
  const key = process.env.SUPABASE_SECRET_KEY ?? process.env.SUPABASE_SERVICE_ROLE_KEY;
  if (!url || !key) throw new Error("Deriv direct login requires the server-only SUPABASE_SECRET_KEY.");
  return createSupabaseClient(url, key, {
    db: { schema: "public" },
    global: { fetch: (input, init) => fetch(input, { ...init, cache: "no-store" }) },
    auth: { autoRefreshToken: false, persistSession: false, detectSessionInUrl: false },
  });
}
