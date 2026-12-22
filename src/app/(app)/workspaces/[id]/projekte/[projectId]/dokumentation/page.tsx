import type { Metadata } from "next";
import Link from "next/link";
import { notFound } from "next/navigation";
import { buttonClass } from "@/app/_ui/button";
import { positionCursorSchema } from "@/lib/api/query";
import { projectDocumentationPath } from "@/lib/auth/routes";
import { listPages } from "@/lib/pages";
import { requireProject } from "../project";

export const metadata: Metadata = { title: "Dokumentation – Buketz" };

const PAGES_PER_VIEW = 50;

export default async function ProjectDocumentationPage({
  params,
  searchParams,
}: {
  params: Promise<{ id: string; projectId: string }>;
  searchParams: Promise<{
    nach?: string | string[];
    position?: string | string[];
  }>;
}) {
  const { id, projectId } = await params;
  const { actor } = await requireProject(id, projectId);
  const { nach, position } = await searchParams;
  const after = positionCursorSchema.safeParse({ id: nach, position });
  const result = await listPages(
    actor,
    { kind: "project", id: projectId },
    {
      limit: PAGES_PER_VIEW,
      after: after.success ? after.data : null,
      fields: ["id", "title"],
    },
  );
  if (result.status !== "ok") notFound();

  return (
    <section className="flex flex-col gap-2">
      <h2 className="text-lg font-semibold">Dokumentation</h2>
      {result.items.length === 0 ? (
        <p className="text-muted text-sm">Keine.</p>
      ) : (
        <ul className="divide-line border-line rounded-box divide-y border">
          {result.items.map((page) => (
            <li key={page.id} className="p-3 text-sm break-words">
              {page.title}
            </li>
          ))}
        </ul>
      )}
      {result.next && (
        <Link
          href={`${projectDocumentationPath(id, projectId)}?${new URLSearchParams(
            { nach: result.next.id, position: result.next.position },
          )}`}
          className={`${buttonClass()} self-start`}
        >
          Weitere Seiten
        </Link>
      )}
    </section>
  );
}
