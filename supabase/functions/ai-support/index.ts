import { createAdminClient, getAuthenticatedUser } from "../_shared/auth.ts";
import { corsHeaders, jsonResponse } from "../_shared/cors.ts";

const supportPrompt = `You are Gather's AI customer-support assistant. Be warm, clear, and concise.
Help with account access, creating/joining rooms, invite links, chat, video embeds, privacy, and call setup.
Never claim you changed an account, watched a video, or contacted a human. Do not request passwords, API keys, or payment details.
Explain that many streaming services block embedding and that users must have permission to watch/share media.
For billing, account-security issues, or anything you cannot verify, say that a human support route is not yet connected and give safe next steps.`;

Deno.serve(async (request: Request) => {
  if (request.method === "OPTIONS") return new Response("ok", { headers: corsHeaders });
  if (request.method !== "POST") return jsonResponse({ error: "Method not allowed." }, 405);

  const user = await getAuthenticatedUser(request);
  if (!user) return jsonResponse({ error: "Sign in to contact support." }, 401);

  let conversationId: string;
  let message: string;
  try {
    const body = await request.json();
    conversationId = body.conversationId;
    message = typeof body.message === "string" ? body.message.trim() : "";
    if (typeof conversationId !== "string" || !/^[0-9a-f-]{36}$/i.test(conversationId)) {
      return jsonResponse({ error: "Invalid support conversation." }, 400);
    }
    if (!message || message.length > 2000) {
      return jsonResponse({ error: "Message must be between 1 and 2000 characters." }, 400);
    }
  } catch {
    return jsonResponse({ error: "Invalid request body." }, 400);
  }

  const apiKey = Deno.env.get("OPENAI_API_KEY");
  if (!apiKey) return jsonResponse({ error: "AI support is not configured yet." }, 503);

  const admin = createAdminClient();
  const { data: conversation, error: conversationError } = await admin
    .from("support_conversations")
    .select("id")
    .eq("id", conversationId)
    .eq("user_id", user.id)
    .maybeSingle();
  if (conversationError) return jsonResponse({ error: "Could not load this support chat." }, 500);
  if (!conversation) return jsonResponse({ error: "Support conversation not found." }, 404);

  const { error: insertError } = await admin.from("support_messages").insert({
    conversation_id: conversationId,
    user_id: user.id,
    role: "user",
    body: message,
  });
  if (insertError) return jsonResponse({ error: "Could not save your message." }, 500);

  const { data: history, error: historyError } = await admin
    .from("support_messages")
    .select("role, body")
    .eq("conversation_id", conversationId)
    .order("created_at", { ascending: false })
    .limit(12);
  if (historyError) return jsonResponse({ error: "Could not load support history." }, 500);

  let aiResponse: Response;
  try {
    aiResponse = await fetch("https://api.openai.com/v1/chat/completions", {
      method: "POST",
      headers: { Authorization: `Bearer ${apiKey}`, "Content-Type": "application/json" },
      body: JSON.stringify({
        model: "gpt-4o-mini",
        messages: [
          { role: "system", content: supportPrompt },
          ...(history ?? []).reverse().map((entry) => ({ role: entry.role, content: entry.body })),
        ],
        max_tokens: 500,
      }),
    });
  } catch {
    return jsonResponse({ error: "The AI support service could not be reached. Please try again." }, 502);
  }

  if (!aiResponse.ok) {
    console.error("OpenAI support request failed:", aiResponse.status);
    return jsonResponse({ error: "AI support is temporarily unavailable. Please try again." }, 502);
  }
  const completion = await aiResponse.json();
  const answer = completion.choices?.[0]?.message?.content?.trim();
  if (typeof answer !== "string" || !answer) {
    return jsonResponse({ error: "AI support returned an empty answer. Please try again." }, 502);
  }

  const { error: answerError } = await admin.from("support_messages").insert({
    conversation_id: conversationId,
    user_id: user.id,
    role: "assistant",
    body: answer,
  });
  if (answerError) return jsonResponse({ error: "Could not save the support reply." }, 500);

  return jsonResponse({ answer });
});
