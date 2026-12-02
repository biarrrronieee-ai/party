import { createClient } from "@supabase/supabase-js";
import { Room, RoomEvent, Track } from "livekit-client";

const config = {
  supabaseUrl: import.meta.env.VITE_SUPABASE_URL,
  supabaseKey: import.meta.env.VITE_SUPABASE_ANON_KEY,
  livekitUrl: import.meta.env.VITE_LIVEKIT_URL,
};
const configured = Boolean(config.supabaseUrl && config.supabaseKey);
const supabase = configured ? createClient(config.supabaseUrl, config.supabaseKey) : null;
const dialog = document.querySelector("#room-dialog");
const dialogContent = document.querySelector("#dialog-content");
const toast = document.querySelector("#toast");
const state = {
  user: null,
  view: "discover",
  rooms: [],
  savedIds: new Set(),
  room: null,
  inviteToken: null,
  chatChannel: null,
  call: null,
  supportConversationId: null,
  seenMessages: new Set(),
  syncingMedia: false,
  processingInvite: null,
};
let toastTimer;

function showToast(message) {
  toast.textContent = message;
  toast.classList.add("visible");
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => toast.classList.remove("visible"), 3200);
}

function openDialog(content, extraClass = "") {
  dialogContent.innerHTML = content;
  dialog.className = `app-dialog ${extraClass}`.trim();
  if (!dialog.open) dialog.showModal();
}

function escapeHtml(value = "") {
  return String(value).replace(/[&<>"']/g, (char) => ({
    "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;",
  })[char]);
}

function requireConfiguration() {
  if (!configured) {
    showToast("Connect your Supabase URL and publishable key to enable accounts and rooms.");
    return false;
  }
  return true;
}

function requireUser() {
  if (!requireConfiguration()) return false;
  if (!state.user) {
    showAuthDialog();
    return false;
  }
  return true;
}

function showAuthDialog(mode = "signin") {
  const signup = mode === "signup";
  openDialog(`
    <h2>${signup ? "Come on in ✨" : "Welcome back"}</h2>
    <p class="dialog-lead">${signup ? "Create your Gather account to make rooms and invite your people." : "Sign in to find your people and join a movie night."}</p>
    <form id="auth-form">
      ${signup ? `<label class="dialog-label" for="auth-name">Your name</label><input class="dialog-input" id="auth-name" name="displayName" maxlength="40" autocomplete="name" placeholder="How should we call you?" required />` : ""}
      <label class="dialog-label" for="auth-email">Email</label>
      <input class="dialog-input" id="auth-email" name="email" type="email" autocomplete="email" required placeholder="you@example.com" />
      <label class="dialog-label" for="auth-password">Password</label>
      <input class="dialog-input" id="auth-password" name="password" type="password" autocomplete="${signup ? "new-password" : "current-password"}" minlength="8" required placeholder="At least 8 characters" />
      <button class="button button-primary dialog-submit" type="submit">${signup ? "Create account" : "Sign in"} <span>→</span></button>
    </form>
    <button class="dialog-secondary" id="auth-switch">${signup ? "Already have an account? Sign in" : "New to Gather? Create an account"}</button>
    <p class="dialog-hint" id="auth-status" role="status"></p>
  `);
  document.querySelector("#auth-switch").addEventListener("click", () => showAuthDialog(signup ? "signin" : "signup"));
  document.querySelector("#auth-form").addEventListener("submit", async (event) => {
    event.preventDefault();
    const form = new FormData(event.currentTarget);
    const button = event.currentTarget.querySelector("button[type=submit]");
    const status = document.querySelector("#auth-status");
    button.disabled = true;
    status.textContent = "One moment…";
    const email = String(form.get("email")).trim();
    const password = String(form.get("password"));
    const result = signup
      ? await supabase.auth.signUp({
        email,
        password,
        options: {
          data: { display_name: String(form.get("displayName")).trim() },
          emailRedirectTo: location.href,
        },
      })
      : await supabase.auth.signInWithPassword({ email, password });
    button.disabled = false;
    if (result.error) {
      status.textContent = result.error.message;
      return;
    }
    if (signup && !result.data.session) {
      status.textContent = "Check your email to confirm your account, then sign in.";
      return;
    }
    dialog.close();
    await refreshSession();
  });
}

async function refreshSession() {
  if (!configured) return;
  const { data: { session }, error } = await supabase.auth.getSession();
  if (error) {
    showToast(`Could not restore your session: ${error.message}`);
    return;
  }
  state.user = session?.user ?? null;
  renderAccountControls();
  await loadRooms(state.view);
  if (state.user) await openInviteFromUrl();
}

