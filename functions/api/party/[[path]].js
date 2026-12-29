function generateRoomCode() {
  const alphabet = "ABCDEFGHJKLMNPQRSTUVWXYZ23456789";
  const bytes = new Uint8Array(6);
  crypto.getRandomValues(bytes);
  let out = "";
  for (let i = 0; i < 6; i++) {
    out += alphabet[bytes[i] % alphabet.length];
  }
  return out;
}

export async function onRequest(context) {
  const { request, env, params } = context;
  const segments = Array.isArray(params.path)
    ? params.path
    : params.path
      ? [params.path]
      : [];
  const head = (segments[0] || "").trim();

  if (request.method === "POST" && head.toLowerCase() === "create") {
    return new Response(JSON.stringify({ roomId: generateRoomCode() }), {
      headers: { "Content-Type": "application/json" },
    });
  }

  if (!env.PARTY_ROOM) {
    return new Response(
      JSON.stringify({
        error: "PARTY_ROOM Durable Object binding is not configured. Deploy party-worker first.",
      }),
      { status: 503, headers: { "Content-Type": "application/json" } }
    );
  }

  const roomId = head.toUpperCase().replace(/[^A-Z0-9]/g, "").slice(0, 12);
  if (!roomId || roomId.length < 4) {
    return new Response(JSON.stringify({ error: "Invalid room code" }), {
      status: 400,
      headers: { "Content-Type": "application/json" },
    });
  }

  const stub = env.PARTY_ROOM.get(env.PARTY_ROOM.idFromName(roomId));
  const forwardUrl = new URL(request.url);
  forwardUrl.searchParams.set("roomId", roomId);
  return stub.fetch(new Request(forwardUrl.toString(), request));
}
