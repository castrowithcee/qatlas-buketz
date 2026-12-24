import { ENTRIES_MAX_BYTES } from "@/lib/api/endpoints/base-entries";
import type { ApiContext } from "@/lib/api/route";
import { MAX_WRITTEN_ENTRIES } from "@/lib/bases";

/** One change per entry. What the call itself has wrong is found and refused later. */
export async function countEntries({ request }: ApiContext): Promise<number> {
  const text = await request.clone().text();
  if (text.length > ENTRIES_MAX_BYTES) return 1;
  try {
    const count = JSON.parse(text)?.entries?.length;
    return Number.isInteger(count)
      ? Math.min(Math.max(count, 1), MAX_WRITTEN_ENTRIES)
      : 1;
  } catch {
    return 1;
  }
}
