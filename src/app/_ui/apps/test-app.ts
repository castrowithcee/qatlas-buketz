import type { AppEntry, OpenAppBlock, OpenAppPage } from "@/lib/apps";
import type { AppData, AppFields } from "./data";

/** For tests alone: a store of wine as an app opens it, and its entries from memory. */

export const NAME = "00000000-0000-4000-8000-000000000001";
export const MAKER = "00000000-0000-4000-8000-000000000002";
export const PRICE = "00000000-0000-4000-8000-000000000003";
export const KIND = "00000000-0000-4000-8000-000000000004";
export const LABEL = "00000000-0000-4000-8000-000000000005";
export const ORDERS = "00000000-0000-4000-8000-000000000006";
export const WORTH = "00000000-0000-4000-8000-000000000007";
export const FILLED = "00000000-0000-4000-8000-000000000008";

export const euro = { kind: "currency", currency: "EUR" } as const;
export const fields: AppFields = {
  [NAME]: { name: "Name", type: "text" },
  [MAKER]: { name: "Weingut", type: "text" },
  [PRICE]: { name: "Preis", type: "number", format: euro },
  [KIND]: { name: "Art", type: "single_select" },
  [LABEL]: { name: "Etikett", type: "file" },
  [ORDERS]: { name: "Bestellungen", type: "link" },
  [WORTH]: {
    name: "Lagerwert",
    type: "formula",
    valueType: "number",
    format: euro,
  },
  [FILLED]: { name: "Abgefüllt", type: "date" },
};
export const red = { id: "red", name: "Rot", color: "red" };
export const white = { id: "white", name: "Weiß", color: "yellow" };

export const wine = (n: number, values: AppEntry["values"] = {}): AppEntry => ({
  id: `wine-${n}`,
  name: `Wein ${n}`,
  values: { [NAME]: `Wein ${n}`, ...values },
});

type View = Extract<OpenAppBlock, { type: "view" }>;
export const viewOf = (
  presentation: View["presentation"],
  options: Partial<View["options"]> = {},
  more: Partial<View> = {},
): View => ({
  id: "aaaaaaaaaaaa",
  x: 0,
  y: 0,
  w: 12,
  h: 4,
  type: "view",
  name: "Knappe Weine",
  presentation,
  options: { sort: [], widths: {}, summaries: {}, fields: [NAME], ...options },
  ...more,
});
export const pageOf = (
  blocks: OpenAppBlock[],
  more: Partial<OpenAppPage> = {},
): OpenAppPage => ({
  id: "pppppppppppp",
  name: "Heute",
  kind: "free",
  blocks,
  ...more,
});

/** Shows nothing at all as long as it is not told what. */
export const dataOf = (some: Partial<AppData> = {}): AppData => ({
  entries: async () => null,
  entry: async () => null,
  summary: async () => null,
  chart: async () => null,
  fileUrl: (blockId, entryId, fileId) =>
    `/datei/${blockId}/${entryId}/${fileId}`,
  ...some,
});
