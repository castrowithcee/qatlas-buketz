import { renderAppIcon } from "@/app/_ui/app-icon";

export function generateImageMetadata() {
  return [
    { id: "192", size: { width: 192, height: 192 }, contentType: "image/png" },
    { id: "512", size: { width: 512, height: 512 }, contentType: "image/png" },
    {
      id: "maskable",
      size: { width: 512, height: 512 },
      contentType: "image/png",
    },
  ];
}

export default async function Icon({ id }: { id: Promise<string | number> }) {
  const which = String(await id);
  if (which === "192") return renderAppIcon(192);
  if (which === "maskable") return renderAppIcon(512, 0.12);
  return renderAppIcon(512);
}