function renderAccountControls() {
  const authButton = document.querySelector("#auth-open");
  const profileButton = document.querySelector("#profile-open");
  authButton.hidden = Boolean(state.user);
  profileButton.hidden = !state.user;
  if (state.user) {
    const displayName = state.user.user_metadata?.display_name || state.user.email || "You";
    profileButton.textContent = displayName.slice(0, 1).toUpperCase();
    profileButton.title = displayName;
    document.querySelector(".profile-copy strong").textContent = displayName;
    document.querySelector(".profile-copy small").textContent = state.user.email || "Gather member";
  } else {
    document.querySelector(".profile-copy strong").textContent = "You";
    document.querySelector(".profile-copy small").textContent = "Sign in to your account";
  }
}

function showProfileDialog() {
  if (!requireUser()) return;
  const currentName = state.user.user_metadata?.display_name || "";
  openDialog(`
    <h2>Your Gather account</h2>
    <p class="dialog-lead">${escapeHtml(state.user.email)}</p>
    <form id="profile-form">
      <label class="dialog-label" for="profile-name">Display name</label>
      <input class="dialog-input" id="profile-name" name="displayName" maxlength="40" value="${escapeHtml(currentName)}" required />
      <button class="button button-primary dialog-submit" type="submit">Save profile</button>
    </form>
    <button class="dialog-secondary" id="signout-button">Sign out</button>
  `);
  document.querySelector("#profile-form").addEventListener("submit", async (event) => {
    event.preventDefault();
    const displayName = new FormData(event.currentTarget).get("displayName").toString().trim();
    const { error } = await supabase.auth.updateUser({ data: { display_name: displayName } });
    if (error) return showToast(`Profile update failed: ${error.message}`);
    const { error: profileError } = await supabase.from("profiles").update({ display_name: displayName }).eq("id", state.user.id);
    if (profileError) return showToast(`Your account name changed, but the profile didn't save: ${profileError.message}`);
    await refreshSession();
    dialog.close();
    showToast("Your profile is updated.");
  });
  document.querySelector("#signout-button").addEventListener("click", async () => {
    const { error } = await supabase.auth.signOut();
    if (error) return showToast(`Sign out failed: ${error.message}`);
    closeRoom();
    state.user = null;
    renderAccountControls();
    dialog.close();
    await loadRooms("discover");
  });
}

async function loadRooms(view) {
  state.view = view;
  if (!configured || !state.user) {
    renderRooms([]);
    return;
  }
  let roomIds = null;
  if (view === "your-rooms") {
    const { data, error } = await supabase.from("room_members").select("room_id").eq("user_id", state.user.id);
    if (error) return showToast(`Couldn't load your rooms: ${error.message}`);
    roomIds = data.map((item) => item.room_id);
    if (!roomIds.length) return renderRooms([]);
  } else if (view === "saved") {
    const { data, error } = await supabase.from("saved_rooms").select("room_id").eq("user_id", state.user.id);
    if (error) return showToast(`Couldn't load saved rooms: ${error.message}`);
    roomIds = data.map((item) => item.room_id);
    state.savedIds = new Set(roomIds);
    if (!roomIds.length) return renderRooms([]);
  }
  let query = supabase.from("rooms")
    .select("id,title,video_url,is_private,host_id,created_at,profiles!rooms_host_id_fkey(display_name)")
    .order("created_at", { ascending: false })
    .limit(30);
  if (view === "discover") query = query.eq("is_private", false);
  if (roomIds) query = query.in("id", roomIds);
  const { data, error } = await query;
  if (error) {
    renderRooms([]);
    return showToast(`Couldn't load rooms: ${error.message}`);
  }
  state.rooms = data || [];
  if (view !== "saved") {
    const { data: saved } = await supabase.from("saved_rooms").select("room_id").eq("user_id", state.user.id);
    state.savedIds = new Set((saved || []).map((item) => item.room_id));
  }
  renderRooms(state.rooms);
}

