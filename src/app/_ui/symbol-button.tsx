"use client";

import { Button } from "./button";
import { SymbolTile, type ObjectSymbol } from "./symbol";
import { useSymbolWindow, type SymbolSubject } from "./symbol-window";
import { useScript } from "./use-script";

const BOX =
  "flex min-h-0 min-w-0 items-center justify-center pointer-coarse:-mx-2 pointer-coarse:size-[44px]";

/** The tile in the head of a place. For who may change it, it leads there at once. */
export function SymbolButton({
  canChange,
  symbol,
  ...subject
}: SymbolSubject & {
  canChange: boolean;
  /** Of a page or board, which the frame does not know. */
  symbol?: ObjectSymbol | null;
}) {
  const open = useSymbolWindow();
  const { kind, id, name } = subject;
  const script = useScript();
  const tile = <SymbolTile kind={kind} id={id} name={name} symbol={symbol} />;
  if (!canChange) return tile;
  // Nothing moves when the button appears.
  if (!script) return <span className={BOX}>{tile}</span>;
  return (
    <button
      type="button"
      aria-label={`Symbol von „${name}“ ändern`}
      data-tip="Symbol ändern"
      aria-haspopup="dialog"
      onClick={() => open(subject)}
      className={`rounded-control hover:brightness-95 ${BOX}`}
    >
      {tile}
    </button>
  );
}

/** In the settings: what stands beside the name, and the way to change it. */
export function SymbolSetting(subject: SymbolSubject) {
  const open = useSymbolWindow();
  const { kind, id, name } = subject;
  return (
    <span className="flex items-center gap-3">
      <SymbolTile kind={kind} id={id} name={name} size="list" />
      {useScript() && (
        <Button aria-haspopup="dialog" onClick={() => open(subject)}>
          Symbol ändern
        </Button>
      )}
    </span>
  );
}
