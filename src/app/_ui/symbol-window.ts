import { createContext, useContext } from "react";
import type { SymbolTarget } from "@/lib/symbols/rules";

/** What the window for a symbol is opened for. */
export type SymbolSubject = SymbolTarget & {
  name: string;
  /** Of a page: where it lies, whose trees show it. */
  placeId?: string;
};

export const SymbolWindow = createContext<(subject: SymbolSubject) => void>(
  () => {},
);
/** Opens the window. It lies in the frame, because rows and menus come and go. */
export const useSymbolWindow = () => useContext(SymbolWindow);

/** For the menu of whatever has a symbol, offered to who may rename it. */
export const SYMBOL = {
  id: "symbol",
  label: "Symbol ändern",
  icon: "shapes",
} as const;