function renderRooms(rooms) {
  const grid = document.querySelector("#room-grid");
  const empty = document.querySelector("#empty-rooms");
  const view = state.view;
  const title = view === "your-rooms" ? "Your rooms, your people" : view === "saved" ? "Saved for a cozy night" : "Rooms worth dropping into";
  const subtitle = view === "your-rooms"
    ? "Your hosted and recently joined rooms."
    : view === "saved" ? "Keep your favorite rooms close for later." : "Find your people and settle in.";
  document.querySelector("#breadcrumb-current").textContent = view === "your-rooms" ? "Your rooms" : view === "saved" ? "Saved" : "Discover";
  document.querySelector("#page-title").innerHTML = `${escapeHtml(title)}<span class="title-wave">✷</span>`;
  document.querySelector("#page-subtitle").textContent = subtitle;
  grid.innerHTML = rooms.map((room, index) => {
    const palette = ["poster-midnight", "poster-stargazers", "poster-littlethings"][index % 3];
    const host = room.profiles?.display_name || "Gather host";
    const locked = room.is_private ? "Invite-only" : "Public room";
    return `<article class="room-card" data-room-id="${escapeHtml(room.id)}">
      <div class="room-poster ${palette}">
        <span class="room-category">${room.is_private ? "PRIVATE ROOM" : "MOVIE NIGHT"}</span>
        <span class="poster-art poster-art-moon"><i></i><b></b></span>
        <span class="poster-title">${escapeHtml(room.title)}</span>
        <span class="poster-year">${escapeHtml(host.toUpperCase())}</span>
        <span class="room-live"><i></i> OPEN</span>
        <button class="save-room ${state.savedIds.has(room.id) ? "saved" : ""}" aria-label="${state.savedIds.has(room.id) ? "Unsave" : "Save"} ${escapeHtml(room.title)}">${state.savedIds.has(room.id) ? "♥" : "♡"}</button>
      </div>
      <div class="room-card-info">
        <div class="room-card-title"><h3>${escapeHtml(room.title)}</h3><span class="room-lock" title="${locked}">${room.is_private ? "🔒" : "↗"}</span></div>
        <p>Hosted by <strong>${escapeHtml(host)}</strong></p>
        <div class="room-card-footer">
          <div class="mini-avatars"><span class="avatar avatar-lavender">${escapeHtml(host.slice(0, 1).toUpperCase())}</span></div>
          <span class="people-count">${room.is_private ? "Invite-only" : "Open to join"}</span>
          <button class="join-button">Join room <span>→</span></button>
        </div>
      </div>
    </article>`;
  }).join("");
  empty.hidden = rooms.length > 0;
  if (!configured) {
    empty.querySelector("strong").textContent = "Connect Supabase to open Gather.";
    empty.querySelector("p").textContent = "Add the VITE_SUPABASE_URL and VITE_SUPABASE_ANON_KEY environment variables.";
  } else if (!state.user) {
    empty.querySelector("strong").textContent = "Sign in to find your people.";
    empty.querySelector("p").textContent = "Create an account to see rooms, join watch parties, and chat.";
  } else if (rooms.length === 0) {
    empty.querySelector("strong").textContent = view === "saved" ? "No saved rooms yet." : "Your next favorite room is waiting.";
    empty.querySelector("p").textContent = view === "saved" ? "Tap the heart on a room to save it." : "Create a room or invite friends to your next movie night.";
  }
}

function showCreateRoomDialog() {
  if (!requireUser()) return;
  openDialog(`
    <h2>Make it a movie night ✨</h2>
    <p class="dialog-lead">Create a room, add a video link you’re allowed to share, then invite your people.</p>
    <form id="create-room-form">
      <label class="dialog-label" for="room-name">Room name</label>
      <input class="dialog-input" id="room-name" name="roomName" maxlength="80" placeholder="Friday feel-good club" required />
      <label class="dialog-label" for="movie-link">Video or movie link <span style="color:#85838d;font-weight:400">(optional)</span></label>
      <input class="dialog-input" id="movie-link" name="movieLink" type="url" placeholder="https://…" />
      <span class="dialog-hint">Direct MP4/WebM files, YouTube, and Vimeo can play here. Other sites must permit embedding; DRM streaming services may not work in-room.</span>
      <label class="dialog-checkbox"><input type="checkbox" name="privateRoom" /> Make this room invite-only</label>
      <button class="button button-primary dialog-submit" type="submit">Create your room <span>→</span></button>
    </form>
  `);
  document.querySelector("#create-room-form").addEventListener("submit", async (event) => {
    event.preventDefault();
    const form = new FormData(event.currentTarget);
    const title = String(form.get("roomName")).trim();
    const rawUrl = String(form.get("movieLink") || "").trim();
    const videoUrl = rawUrl ? validateVideoUrl(rawUrl) : null;
    if (rawUrl && !videoUrl) return showToast("Please use a valid HTTPS video link.");
    const { data: room, error } = await supabase.from("rooms").insert({
      host_id: state.user.id,
      title,
      video_url: videoUrl,
      is_private: form.has("privateRoom"),
    }).select("id,title,video_url,is_private,host_id,profiles!rooms_host_id_fkey(display_name)").single();
    if (error) return showToast(`Couldn't create your room: ${error.message}`);
    const inviteToken = crypto.randomUUID();
    const { error: inviteError } = await supabase.from("room_invites").insert({
      room_id: room.id, token: inviteToken, created_by: state.user.id,
    });
    if (inviteError) {
      await supabase.from("rooms").delete().eq("id", room.id);
      return showToast(`Couldn't create the invite link: ${inviteError.message}`);
    }
    dialog.close();
    state.rooms.unshift(room);
    state.view = "your-rooms";
    state.inviteToken = inviteToken;
    await loadRooms("your-rooms");
    await enterRoom(room, inviteToken);
  });
}

