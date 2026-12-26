import type { Actor } from "@/lib/auth/actor";
import { getBase } from "@/lib/bases";
import { getAppEditorDraft, type AppEditorDraft } from "./draft";
import { getAppEditorOptions, type AppEditorOptions } from "./editor-options";
import {
  getAppPublicationState,
  type AppPublicationState,
} from "./publication";
import { getBaseApp, type BaseApp } from "./read";

/** Everything that the editor of an app opens with. */
export type AppEditor = {
  draft: AppEditorDraft;
  options: AppEditorOptions;
  app: Pick<BaseApp, "name" | "icon" | "color"> & {
    isPublished: boolean;
    publication: AppPublicationState;
    /** What strangers see at its address: this one, or only the usual one, switched off or over a personal base. */
    signIn: "shown" | "off" | "personal";
  };
  /** Of the base: then nothing of the app can be changed. */
  isArchived: boolean;
};

/** Null when the app is not there for the actor in this workspace, also when it may only use it, and for a token. */
export async function getAppEditor(
  actor: Actor,
  workspaceId: string,
  appId: string,
): Promise<AppEditor | null> {
  const draft = await getAppEditorDraft(actor, workspaceId, appId);
  const options =
    draft && (await getAppEditorOptions(actor, workspaceId, appId));
  if (!draft || !options) return null;
  const [app, base, publication] = await Promise.all([
    getBaseApp(actor, options.baseId, appId),
    getBase(actor, options.baseId),
    getAppPublicationState(actor, workspaceId, appId),
  ]);
  if (!app || !base || !publication) return null;
  const { name, icon, color, publishedAt, management } = app;
  return {
    draft,
    options,
    app: {
      name,
      icon,
      color,
      isPublished: publishedAt !== null,
      publication,
      signIn: base.personalAreaId
        ? "personal"
        : management?.showsAtSignIn
          ? "shown"
          : "off",
    },
    isArchived: base.archived,
  };
}
