import type { Metadata } from "next";
import Link from "next/link";
import { notFound } from "next/navigation";
import { buttonClass } from "@/app/_ui/button";
import { projectDocumentsPath } from "@/lib/auth/routes";
import { listDocumentsPage } from "@/lib/documents";
import { requireProject } from "../project";

export const metadata: Metadata = { title: "Dokumente – Buketz" };

const DOCUMENTS_PER_PAGE = 50;
const UUID = /^[0-9a-f]{8}(-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i;

export default async function ProjectDocumentsPage({
  params,
  searchParams,
}: {
  params: Promise<{ id: string; projectId: string }>;
  searchParams: Promise<{
    nach?: string | string[];
    titel?: string | string[];
  }>;
}) {
  const { id, projectId } = await params;
  const { actor } = await requireProject(id, projectId);
  const { nach, titel } = await searchParams;
  const page = await listDocumentsPage(actor, projectId, {
    limit: DOCUMENTS_PER_PAGE,
    // The database refuses a NUL byte; such an address starts at the first page.
    after:
      typeof nach === "string" &&
      UUID.test(nach) &&
      typeof titel === "string" &&
      !titel.includes("\0")
        ? { title: titel, id: nach }
        : null,
    fields: ["id", "title"],
  });
  if (!page) notFound();

  return (
    <section className="flex flex-col gap-2">
      <h2 className="text-lg font-semibold">Dokumente</h2>
      {page.items.length === 0 ? (
        <p className="text-muted text-sm">Keine.</p>
      ) : (
        <ul className="divide-line border-line rounded-box divide-y border">
          {page.items.map((document) => (
            <li key={document.id} className="p-3 text-sm break-words">
              {document.title}
            </li>
          ))}
        </ul>
      )}
      {page.next && (
        <Link
          href={`${projectDocumentsPath(id, projectId)}?${new URLSearchParams({
            nach: page.next.id,
            titel: page.next.title,
          })}`}
          className={`${buttonClass()} self-start`}
        >
          Weitere Dokumente
        </Link>
      )}
    </section>
  );
}
