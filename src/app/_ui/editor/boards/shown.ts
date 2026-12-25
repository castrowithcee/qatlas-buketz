/** The boards that an open page shows. Whoever shows one hears when boards may look different or be hidden by now. */
export class ShownBoards {
  private readonly watched = new Map<string, Set<() => void>>();

  readonly has = (id: string) => this.watched.has(id.toLowerCase());

  /** Returns how to stop. */
  watch(id: string, listener: () => void): () => void {
    const key = id.toLowerCase();
    const listeners = this.watched.get(key) ?? new Set();
    this.watched.set(key, listeners.add(listener));
    return () => {
      listeners.delete(listener);
      if (listeners.size === 0) this.watched.delete(key);
    };
  }

  changed(): void {
    for (const listeners of this.watched.values()) {
      for (const listener of listeners) listener();
    }
  }
}
