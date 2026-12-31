import type { Metadata } from "next";
import { headers } from "next/headers";
import { notFound } from "next/navigation";
import { getSessionActor } from "@/lib/auth/access";
import { requireSession } from "@/lib/auth/page";
import { getWorkspaceFields } from "@/lib/fields";
import { FieldScreen } from "./field-screen";

export const metadata: Metadata = { title: "Felder – Qatlas One" };

export default async function FieldsPage({
  params,
}: {
  params: Promise<{ id: string }>;
}) {
  const { id } = await params;
  await requireSession();
  const actor = await getSessionActor(await headers());
  // Without membership in the workspace the page does not exist for this account.
  const data = actor && (await getWorkspaceFields(actor, id));
  if (!data) notFound();

  return (
    <FieldScreen workspaceId={id} denied={data.denied} fields={data.fields} />
  );
}
