import type { Metadata } from "next";
import Link from "next/link";
import { projectPath } from "@/lib/auth/routes";
import { buttonClass } from "@/app/_ui/button";
import { OpenTask } from "../detail/open-task";
import { isTaskId } from "../detail/task-id";

export const metadata: Metadata = { title: "Aufgabe – Buketz" };

/** A task as a whole page: opened directly or reloaded. */
export default async function TaskPage({
  params,
  searchParams,
}: {
  params: Promise<{ id: string; projectId: string; taskId: string }>;
  searchParams: Promise<{ [key: string]: string | string[] | undefined }>;
}) {
  const address = await params;
  const uuid = (value: unknown) =>
    typeof value === "string" && isTaskId(value) ? value : null;
  const { kommentar, hinweis } = await searchParams;
  const commentId = uuid(kommentar);
  const focus = commentId
    ? { commentId, notificationId: uuid(hinweis) }
    : undefined;
  return (
    <>
      <Link
        href={projectPath(address.id, address.projectId)}
        className={`${buttonClass()} self-start`}
      >
        Schließen
      </Link>
      <OpenTask {...address} focus={focus} />
    </>
  );
}
