import { redirect } from "next/navigation";
import { AppShell } from "@/components/layout/app-shell";
import { getServerUser } from "@/lib/firebase/server-auth";

export default async function AppLayout({ children }: { children: React.ReactNode }) {
  const user = await getServerUser();
  if (!user) {
    redirect("/login");
  }
  return <AppShell userEmail={user.email ?? undefined}>{children}</AppShell>;
}
