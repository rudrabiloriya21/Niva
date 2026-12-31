import { redirect } from "next/navigation";
import { HomeClient } from "@/components/dashboard/home-client";
import { DEFAULT_TIMEZONE } from "@/lib/constants";
import { getAdminDb } from "@/lib/firebase/admin";
import { ensureUserProfile, getServerUser } from "@/lib/firebase/server-auth";
import { formatGreeting } from "@/lib/format";

export default async function HomePage() {
  const user = await getServerUser();
  if (!user) redirect("/login");

  const db = getAdminDb();
  const [profile, actionsSnap, itemsSnap] = await Promise.all([
    ensureUserProfile(user),
    db
      .collection("actions")
      .where("user_id", "==", user.uid)
      .where("status", "==", "pending")
      .limit(50)
      .get(),
    db.collection("items").where("user_id", "==", user.uid).limit(50).get(),
  ]);

  const actions = actionsSnap.docs
    .map((d) => d.data() as {
      id: string;
      title: string;
      description: string | null;
      status: string;
      priority: string;
      remind_at: string | null;
      due_at: string | null;
      source_item_id: string | null;
    })
    .sort((a, b) => {
      if (!a.remind_at && !b.remind_at) return 0;
      if (!a.remind_at) return 1;
      if (!b.remind_at) return -1;
      return a.remind_at.localeCompare(b.remind_at);
    });

  const allItems = itemsSnap.docs
    .map((d) => d.data() as { id: string; title: string | null; status: string; created_at: string })
    .sort((a, b) => b.created_at.localeCompare(a.created_at));

  const pendingReviewCount = allItems.filter(
    (i) => i.status === "needs_clarification" || i.status === "extracted"
  ).length;

  const timeZone = String(profile.timezone ?? DEFAULT_TIMEZONE);
  const firstName = String(profile.full_name ?? "").trim().split(/\s+/)[0] ?? "";

  return (
    <HomeClient
      greeting={formatGreeting(timeZone)}
      displayName={firstName}
      timeZone={timeZone}
      initialActions={actions}
      recentItems={allItems.slice(0, 5)}
      pendingReviewCount={pendingReviewCount}
    />
  );
}
