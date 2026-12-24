import type { Actor } from "@/lib/auth/actor";
import { withActingAccount } from "@/lib/db";
import { knownSymbol } from "./library";
import type { SymbolImage } from "./read";
import type { SymbolState } from "./rules";

/** What an export says about the symbol of an object. */
export type ExportedSymbol = Pick<
  SymbolState,
  "icon" | "color" | "showsImage"
> & { image: SymbolImage | null };

/** Null without one. One at a time, because of the image. */
export function getSymbolForExport(
  actor: Actor,
  id: string,
): Promise<ExportedSymbol | null> {
  return withActingAccount(actor, async (client) => {
    const { rows } = await client.query<
      Omit<ExportedSymbol, "image"> & {
        contentType: string | null;
        content: Buffer | null;
      }
    >(
      `SELECT s.icon, s.color, s.shows_image AS "showsImage",
              i.content_type AS "contentType", i.content
         FROM symbol s LEFT JOIN symbol_image i ON i.id = s.image_id
        WHERE s.id = $1`,
      [id],
    );
    if (!rows[0]) return null;
    const { contentType, content, ...symbol } = rows[0];
    const icon = knownSymbol(symbol.icon);
    if (icon === null && symbol.color === null && !content) return null;
    return {
      ...symbol,
      icon,
      image: contentType && content ? { contentType, content } : null,
    };
  });
}
