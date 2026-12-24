import type { ApiContext } from "./route";

/** One change per object in a list of the body. What is wrong with the call is found and refused later. */
export const countNamed =
  (list: string, most: number) =>
  async ({ request }: ApiContext): Promise<number> => {
    try {
      const body = await request.clone().json();
      const count: unknown = body[list].length;
      return Number.isInteger(count)
        ? Math.min(Math.max(count as number, 1), most)
        : 1;
    } catch {
      return 1;
    }
  };
