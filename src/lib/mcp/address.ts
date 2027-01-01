import { readAuthEnv } from "@/lib/auth/config";
import { ApiRefusal } from "./api";

/** The addresses of objects in the app, built from PUBLIC_URL and the paths of the app alone. */

export const addressOf = (path: string) =>
  new URL(path, readAuthEnv().publicUrl).href;

/**
 * The address of what was just created, by one read that names its workspace. An address is an extra: what was
 * created is answered without it as well.
 */
export async function addressAfter(
  read: () => Promise<{ workspaceId?: unknown }>,
  path: (workspaceId: string) => string,
): Promise<string | undefined> {
  try {
    const { workspaceId } = await read();
    return typeof workspaceId === "string"
      ? addressOf(path(workspaceId))
      : undefined;
  } catch (error) {
    if (!(error instanceof ApiRefusal)) throw error;
    return undefined;
  }
}
