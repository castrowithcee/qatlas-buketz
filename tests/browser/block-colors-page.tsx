import { StrictMode, useState } from "react";
import { createRoot } from "react-dom/client";
import { BlockColorSettings } from "@/app/_ui/app-editor/block-colors";
import { buttonStyle } from "@/app/_ui/apps/colors";
import type { AppBlock } from "@/lib/apps/format";

/** The page of block-colors.spec.ts, without the app. It is not part of it. */

type Block = Extract<AppBlock, { type: "button" }>;

function Page() {
  const [block, setBlock] = useState({
    ...{ id: "button000000", x: 0, y: 0, w: 4, h: 1 },
    ...{ type: "button", label: "Bestellen", ruleId: "r" },
  } as Block);
  return (
    <main className="flex w-60 flex-col gap-4 p-4">
      <BlockColorSettings
        block={block}
        recent={["#102a6b", "#f2c14e"]}
        onChange={(change) => setBlock((one) => change(one) as Block)}
      />
      <button
        type="button"
        data-shown
        style={block.color ? buttonStyle(block.color) : undefined}
      >
        {block.label}
      </button>
      <output>{block.color}</output>
    </main>
  );
}

createRoot(document.getElementById("root")!).render(
  <StrictMode>
    <Page />
  </StrictMode>,
);
