import { lookIcon } from "@/app/_ui/apps/look-icon";
import type { AppIcon } from "@/lib/auth/routes";
import { readDeviceLook } from "../../look";

export const dynamic = "force-dynamic";

const ICONS: readonly string[] = [
  "180",
  "192",
  "512",
  "maskable",
] satisfies AppIcon[];
const isIcon = (value: string): value is AppIcon => ICONS.includes(value);

export async function GET(
  request: Request,
  { params }: { params: Promise<{ adresse: string; art: string }> },
): Promise<Response> {
  const { adresse, art } = await params;
  if (!isIcon(art)) return new Response(null, { status: 404 });
  const found = await readDeviceLook(request, adresse);
  return new Response(await lookIcon(found?.look ?? null, art), {
    headers: {
      "Content-Type": "image/png",
      "X-Content-Type-Options": "nosniff",
    },
  });
}
