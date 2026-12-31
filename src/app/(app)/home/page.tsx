import { HomeClient } from "@/components/dashboard/home-client";
import { DEFAULT_TIMEZONE } from "@/lib/constants";
import { formatGreeting } from "@/lib/format";
import { createServerSupabaseClient } from "@/lib/supabase/server";

export default async function HomePage() {
  const supabase = await createServerSupabaseClient();
  const {
    data: { user },
  } = await supabase.auth.getUser();

  const [{ data: profile }, { data: actions }, { data: recentItems }, { count: pendingReview }] =
    await Promise.all([
      supabase
        .from("profiles")
        .select("full_name, timezone")
        .eq("id", user!.id)
        .maybeSingle(),
      supabase
        .from("actions")
        .select("id, title, description, status, priority, remind_at, due_at, source_item_id")
        .eq("user_id", user!.id)
        .eq("status", "pending")
        .order("remind_at", { ascending: true, nullsFirst: false })
        .limit(30),
      supabase
        .from("items")
        .select("id, title, status, created_at")
        .eq("user_id", user!.id)
        .order("created_at", { ascending: false })
        .limit(5),
      supabase
        .from("items")
        .select("id", { count: "exact", head: true })
        .eq("user_id", user!.id)
        .in("status", ["needs_clarification", "extracted"]),
    ]);

  const timeZone = profile?.timezone ?? DEFAULT_TIMEZONE;
  const firstName = (profile?.full_name ?? "").trim().split(/\s+/)[0] ?? "";

  return (
    <HomeClient
      greeting={formatGreeting(timeZone)}
      displayName={firstName}
      timeZone={timeZone}
      initialActions={actions ?? []}
      recentItems={recentItems ?? []}
      pendingReviewCount={pendingReview ?? 0}
    />
  );
}
