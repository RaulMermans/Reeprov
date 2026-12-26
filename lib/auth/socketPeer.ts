/**
 * The network address a request really came from.
 *
 * Route handlers see headers only, and a caller controls every header. Node
 * reports each request's socket on a diagnostics channel before any handler
 * runs. watchSocketPeers.ts writes the peer address into a request header
 * there, under a secret that is new for every process, so a header sent by a
 * caller never counts.
 *
 * Without a reader (the hook did not run) the peer is unknown, and unknown is
 * never local.
 */

export const SOCKET_PEER_HEADER = "x-reeprov-socket-peer";

type PeerReader = (request: Request) => string | null;

// On globalThis: Next.js bundles instrumentation and routes separately.
const READER = Symbol.for("reeprov.socketPeer");
const scope = globalThis as { [READER]?: PeerReader };

/** The peer address of a request, or null when it cannot be established. */
export function socketPeer(request: Request): string | null {
  return scope[READER]?.(request) ?? null;
}

export function hasSocketPeerReader(): boolean {
  return scope[READER] !== undefined;
}

/** Tests replace the reader, because they call route handlers without a socket. */
export function setSocketPeerReader(reader: PeerReader | undefined): void {
  scope[READER] = reader;
}
