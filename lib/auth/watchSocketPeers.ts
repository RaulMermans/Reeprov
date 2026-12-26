/** Node half of socketPeer.ts, on its own so that the edge bundle never sees Node modules. */

import { randomUUID } from "node:crypto";
import { subscribe } from "node:diagnostics_channel";
import type { IncomingMessage } from "node:http";
import { SOCKET_PEER_HEADER, hasSocketPeerReader, setSocketPeerReader } from "./socketPeer";

/** Called once per server process, by instrumentation.ts. */
export function watchSocketPeers(): void {
  if (hasSocketPeerReader()) return;
  const mark = `${randomUUID()} `;
  subscribe("http.server.request.start", (message) => {
    const { request } = message as { request: IncomingMessage };
    request.headers[SOCKET_PEER_HEADER] = mark + (request.socket.remoteAddress ?? "");
  });
  setSocketPeerReader((request) => {
    const value = request.headers.get(SOCKET_PEER_HEADER);
    return value?.startsWith(mark) ? value.slice(mark.length) || null : null;
  });
}
