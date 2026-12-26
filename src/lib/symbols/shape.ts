import { readFile } from "node:fs/promises";
import { join } from "node:path";

let sprite: string | undefined;

/** What an icon of the library consists of, for a drawing on the server. Null for a name that it does not have. */
export async function symbolShape(name: string): Promise<string | null> {
  // Named in next.config.ts as well, so that it is there beside the built app.
  sprite ??= await readFile(
    join(process.cwd(), "src/lib/symbols/symbols.svg"),
    "utf8",
  );
  const start = `<symbol id="${name}" viewBox="0 0 24 24">`;
  const at = sprite.indexOf(start);
  if (at < 0) return null;
  return sprite.slice(at + start.length, sprite.indexOf("</symbol>", at));
}
