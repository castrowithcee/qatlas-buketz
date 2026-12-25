import { errorFields, log } from "@/lib/log";
import type { LiveAccess } from "@/lib/pages";
import { COLLAB_CLOSE } from "@/lib/pages/collab-protocol";
import type { Address, OpenConnection } from "./documents";
import type { Guest, GuestLiveAccess } from "./guests";
import type { Peer } from "./peer";
import { tellProtection } from "./presence";

/** Connections per query. One query runs at a time, however many have to be asked about. */
const AT_ONCE = 250;
const TICK_MS = 1_000;
/** Shows that the database answers, also when nobody has to be asked about. */
const ASK_MS = 5_000;
/** Every connection is asked about this often. Less than 30 seconds, by which it has to have ended. */
const ROUND_MS = 25_000;
const SILENCE_MS = 30_000;

/**
 * Everybody who is let in, and whether that still holds. The database tells whose access may have
 * changed. Until it has answered what is left of it, nothing reaches them.
 */
export class AccessWatch {
  private readonly peers = new Set<Peer>();
  /** Not in there while it is asked about, so a change meanwhile puts it back. */
  private readonly due = new Set<Peer>();
  private isAsking = false;
  private hasFailed = false;
  private askedAt = 0;
  /** When the last question was asked that got an answer. */
  private answeredAt = Date.now();
  private roundAt = Date.now();
  private readonly timer = setInterval(() => this.tick(), TICK_MS);

  constructor(
    private readonly check: (
      connections: OpenConnection[],
    ) => Promise<(LiveAccess | GuestLiveAccess)[]>,
    /** Told after what a connection may do was applied to it and it goes on. */
    private readonly onApplied: (peer: Peer) => void,
  ) {}

  /** Of accounts, for one document or all. */
  countMembers(of?: Address): number {
    let count = 0;
    for (const { guest, address } of this.peers) {
      if (!guest && (!of || address.name === of.name)) count++;
    }
    return count;
  }
  /** One for each connection. */
  guests(): Guest[] {
    return [...this.peers].flatMap(({ guest }) => guest ?? []);
  }
  forEach(work: (peer: Peer) => void): void {
    this.peers.forEach(work);
  }

  /** Asks at once: what let it in may have ended before it was in here. */
  add(peer: Peer): void {
    this.peers.add(peer);
    this.suspect(peer);
  }

  delete(peer: Peer): void {
    this.peers.delete(peer);
    this.due.delete(peer);
  }

  /** The access of an account, of a guest or in a workspace may have changed, or without an ID any. */
  changed(id?: string): void {
    for (const peer of this.peers) {
      if (
        id === undefined ||
        id === peer.who ||
        id === (peer.workspaceId ?? id)
      ) {
        this.suspect(peer);
      }
    }
  }

  stop(): void {
    clearInterval(this.timer);
    this.peers.clear();
    this.due.clear();
  }

  private suspect(peer: Peer) {
    peer.hold();
    this.due.add(peer);
    void this.ask();
  }

  private tick() {
    const now = Date.now();
    if (now - this.answeredAt >= SILENCE_MS && this.peers.size > 0) {
      log("warn", "database silent, connections ended", {
        count: this.peers.size,
      });
      for (const peer of [...this.peers]) peer.end(COLLAB_CLOSE.later);
    }
    if (now - this.roundAt >= ROUND_MS) {
      this.roundAt = now;
      for (const peer of this.peers) this.due.add(peer);
    }
    if (this.due.size > 0 || now - this.askedAt >= ASK_MS) void this.ask();
  }

  private async ask() {
    if (this.isAsking) return;
    this.isAsking = true;
    try {
      do {
        // Together with everything else that is told in the same moment.
        await new Promise((resolve) => setImmediate(resolve));
        const peers = [...this.due].slice(0, AT_ONCE);
        for (const peer of peers) this.due.delete(peer);
        if (!(await this.askAbout(peers))) return;
      } while (this.due.size > 0);
    } finally {
      this.isAsking = false;
    }
  }

  /** False when there was no answer. The next tick asks again. */
  private async askAbout(peers: Peer[]): Promise<boolean> {
    const askedAt = Date.now();
    this.askedAt = askedAt;
    let answers: (LiveAccess | GuestLiveAccess)[];
    try {
      answers = await this.check(peers.map((peer) => peer.asOpen));
    } catch (error) {
      if (!this.hasFailed) {
        log("error", "access not checked", errorFields(error));
      }
      this.hasFailed = true;
      for (const peer of peers) if (this.peers.has(peer)) this.due.add(peer);
      return false;
    }
    this.hasFailed = false;
    this.answeredAt = askedAt;
    peers.forEach((peer, n) => this.apply(peer, answers[n]!));
    return true;
  }

  private apply(peer: Peer, access: LiveAccess | GuestLiveAccess) {
    if (!access.isSignedIn) return peer.end(COLLAB_CLOSE.unauthenticated);
    if (!access.canView) {
      return peer.end(
        peer.guest ? COLLAB_CLOSE.guestEnded : COLLAB_CLOSE.notFound,
      );
    }
    if ("endsAt" in access) peer.endAt(access.endsAt);
    peer.workspaceId = access.workspaceId!;
    // In front of the right that changes with it, so that the browser knows why.
    const wasTold =
      "protection" in access &&
      !!access.protection &&
      tellProtection(peer, access.protection);
    // Somebody may have lost the right while the page was locked.
    peer.setCanEdit(access.canEdit, wasTold);
    peer.canSeeHistory = access.canSeeHistory;
    // Told of another change meanwhile, which this answer may not know.
    if (this.due.has(peer)) return;
    peer.release();
    this.onApplied(peer);
  }
}
