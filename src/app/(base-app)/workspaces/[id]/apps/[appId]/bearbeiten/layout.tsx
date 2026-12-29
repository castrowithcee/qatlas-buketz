import type { Metadata } from "next";
import type { ReactNode } from "react";
import { AppEditor } from "@/app/_ui/app-editor/app-editor";
import { findPeopleAction } from "@/app/_ui/people-actions";
import { PeopleProvider } from "@/app/_ui/people-search";
import { requireAppEditor } from "./edited";

type Props = { params: Promise<{ id: string; appId: string }> };

export async function generateMetadata({ params }: Props): Promise<Metadata> {
  const { id, appId } = await params;
  const { opened } = await requireAppEditor(id, appId);
  return { title: `${opened.app.name} bearbeiten` };
}

/** The editor stays while its pages change, with the way back over all of them. */
export default async function AppEditorLayout({
  params,
  children,
}: Props & { children: ReactNode }) {
  const { id, appId } = await params;
  const { accountId, opened } = await requireAppEditor(id, appId);
  return (
    <PeopleProvider accountId={accountId} find={findPeopleAction}>
      <AppEditor
        key={appId}
        workspaceId={id}
        appId={appId}
        accountId={accountId}
        opened={opened}
      />
      {children}
    </PeopleProvider>
  );
}
