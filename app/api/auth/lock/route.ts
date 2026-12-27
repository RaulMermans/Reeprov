import { NextResponse } from "next/server";
import { extractSessionToken, revokeSession, SESSION_COOKIE_NAME } from "@/lib/auth/session";

export async function POST(request: Request): Promise<NextResponse> {
  const token = extractSessionToken(request);
  // If the store fails, this server still refuses the session, but others would not. Say so.
  const revoked = await revokeSession(token).then(() => true, () => false);

  const response = revoked
    ? NextResponse.json({ ok: true, locked: true })
    : NextResponse.json({ ok: false, locked: true, message: "The session is locked here, but the lock could not be stored. Try again." }, { status: 503 });

  response.cookies.set({
    name: SESSION_COOKIE_NAME,
    value: "",
    httpOnly: true,
    sameSite: "lax",
    path: "/",
    maxAge: 0,
  });

  return response;
}
