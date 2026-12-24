import type { ApiContext } from "@/lib/api/route";
import { FILE_MOVE_MAX_ITEMS } from "@/lib/files/rules";

/** One change per named file and folder. What is wrong with the call is found and refused later. */
export async function countItems({ request }: ApiContext): Promise<number> {
  try {
    const { files = [], folders = [] } = await request.clone().json();
    const count = files.length + folders.length;
    return Number.isInteger(count)
      ? Math.min(Math.max(count, 1), FILE_MOVE_MAX_ITEMS)
      : 1;
  } catch {
    return 1;
  }
}
