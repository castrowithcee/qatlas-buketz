import Link from "next/link";
import { getInstanceAdminStatus } from "@/lib/auth/instance-admin";
import { requireSession } from "@/lib/auth/page";
import { ADMIN_PATH } from "@/lib/auth/routes";
import { PRODUCT_NAME } from "@/lib/projects";
import { SignOutButton } from "./_ui/sign-out-button";

export default async function HomePage() {
  const session = await requireSession();
  const { admin } = await getInstanceAdminStatus(session.user.id);
  return (
    <main className="mx-auto flex min-h-dvh max-w-xl flex-col justify-center gap-3 p-6">
      <h1 className="text-3xl font-semibold">{PRODUCT_NAME}</h1>
      <p className="text-muted">Angemeldet als {session.user.email}</p>
      <div className="flex gap-3">
        {admin && (
          <Link
            href={ADMIN_PATH}
            className="border-line rounded-md border px-4 py-2.5"
          >
            Administration
          </Link>
        )}
        <SignOutButton />
      </div>
    </main>
  );
}