function validateVideoUrl(value) {
  try {
    const url = new URL(value);
    if (url.protocol !== "https:") return null;
    return url.href;
  } catch {
    return null;
  }
}

function mediaMarkup(url) {
  if (!url) return `<div class="media-empty"><span>✦</span><strong>Pick something to watch</strong><small>Add a video link when you create your room.</small></div>`;
  const safeUrl = validateVideoUrl(url);
  if (!safeUrl) return `<div class="media-empty"><strong>This video link is not valid.</strong></div>`;
  const parsed = new URL(safeUrl);
  const directVideo = /\.(mp4|webm|ogv)(?:$|[?#])/i.test(parsed.href);
  if (directVideo) return `<video class="watch-video" id="watch-video" src="${escapeHtml(safeUrl)}" controls playsinline preload="metadata"></video>`;
  const youtubeId = getYouTubeId(parsed);
  if (youtubeId) {
    return `<iframe class="watch-embed" id="watch-embed" src="https://www.youtube-nocookie.com/embed/${encodeURIComponent(youtubeId)}?enablejsapi=1&playsinline=1&origin=${encodeURIComponent(location.origin)}" title="Shared YouTube video" allow="autoplay; encrypted-media; picture-in-picture; fullscreen" allowfullscreen></iframe>`;
  }
  const vimeoId = parsed.hostname === "vimeo.com" || parsed.hostname.endsWith(".vimeo.com")
    ? parsed.pathname.match(/\/(\d+)(?:\/|$)/)?.[1]
    : null;
  if (vimeoId) {
    return `<iframe class="watch-embed" id="watch-embed" src="https://player.vimeo.com/video/${encodeURIComponent(vimeoId)}?api=1&player_id=gather-player" title="Shared Vimeo video" allow="autoplay; fullscreen; picture-in-picture" allowfullscreen></iframe>`;
  }
  return `<div class="media-empty"><span>↗</span><strong>This platform may block embedded playback.</strong><small>Open the video in its own tab. DRM and login-protected services can't be played inside Gather.</small><a class="button button-light" href="${escapeHtml(safeUrl)}" target="_blank" rel="noopener noreferrer">Open video <span>↗</span></a></div>`;
}

function getYouTubeId(url) {
  if (url.hostname === "youtu.be") return url.pathname.split("/").filter(Boolean)[0] || null;
  if (!/(^|\.)youtube\.com$/.test(url.hostname)) return null;
  return url.searchParams.get("v")
    || url.pathname.match(/^\/(?:embed|shorts|live)\/([^/]+)/)?.[1]
    || null;
}

async function enterRoom(room, inviteToken = null) {
  if (!requireUser()) return;
  const result = await supabase.functions.invoke("join-room", {
    body: { roomId: room.id, inviteToken },
  });
  if (result.error || result.data?.error) {
    return showToast(result.data?.error || `Couldn't join the room: ${result.error?.message}`);
  }
  state.room = result.data.room;
  state.inviteToken = inviteToken;
  state.seenMessages.clear();
  const url = new URL(location.href);
  url.searchParams.set("room", room.id);
  if (inviteToken) url.searchParams.set("invite", inviteToken);
  else url.searchParams.delete("invite");
  history.replaceState(null, "", url);
  showRoomDialog(state.room);
  await loadChat(state.room.id);
}

function showRoomDialog(room) {
  openDialog(`
    <div class="room-dialog-banner"><span>${escapeHtml(room.title)}</span><button class="share-room-button" id="share-room">Invite friends ↗</button></div>
    <div class="watch-layout">
      <section class="watch-column">
        <div class="watch-frame" id="watch-frame">${mediaMarkup(room.video_url)}</div>
        <div class="call-area">
          <div class="participant-grid" id="participant-grid">
            <div class="participant-tile participant-self" data-participant="${escapeHtml(state.user.id)}"><span class="avatar avatar-coral">${escapeHtml((state.user.user_metadata?.display_name || state.user.email || "Y").slice(0, 1).toUpperCase())}</span><span>You</span></div>
          </div>
          <div class="room-controls">
            <button class="control-button" id="call-join">Join voice &amp; video</button>
            <button class="control-button" id="toggle-mic" disabled>🎙 Mic off</button>
            <button class="control-button" id="toggle-camera" disabled>📹 Cam off</button>
            <button class="control-button leave" id="leave-room">Leave</button>
          </div>
          <p class="media-sync-note" id="call-status">Your mic and camera stay off until you choose to join and enable them.</p>
        </div>
      </section>
      <section class="room-chat-panel">
        <div class="chat-heading"><strong>Room chat</strong><span>Be kind in here ✨</span></div>
        <div class="chat-preview" id="chat-messages" aria-live="polite"></div>
        <form class="chat-form" id="chat-form">
          <input class="dialog-input" id="chat-input" maxlength="2000" placeholder="Say something nice…" aria-label="Chat message" required />
          <button class="chat-send" type="submit">Send</button>
        </form>
      </section>
    </div>
  `, "room-active");
  document.querySelector("#share-room").addEventListener("click", shareRoom);
  document.querySelector("#chat-form").addEventListener("submit", sendChatMessage);
  document.querySelector("#call-join").addEventListener("click", joinCall);
  document.querySelector("#toggle-mic").addEventListener("click", toggleMicrophone);
  document.querySelector("#toggle-camera").addEventListener("click", toggleCamera);
  document.querySelector("#leave-room").addEventListener("click", () => {
    closeRoom();
    dialog.close();
  });
  connectChat(room.id);
  setupMediaSync(room.video_url);
}

async function shareRoom() {
  if (!state.room) return;
  let token = state.inviteToken;
  if (!token && state.room.is_private) {
    const { data, error } = await supabase.from("room_invites")
      .select("token").eq("room_id", state.room.id).limit(1).maybeSingle();
    if (error) return showToast(`Couldn't load the invite: ${error.message}`);
    token = data?.token;
    if (!token) return showToast("This private room has no invite link. Ask the host to create one.");
  }
  const url = new URL(location.origin + location.pathname);
  url.searchParams.set("room", state.room.id);
  if (token) url.searchParams.set("invite", token);
  try {
    await navigator.clipboard.writeText(url.toString());
    showToast("Invite link copied. Send it to your friends!");
  } catch {
    window.prompt("Copy this room invite link:", url.toString());
  }
}

async function openInviteFromUrl() {
  if (!configured || !state.user) return;
  const params = new URLSearchParams(location.search);
  const roomId = params.get("room");
  if (!roomId || state.room?.id === roomId || state.processingInvite === roomId) return;
  const inviteToken = params.get("invite");
  state.processingInvite = roomId;
  try {
    await enterRoom({ id: roomId }, inviteToken);
  } finally {
    state.processingInvite = null;
  }
}

function closeRoom() {
  if (state.chatChannel) {
    supabase.removeChannel(state.chatChannel);
    state.chatChannel = null;
  }
  if (state.call) {
    state.call.disconnect();
    state.call = null;
  }
  state.room = null;
  state.inviteToken = null;
  state.seenMessages.clear();
  const url = new URL(location.href);
  url.searchParams.delete("room");
  url.searchParams.delete("invite");
  history.replaceState(null, "", url);
}

async function loadChat(roomId) {
  const { data, error } = await supabase.from("messages")
    .select("id,user_id,body,created_at,profiles!messages_user_id_fkey(display_name)")
    .eq("room_id", roomId)
    .order("created_at", { ascending: true })
    .limit(60);
  if (error) return showToast(`Couldn't load room chat: ${error.message}`);
  for (const message of data || []) appendChatMessage(message);
}

function connectChat(roomId) {
  if (state.chatChannel) supabase.removeChannel(state.chatChannel);
  state.chatChannel = supabase.channel(`room:${roomId}`, { config: { broadcast: { self: false } } })
    .on("postgres_changes", {
      event: "INSERT",
      schema: "public",
      table: "messages",
      filter: `room_id=eq.${roomId}`,
    }, async (payload) => {
      const { data: profile } = await supabase.from("profiles").select("display_name").eq("id", payload.new.user_id).maybeSingle();
      appendChatMessage({ ...payload.new, profiles: profile });
    })
    .on("broadcast", { event: "media-control" }, ({ payload }) => applyMediaControl(payload))
    .subscribe((status) => {
      if (status === "CHANNEL_ERROR") showToast("Realtime chat disconnected. Check your Supabase Realtime settings.");
    });
}

function appendChatMessage(message) {
  if (state.seenMessages.has(message.id)) return;
  state.seenMessages.add(message.id);
  const messages = document.querySelector("#chat-messages");
  if (!messages) return;
  const line = document.createElement("div");
  line.className = "chat-line";
  const time = document.createElement("span");
  time.className = "chat-time";
  time.textContent = new Intl.DateTimeFormat([], { hour: "2-digit", minute: "2-digit" }).format(new Date(message.created_at));
  const name = document.createElement("strong");
  name.textContent = message.profiles?.display_name || (message.user_id === state.user.id ? "You" : "Gather guest");
  line.append(time, name, document.createTextNode(` ${message.body}`));
  messages.append(line);
  messages.scrollTop = messages.scrollHeight;
}

async function sendChatMessage(event) {
  event.preventDefault();
  const input = document.querySelector("#chat-input");
  const body = input.value.trim();
  if (!body || !state.room) return;
  input.disabled = true;
  const { error } = await supabase.from("messages").insert({
    room_id: state.room.id,
    user_id: state.user.id,
    body,
  });
  input.disabled = false;
  if (error) return showToast(`Message wasn't sent: ${error.message}`);
  input.value = "";
}

async function joinCall() {
  if (!state.room || !config.livekitUrl) {
    return showToast(config.livekitUrl ? "Join a room first." : "Set VITE_LIVEKIT_URL and configure your LiveKit keys.");
  }
  const button = document.querySelector("#call-join");
  const status = document.querySelector("#call-status");
  button.disabled = true;
  status.textContent = "Connecting to the room…";
  const { data, error } = await supabase.functions.invoke("livekit-token", { body: { roomId: state.room.id } });
  if (error || !data?.token) {
    button.disabled = false;
    status.textContent = data?.error || error?.message || "Could not join the call.";
    return;
  }
  try {
    const call = new Room({ adaptiveStream: true, dynacast: true });
    call.on(RoomEvent.TrackSubscribed, (track, publication, participant) => attachTrack(track, participant.identity));
    call.on(RoomEvent.TrackUnsubscribed, (track) => track.detach().forEach((element) => element.remove()));
    call.on(RoomEvent.ParticipantConnected, (participant) => addParticipant(participant.identity));
    call.on(RoomEvent.ParticipantDisconnected, (participant) => removeParticipant(participant.identity));
    call.on(RoomEvent.LocalTrackPublished, (publication) => {
      if (publication.track && publication.kind === Track.Kind.Video) attachTrack(publication.track, state.user.id);
    });
    call.on(RoomEvent.LocalTrackUnpublished, (publication) => {
      if (publication.track) publication.track.detach().forEach((element) => element.remove());
    });
    await call.connect(config.livekitUrl, data.token);
    state.call = call;
    for (const participant of call.remoteParticipants.values()) {
      addParticipant(participant.identity);
      for (const publication of participant.trackPublications.values()) {
        if (publication.track) attachTrack(publication.track, participant.identity);
      }
    }
    button.textContent = "Connected";
    document.querySelector("#toggle-mic").disabled = false;
    document.querySelector("#toggle-camera").disabled = false;
    status.textContent = "You're in the call. Mic and camera are still off until you turn them on.";
  } catch (error) {
    button.disabled = false;
    status.textContent = error.message || "Could not connect to LiveKit.";
  }
}

function addParticipant(identity) {
  const grid = document.querySelector("#participant-grid");
  if (!grid || grid.querySelector(`[data-participant="${CSS.escape(identity)}"]`)) return;
  const tile = document.createElement("div");
  tile.className = "participant-tile";
  tile.dataset.participant = identity;
  tile.innerHTML = `<span class="avatar avatar-lavender">${escapeHtml(identity.slice(0, 1).toUpperCase())}</span><span>${escapeHtml(identity.slice(0, 10))}</span>`;
  grid.append(tile);
}

function removeParticipant(identity) {
  document.querySelector(`[data-participant="${CSS.escape(identity)}"]`)?.remove();
}

function attachTrack(track, identity) {
  const container = document.querySelector(`[data-participant="${CSS.escape(identity)}"]`);
  if (!container) addParticipant(identity);
  const participant = document.querySelector(`[data-participant="${CSS.escape(identity)}"]`);
  const element = track.attach();
  if (track.kind === Track.Kind.Video) {
    element.className = "participant-video";
    participant.prepend(element);
  } else {
    element.autoplay = true;
    element.className = "participant-audio";
    participant.append(element);
  }
}

async function toggleMicrophone() {
  if (!state.call) return;
  const enabled = !state.call.localParticipant.isMicrophoneEnabled;
  try {
    await state.call.localParticipant.setMicrophoneEnabled(enabled);
    const button = document.querySelector("#toggle-mic");
    button.textContent = enabled ? "🎙 Mic on" : "🎙 Mic off";
    button.classList.toggle("on", enabled);
  } catch (error) {
    showToast(`Microphone unavailable: ${error.message}`);
  }
}

async function toggleCamera() {
  if (!state.call) return;
  const enabled = !state.call.localParticipant.isCameraEnabled;
  try {
    await state.call.localParticipant.setCameraEnabled(enabled);
    const button = document.querySelector("#toggle-camera");
    button.textContent = enabled ? "📹 Cam on" : "📹 Cam off";
    button.classList.toggle("on", enabled);
  } catch (error) {
    showToast(`Camera unavailable: ${error.message}`);
  }
}

function setupMediaSync(videoUrl) {
  const video = document.querySelector("#watch-video");
  if (!video || !state.chatChannel) return;
  const send = (action) => {
    if (state.syncingMedia) return;
    state.chatChannel.send({
      type: "broadcast",
      event: "media-control",
      payload: { action, currentTime: video.currentTime },
    });
  };
  video.addEventListener("play", () => send("play"));
  video.addEventListener("pause", () => send("pause"));
  video.addEventListener("seeked", () => send("seek"));
}

async function applyMediaControl(payload) {
  const video = document.querySelector("#watch-video");
  if (!video || !payload || !Number.isFinite(payload.currentTime)) return;
  state.syncingMedia = true;
  try {
    if (payload.action === "seek" || Math.abs(video.currentTime - payload.currentTime) > 2) {
      video.currentTime = payload.currentTime;
    }
    if (payload.action === "play" && video.paused) await video.play();
    if (payload.action === "pause" && !video.paused) video.pause();
  } catch (error) {
    showToast(`Playback sync needs a user gesture: ${error.message}`);
  } finally {
    setTimeout(() => { state.syncingMedia = false; }, 100);
  }
}

async function toggleSaved(roomId, button) {
  if (!requireUser()) return;
  if (state.savedIds.has(roomId)) {
    const { error } = await supabase.from("saved_rooms").delete().eq("room_id", roomId).eq("user_id", state.user.id);
    if (error) return showToast(`Couldn't remove saved room: ${error.message}`);
    state.savedIds.delete(roomId);
  } else {
    const { error } = await supabase.from("saved_rooms").insert({ room_id: roomId, user_id: state.user.id });
    if (error) return showToast(`Couldn't save room: ${error.message}`);
    state.savedIds.add(roomId);
  }
  button.classList.toggle("saved", state.savedIds.has(roomId));
  button.textContent = state.savedIds.has(roomId) ? "♥" : "♡";
  await loadRooms(state.view);
}

function showSupportDialog() {
  if (!requireUser()) return;
  if (state.supportConversationId) return renderSupportDialog();
  openDialog(`
    <h2>Ask Gather support ✦</h2>
    <p class="dialog-lead">Tell our AI helper what you need. Don't share passwords or private keys.</p>
    <button class="button button-primary dialog-submit" id="start-support">Start a support chat</button>
  `);
  document.querySelector("#start-support").addEventListener("click", async () => {
    const { data, error } = await supabase.from("support_conversations")
      .insert({ user_id: state.user.id }).select("id").single();
    if (error) return showToast(`Couldn't start support chat: ${error.message}`);
    state.supportConversationId = data.id;
    renderSupportDialog();
  });
}

function renderSupportDialog() {
  openDialog(`
    <h2>Gather support ✦</h2>
    <p class="dialog-lead">AI assistant · Please don't share passwords or secret keys.</p>
    <div class="chat-preview support-messages" id="support-messages">
      <div class="chat-line"><strong>Gather AI</strong> Hi! I can help with accounts, rooms, invites, and video links.</div>
    </div>
    <form class="chat-form" id="support-form">
      <input class="dialog-input" id="support-input" maxlength="2000" placeholder="How can I help?" required />
      <button class="chat-send" type="submit">Send</button>
    </form>
  `);
  loadSupportHistory();
  document.querySelector("#support-form").addEventListener("submit", sendSupportMessage);
}

async function loadSupportHistory() {
  const { data, error } = await supabase.from("support_messages")
    .select("id,role,body,created_at")
    .eq("conversation_id", state.supportConversationId)
    .order("created_at", { ascending: true });
  if (error) return showToast(`Couldn't load support history: ${error.message}`);
  const box = document.querySelector("#support-messages");
  if (!box) return;
  for (const message of data || []) appendSupportMessage(message.role, message.body, false);
}

function appendSupportMessage(role, body, scroll = true) {
  const box = document.querySelector("#support-messages");
  if (!box) return;
  const line = document.createElement("div");
  line.className = "chat-line";
  const name = document.createElement("strong");
  name.textContent = role === "assistant" ? "Gather AI" : "You";
  line.append(name, document.createTextNode(` ${body}`));
  box.append(line);
  if (scroll) box.scrollTop = box.scrollHeight;
}

async function sendSupportMessage(event) {
  event.preventDefault();
  const input = document.querySelector("#support-input");
  const button = event.currentTarget.querySelector("button");
  const message = input.value.trim();
  if (!message) return;
  input.disabled = true;
  button.disabled = true;
  appendSupportMessage("user", message);
  input.value = "";
  const { data, error } = await supabase.functions.invoke("ai-support", {
    body: { conversationId: state.supportConversationId, message },
  });
  input.disabled = false;
  button.disabled = false;
  input.focus();
  if (error || data?.error) {
    showToast(data?.error || `Support could not reply: ${error.message}`);
    return;
  }
  appendSupportMessage("assistant", data.answer);
}

function setView(view) {
  document.querySelectorAll(".nav-link").forEach((link) => {
    const active = link.dataset.view === view;
    link.classList.toggle("active", active);
    link.setAttribute("aria-current", active ? "page" : "false");
  });
  loadRooms(view);
}

document.querySelector("#auth-open").addEventListener("click", () => {
  if (!requireConfiguration()) return;
  showAuthDialog();
});
document.querySelector("#profile-open").addEventListener("click", showProfileDialog);
document.querySelector("#create-room").addEventListener("click", showCreateRoomDialog);
document.querySelector("#start-party").addEventListener("click", showCreateRoomDialog);
document.querySelector("#support-open").addEventListener("click", showSupportDialog);
document.querySelector("#invite-friend").addEventListener("click", () => {
  if (state.room) return shareRoom();
  showToast("Open one of your rooms to copy its invite link.");
});
document.querySelector(".notification-button").addEventListener("click", () => showToast("You're all caught up."));
document.querySelector("#see-all").addEventListener("click", () => setView("discover"));
document.querySelector("#community-guidelines").addEventListener("click", () => openDialog(`
  <h2>Our community promise ✿</h2>
  <p class="dialog-lead">Everyone deserves to feel welcome in the room.</p>
  <ul class="info-list">
    <li><span>♡</span><span>Be kind and treat other people with respect.</span></li>
    <li><span>♡</span><span>Camera and microphone are always opt-in.</span></li>
    <li><span>♡</span><span>Share only media you have permission to watch and share.</span></li>
    <li><span>♡</span><span>Report or leave if a room makes you uncomfortable.</span></li>
  </ul>
`));
document.querySelector("#how-it-works").addEventListener("click", () => openDialog(`
  <h2>Good nights are better together</h2>
  <p class="dialog-lead">Create or join a room, invite friends with its URL, and watch a video everyone can access.</p>
  <ul class="info-list">
    <li><span>01</span><span>Sign in and create a public or invite-only room.</span></li>
    <li><span>02</span><span>Share the room URL. Guests sign in before joining.</span></li>
    <li><span>03</span><span>Chat in real time, or join the optional voice/video call.</span></li>
  </ul>
`));
document.querySelectorAll(".nav-link").forEach((button) => {
  button.addEventListener("click", () => setView(button.dataset.view));
});
document.querySelector("#room-grid").addEventListener("click", async (event) => {
  const card = event.target.closest(".room-card");
  if (!card) return;
  const room = state.rooms.find((item) => item.id === card.dataset.roomId);
  if (!room) return;
  if (event.target.closest(".save-room")) return toggleSaved(room.id, event.target.closest(".save-room"));
  if (event.target.closest(".join-button")) return enterRoom(room, new URLSearchParams(location.search).get("invite"));
});
dialog.addEventListener("click", (event) => {
  if (event.target === dialog) {
    if (state.room) closeRoom();
    dialog.close();
  }
});
dialog.addEventListener("close", () => {
  if (state.room) closeRoom();
  dialog.classList.remove("room-active");
});

document.querySelectorAll("[data-info]").forEach((link) => {
  link.addEventListener("click", (event) => {
    event.preventDefault();
    openDialog(`<h2>${escapeHtml(link.dataset.info)}</h2><p class="dialog-lead">Contact support from Gather for help with your account and rooms.</p>`);
  });
});

if (configured) {
  supabase.auth.onAuthStateChange((_event, session) => {
    state.user = session?.user ?? null;
    renderAccountControls();
    queueMicrotask(() => {
      loadRooms(state.view);
      if (state.user) openInviteFromUrl();
    });
  });
  refreshSession();
} else {
  renderAccountControls();
  renderRooms([]);
}
