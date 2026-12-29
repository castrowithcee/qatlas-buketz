import type { TokenLimits } from "@/lib/rate-limit/values";
import type { TokenGain } from "@/lib/tokens";

export const GONE = "nicht mehr erreichbar";

export const LIMIT_FIELDS = [
  ["requests", "Anfragen je Minute"],
  ["changes", "Geänderte Objekte je Minute"],
  ["concurrent", "Gleichzeitige Anfragen"],
] as const satisfies readonly (readonly [keyof TokenLimits, string])[];

function placeText(gain: Extract<TokenGain, { kind: "place" }>): string {
  const { place, name, personal, workspaceName } = gain;
  const words = {
    project: personal ? `Persönliches Projekt ${name}` : `Projekt ${name}`,
    teamspace: `Teamspace ${name}`,
    base: personal ? `Persönliche Base ${name}` : `Base ${name}`,
    personal: name,
  };
  return `${words[place]} (Workspace ${workspaceName})`;
}

/** What a changed token may do in addition. */
export function gainText(gain: TokenGain): string {
  switch (gain.kind) {
    case "write":
      return "Schreiben, bisher nur lesen";
    case "personal":
      return "Persönliche Bereiche, auch spätere, samt ihren Projekten und Bases, soweit das Token für sie gilt";
    case "all":
      return `Alle Workspaces, auch künftige, ${gain.personal ? "samt persönlichen Bereichen" : "ohne persönliche Bereiche"}`;
    case "workspace":
      return `Der ganze Workspace ${gain.name}, auch spätere Orte darin, ${gain.personal ? "samt persönlichen Bereichen" : "ohne persönliche Bereiche"}`;
    case "place":
      return placeText(gain);
    case "limit": {
      const [, label] = LIMIT_FIELDS.find(([name]) => name === gain.limit)!;
      return `${label}: ${gain.to === null ? "nur noch die Grenze dieser Instanz" : `bis zu ${gain.to}`}, bisher höchstens ${gain.from}`;
    }
  }
}
