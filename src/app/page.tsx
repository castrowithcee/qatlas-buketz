import { cookies, headers } from "next/headers";
import Link from "next/link";
import { getInstanceAdminStatus } from "@/lib/auth/instance-admin";
import { requireSession } from "@/lib/auth/page";
import {
  ADMIN_PATH,
  API_TOKENS_PATH,
  workspaceCatalogsPath,
  workspaceMembersPath,
  workspaceProjectsPath,
} from "@/lib/auth/routes";
import { PRODUCT_NAME } from "@/lib/projects";
import { listOwnWorkspaces } from "@/lib/workspaces";
import { SignOutButton } from "./_ui/sign-out-button";
import { THEME_COOKIE, themeOf } from "./_ui/theme";
import { ThemeSwitch } from "./_ui/theme-switch";

export default async function HomePage() {
  const session = await requireSession();
  const { admin } = await getInstanceAdminStatus(session.user.id);
  const workspaces = await listOwnWorkspaces(await headers());
  const theme = themeOf((await cookies()).get(THEME_COOKIE)?.value);
  return (
    <main className="mx-auto flex min-h-dvh max-w-xl flex-col justify-center gap-3 p-6">
      <h1 className="text-3xl font-semibold">{PRODUCT_NAME}</h1>
      <p className="text-muted">Angemeldet als {session.user.email}</p>
      <section className="flex flex-col gap-2">
        <h2 className="text-lg font-semibold">Deine Workspaces</h2>
        {workspaces.length === 0 ? (
          <p className="text-muted text-sm">
            Du bist noch in keinem Workspace.
          </p>
        ) : (
          <ul className="divide-line border-line divide-y rounded-md border">
            {workspaces.map((workspace) => (
              <li
                key={workspace.id}
                className="flex flex-wrap items-center justify-between gap-x-3 p-3"
              >
                <span className="break-all">{workspace.name}</span>
                <span className="flex gap-3">
                  <Link
                    href={workspaceProjectsPath(workspace.id)}
                    className="text-sm underline"
                  >
                    Projekte
                  </Link>
                  <Link
                    href={workspaceCatalogsPath(workspace.id)}
                    className="text-sm underline"
                  >
                    Kataloge
                  </Link>
                  {workspace.canManageMembers && (
                    <Link
                      href={workspaceMembersPath(workspace.id)}
                      className="text-sm underline"
                    >
                      Mitglieder
                    </Link>
                  )}
                </span>
              </li>
            ))}
          </ul>
        )}
      </section>
      <ThemeSwitch initial={theme} />
      <div className="flex flex-wrap gap-3">
        {admin && (
          <Link
            href={ADMIN_PATH}
            className="border-line rounded-md border px-4 py-2.5"
          >
            Administration
          </Link>
        )}
        <Link
          href={API_TOKENS_PATH}
          className="border-line rounded-md border px-4 py-2.5"
        >
          API-Tokens
        </Link>
        <SignOutButton />
      </div>
    </main>
  );
}
