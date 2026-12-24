"use client";

import { useRouter } from "next/navigation";
import {
  useEffect,
  useOptimistic,
  useRef,
  useState,
  useTransition,
} from "react";
import { searchQuery, type SearchState } from "./address";

/** Letters typed closer together than this make one search. */
export const TYPING_MS = 250;

/**
 * Keeps what a person searches for in the address, from which the server renders the hits. Each
 * change replaces the address and with it a search still under way, so its answer never shows.
 */
export function useSearchAddress(path: string, loaded: SearchState) {
  const router = useRouter();
  const [searching, start] = useTransition();
  // Ahead of the server while it searches, so that the next choice builds on the last one.
  const [state, setState] = useOptimistic(loaded);
  const [text, setText] = useState(loaded.text);
  const timer = useRef<ReturnType<typeof setTimeout>>(undefined);
  useEffect(() => () => clearTimeout(timer.current), []);

  // Hits for something typed before leave the field alone, as the person has typed on. Any other
  // address, such as after going back, sets it.
  const [sent, setSent] = useState<string[]>([]);
  const [shown, setShown] = useState(loaded.text);
  if (shown !== loaded.text) {
    setShown(loaded.text);
    const at = sent.indexOf(loaded.text);
    setSent(at < 0 ? [] : sent.slice(at + 1));
    if (at < 0) setText(loaded.text);
  }

  function change(next: Partial<SearchState>) {
    clearTimeout(timer.current);
    const wanted = { ...state, text: text.trim(), ...next };
    const query = searchQuery(wanted);
    if (query === searchQuery(state)) return;
    setSent((before) => [...before, wanted.text]);
    start(() => {
      setState(wanted);
      router.replace(path + query, { scroll: false });
    });
    window.scrollTo(0, 0);
  }

  return {
    /** What was chosen last, also while the server still searches. */
    state,
    text,
    /** Whether the hits are those for what the field says. */
    settled: !searching && text.trim() === loaded.text,
    searching,
    change,
    type(value: string) {
      setText(value);
      clearTimeout(timer.current);
      timer.current = setTimeout(
        () => change({ text: value.trim() }),
        TYPING_MS,
      );
    },
    /** Sets the text and searches at once. */
    put(value: string) {
      setText(value);
      change({ text: value.trim() });
    },
  };
}
