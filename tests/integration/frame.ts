// The settings pages of a workspace are in menus that only exist with script. Without it, what the
// frame offers is read from the data the server sends to it.

export type Offered = {
  canManageMembers: boolean;
  canManageSettings: boolean;
  canCreate: boolean;
};

/** The rights the frame got for this workspace; null when it does not list it. */
export function offered(html: string, workspaceId: string): Offered | null {
  const data = [
    ...html.matchAll(/self\.__next_f\.push\((\[1,[\s\S]*?\])\)<\/script>/g),
  ]
    .map(([, chunk]) => (JSON.parse(chunk!) as [number, string])[1])
    .join("");
  const match = data.match(
    new RegExp(
      `"id":"${workspaceId}","name":"[^"]*","canManageMembers":(true|false),"canManageSettings":(true|false),"canManageCatalogs":(?:true|false),"canCreate":(true|false)`,
    ),
  );
  if (!match) return null;
  const [canManageMembers, canManageSettings, canCreate] = match
    .slice(1)
    .map((value) => value === "true");
  return {
    canManageMembers: canManageMembers!,
    canManageSettings: canManageSettings!,
    canCreate: canCreate!,
  };
}
