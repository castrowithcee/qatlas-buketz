import { notFound } from "next/navigation";
import { requireSession } from "@/lib/auth/page";
import { SEARCH_PATH } from "@/lib/auth/routes";
import { currentActor } from "../own-workspaces";
import { LiveTasks } from "../workspaces/[id]/aufgaben/live-tasks";
import { searchChoices } from "./data";

// Not an access barrier: a layout is not rendered again on navigation, every page checks itself.
export default async function SearchLayout({
  children,
  task,
}: {
  children: React.ReactNode;
  task: React.ReactNode;
}) {
  await requireSession();
  const actor = await currentActor();
  if (!actor) notFound();
  const { places } = await searchChoices(actor);
  return (
    <main className="flex min-w-0 flex-col md:min-h-[calc(100dvh-var(--top-bar)-0.625rem)]">
      <h1 className="sr-only">Suche</h1>
      <LiveTasks
        accountId={actor.accountId}
        projects={places
          .filter(({ kind }) => kind === "project")
          .map(({ id, name, color, personalAreaId }) => ({
            id,
            name,
            color,
            personalAreaId,
          }))}
        back={{ href: SEARCH_PATH, label: "Zur Suche" }}
        task={task}
      >
        {children}
      </LiveTasks>
    </main>
  );
}
