import type { ScanStatus } from "@/lib/files/shown";
import type { FileState } from "@/lib/files/states";
import { MAX_TITLES } from "../titles";

export type LoadFileStates = (ids: string[]) => Promise<FileState[]>;

/** Scan states of the files an open page shows, asked for again when files change. */
export class FileStates {
  private readonly known = new Map<string, ScanStatus>();
  private readonly watched = new Map<string, Set<() => void>>();
  private readonly waiting = new Set<string>();
  private round: Promise<void> | null = null;

  constructor(private readonly load: LoadFileStates) {}

  readonly state = (id: string) => this.known.get(id);

  /** `listener` hears of every answer about the file. Returns how to stop. */
  watch(id: string, listener: () => void): () => void {
    const listeners = this.watched.get(id) ?? new Set();
    this.watched.set(id, listeners.add(listener));
    void this.ask([id]);
    return () => {
      listeners.delete(listener);
      if (listeners.size === 0) this.watched.delete(id);
    };
  }

  refresh(): Promise<void> {
    return this.ask([...this.watched.keys()]);
  }

  private ask(ids: string[]): Promise<void> {
    for (const id of ids) this.waiting.add(id);
    this.round ??= this.answer();
    return this.round;
  }

  private async answer() {
    await new Promise((resolve) => setTimeout(resolve, 50));
    const asked = [...this.waiting];
    this.waiting.clear();
    this.round = null;
    for (let from = 0; from < asked.length; from += MAX_TITLES) {
      const part = asked.slice(from, from + MAX_TITLES);
      // Without an answer it stays as it was until the next change.
      const found = await this.load(part).catch(() => null);
      if (!found) continue;
      for (const id of part) this.known.delete(id);
      for (const { id, state } of found) this.known.set(id, state);
      for (const id of part) this.watched.get(id)?.forEach((it) => it());
    }
  }
}
