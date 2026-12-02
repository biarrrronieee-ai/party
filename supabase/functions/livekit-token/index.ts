import { AccessToken } from "npm:livekit-server-sdk@2";
import { createAdminClient, getAuthenticatedUser } from "../_shared/auth.ts";
import { corsHeaders, jsonResponse } from "../_shared/cors.ts";

Deno.serve(async (request: Request) => {
  if (request.method === "OPTIONS") return new Response("ok", { headers: corsHeaders });
  if (request.method !== "POST") return jsonResponse({ error: "Method not allowed." }, 405);

  const user = await getAuthenticatedUser(request);
  if (!user) return jsonResponse({ error: "Sign in before starting a call." }, 401);

  let roomId: string;
  try {
    const body = await request.json();
    roomId = body.roomId;
    if (typeof roomId !== "string" || !/^[0-9a-f-]{36}$/i.test(roomId)) {
      return jsonResponse({ error: "Invalid room." }, 400);
    }
  } catch {
    return jsonResponse({ error: "Invalid request body." }, 400);
  }

  const admin = createAdminClient();
  const { data: membership, error } = await admin
    .from("room_members")
    .select("room_id")
    .eq("room_id", roomId)
    .eq("user_id", user.id)
    .maybeSingle();
  if (error) return jsonResponse({ error: "Could not verify room membership." }, 500);
  if (!membership) return jsonResponse({ error: "Join this room before starting a call." }, 403);

  const apiKey = Deno.env.get("LIVEKIT_API_KEY");
  const apiSecret = Deno.env.get("LIVEKIT_API_SECRET");
  if (!apiKey || !apiSecret) return jsonResponse({ error: "LiveKit is not configured yet." }, 503);

  const accessToken = new AccessToken(apiKey, apiSecret, {
    identity: user.id,
    name: user.user_metadata.display_name ?? user.email ?? "Gather guest",
    ttl: "1h",
  });
  accessToken.addGrant({
    roomJoin: true,
    room: roomId,
    canPublish: true,
    canSubscribe: true,
    canPublishData: true,
  });

  return jsonResponse({ token: await accessToken.toJwt() });
});
