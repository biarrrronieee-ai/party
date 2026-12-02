import { createAdminClient, getAuthenticatedUser } from "../_shared/auth.ts";
import { corsHeaders, jsonResponse } from "../_shared/cors.ts";

Deno.serve(async (request: Request) => {
  if (request.method === "OPTIONS") return new Response("ok", { headers: corsHeaders });
  if (request.method !== "POST") return jsonResponse({ error: "Method not allowed." }, 405);

  const user = await getAuthenticatedUser(request);
  if (!user) return jsonResponse({ error: "Sign in to join a room." }, 401);

  let roomId: string;
  let inviteToken: string | null;
  try {
    const body = await request.json();
    roomId = body.roomId;
    inviteToken = typeof body.inviteToken === "string" ? body.inviteToken : null;
    if (typeof roomId !== "string" || !/^[0-9a-f-]{36}$/i.test(roomId)) {
      return jsonResponse({ error: "That room link is invalid." }, 400);
    }
  } catch {
    return jsonResponse({ error: "Invalid request body." }, 400);
  }

  const admin = createAdminClient();
  const { data: room, error: roomError } = await admin
    .from("rooms")
    .select("id, title, video_url, is_private, host_id")
    .eq("id", roomId)
    .maybeSingle();
  if (roomError) return jsonResponse({ error: "Could not load this room." }, 500);
  if (!room) return jsonResponse({ error: "This room no longer exists." }, 404);

  if (room.is_private && room.host_id !== user.id) {
    if (!inviteToken) return jsonResponse({ error: "This room needs an invite link." }, 403);
    const { data: invite, error: inviteError } = await admin
      .from("room_invites")
      .select("id")
      .eq("room_id", roomId)
      .eq("token", inviteToken)
      .maybeSingle();
    if (inviteError) return jsonResponse({ error: "Could not verify the invite." }, 500);
    if (!invite) return jsonResponse({ error: "That invite link is invalid or has been revoked." }, 403);
  }

  const { error: memberError } = await admin
    .from("room_members")
    .upsert({ room_id: roomId, user_id: user.id, role: room.host_id === user.id ? "host" : "guest" }, {
      onConflict: "room_id,user_id",
      ignoreDuplicates: true,
    });
  if (memberError) return jsonResponse({ error: "Could not join this room." }, 500);

  return jsonResponse({ room });
});
