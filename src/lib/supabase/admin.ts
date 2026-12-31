import "server-only";
import { createClient } from "@supabase/supabase-js";
import { getServerEnv } from "../env";

/**
 * STRICTLY server-only elevated client.
 * Allowed ONLY in:
 *  - src/app/api/items/[id]/extract/route.ts (fenced extraction/quota RPCs)
 *  - src/app/api/items/upload/route.ts (deterministic save RPC)
 *  - src/app/api/internal/notifications/dispatch/route.ts (cron push worker)
 *  - src/app/api/internal/maintenance/cleanup/route.ts (deletion/retention cleanup)
 *  - src/app/api/internal/health/route.ts (ops health checks)
 *  - src/app/api/account/delete/route.ts (auth.admin.deleteUser)
 */
export function createAdminSupabaseClient() {
  const env = getServerEnv();
  if (!env.serviceRoleKey) {
    throw new Error("Missing SUPABASE_SERVICE_ROLE_KEY");
  }
  return createClient(env.supabaseUrl, env.serviceRoleKey, {
    auth: {
      persistSession: false,
      autoRefreshToken: false,
    },
  });
}
