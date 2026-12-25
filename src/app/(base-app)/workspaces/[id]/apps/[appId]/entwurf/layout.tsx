import type { Metadata } from "next";
import type { ReactNode } from "react";
import { baseAppDraftPath, baseAppsPath } from "@/lib/auth/routes";
import { AppFrame } from "../app-frame";
import { requireAppEditor } from "../bearbeiten/edited";
import { DraftNote } from "./draft-note";

type Props = { params: Promise<{ id: string; appId: string }> };

export async function generateMetadata({ params }: Props): Promise<Metadata> {
  const { id, appId } = await params;
  const { opened } = await requireAppEditor(id, appId);
  return { title: `Entwurf von ${opened.app.name}` };
}

/** The stored draft as the app will look, only to be read. No access barrier: every page checks itself. */
export default async function AppDraftLayout({
  params,
  children,
}: Props & { children: ReactNode }) {
  const { id, appId } = await params;
  const { opened } = await requireAppEditor(id, appId);
  const { app, draft, options } = opened;
  return (
    <AppFrame
      app={{ ...app, pages: draft.pages }}
      pathOf={(pageId) => baseAppDraftPath(id, appId, pageId)}
      leaveTo={baseAppsPath(id, options.baseId)}
      below={<DraftNote workspaceId={id} appId={appId} />}
    >
      {children}
    </AppFrame>
  );
}
