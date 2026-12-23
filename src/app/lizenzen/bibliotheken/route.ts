import { readFile } from "node:fs/promises";
import { join } from "node:path";

export const dynamic = "force-dynamic";

let notices: Awaited<ReturnType<typeof readFile>> | undefined;

/** The notices the image build writes next to the app; a checkout has none. */
export async function GET(): Promise<Response> {
  try {
    notices ??= await readFile(join(process.cwd(), "THIRD-PARTY-NOTICES"));
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== "ENOENT") throw error;
    return new Response(null, { status: 404 });
  }
  return new Response(notices as BodyInit, {
    headers: {
      "Content-Type": "text/plain; charset=utf-8",
      "X-Content-Type-Options": "nosniff",
    },
  });
}
