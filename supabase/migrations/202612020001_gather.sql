create extension if not exists pgcrypto;

create table public.profiles (
  id uuid primary key references auth.users(id) on delete cascade,
  display_name text not null default 'Gather guest',
  avatar_url text,
  created_at timestamptz not null default now()
);

create table public.rooms (
  id uuid primary key default gen_random_uuid(),
  host_id uuid not null references public.profiles(id) on delete cascade,
  title text not null check (char_length(title) between 2 and 80),
  video_url text check (video_url is null or video_url ~ '^https://'),
  is_private boolean not null default false,
  created_at timestamptz not null default now()
);

create table public.room_members (
  room_id uuid not null references public.rooms(id) on delete cascade,
  user_id uuid not null references public.profiles(id) on delete cascade,
  role text not null default 'guest' check (role in ('host', 'guest')),
  joined_at timestamptz not null default now(),
  primary key (room_id, user_id)
);

create table public.room_invites (
  id uuid primary key default gen_random_uuid(),
  room_id uuid not null references public.rooms(id) on delete cascade,
  token text not null unique,
  created_by uuid not null references public.profiles(id) on delete cascade,
  created_at timestamptz not null default now()
);

create table public.messages (
  id uuid primary key default gen_random_uuid(),
  room_id uuid not null references public.rooms(id) on delete cascade,
  user_id uuid not null references public.profiles(id) on delete cascade,
  body text not null check (char_length(body) between 1 and 2000),
  created_at timestamptz not null default now()
);

create table public.saved_rooms (
  user_id uuid not null references public.profiles(id) on delete cascade,
  room_id uuid not null references public.rooms(id) on delete cascade,
  created_at timestamptz not null default now(),
  primary key (user_id, room_id)
);

create table public.support_conversations (
  id uuid primary key default gen_random_uuid(),
  user_id uuid not null references public.profiles(id) on delete cascade,
  created_at timestamptz not null default now()
);

create table public.support_messages (
  id uuid primary key default gen_random_uuid(),
  conversation_id uuid not null references public.support_conversations(id) on delete cascade,
  user_id uuid not null references public.profiles(id) on delete cascade,
  role text not null check (role in ('user', 'assistant')),
  body text not null check (char_length(body) between 1 and 4000),
  created_at timestamptz not null default now()
);

create index rooms_public_created_at_idx on public.rooms (created_at desc) where not is_private;
create index room_members_user_id_idx on public.room_members (user_id, joined_at desc);
create index messages_room_created_at_idx on public.messages (room_id, created_at);
create index support_messages_conversation_idx on public.support_messages (conversation_id, created_at);

create function public.is_room_member(target_room uuid)
returns boolean
language sql
stable
security definer
set search_path = ''
as $$
  select exists (
    select 1 from public.room_members
    where room_id = target_room and user_id = (select auth.uid())
  );
$$;

create function public.is_room_host(target_room uuid)
returns boolean
language sql
stable
security definer
set search_path = ''
as $$
  select exists (
    select 1 from public.rooms
    where id = target_room and host_id = (select auth.uid())
  );
$$;

create function public.handle_new_user()
returns trigger
language plpgsql
security definer
set search_path = ''
as $$
begin
  insert into public.profiles (id, display_name)
  values (
    new.id,
    coalesce(nullif(new.raw_user_meta_data ->> 'display_name', ''), split_part(new.email, '@', 1), 'Gather guest')
  );
  return new;
end;
$$;

create trigger on_auth_user_created
  after insert on auth.users
  for each row execute procedure public.handle_new_user();

create function public.add_room_host_membership()
returns trigger
language plpgsql
security definer
set search_path = ''
as $$
begin
  insert into public.room_members (room_id, user_id, role)
  values (new.id, new.host_id, 'host');
  return new;
end;
$$;

create trigger on_room_created
  after insert on public.rooms
  for each row execute procedure public.add_room_host_membership();

alter table public.profiles enable row level security;
alter table public.rooms enable row level security;
alter table public.room_members enable row level security;
alter table public.room_invites enable row level security;
alter table public.messages enable row level security;
alter table public.saved_rooms enable row level security;
alter table public.support_conversations enable row level security;
alter table public.support_messages enable row level security;

create policy "Profiles are visible to signed-in users"
  on public.profiles for select to authenticated using (true);
create policy "Users update their own profile"
  on public.profiles for update to authenticated using (id = (select auth.uid())) with check (id = (select auth.uid()));

create policy "Public rooms and room participants can read rooms"
  on public.rooms for select to authenticated
  using (not is_private or host_id = (select auth.uid()) or public.is_room_member(id));
create policy "Users create rooms as themselves"
  on public.rooms for insert to authenticated with check (host_id = (select auth.uid()));
create policy "Hosts update their rooms"
  on public.rooms for update to authenticated using (host_id = (select auth.uid())) with check (host_id = (select auth.uid()));
create policy "Hosts delete their rooms"
  on public.rooms for delete to authenticated using (host_id = (select auth.uid()));

create policy "Room participants can read membership"
  on public.room_members for select to authenticated
  using (user_id = (select auth.uid()) or public.is_room_member(room_id) or public.is_room_host(room_id));
create policy "Users can join public rooms"
  on public.room_members for insert to authenticated
  with check (
    user_id = (select auth.uid())
    and exists (select 1 from public.rooms r where r.id = room_id and not r.is_private)
  );
create policy "Users can leave rooms"
  on public.room_members for delete to authenticated
  using (user_id = (select auth.uid()) and role <> 'host');

create policy "Hosts manage their invite links"
  on public.room_invites for select to authenticated using (public.is_room_host(room_id));
create policy "Hosts create invite links"
  on public.room_invites for insert to authenticated with check (created_by = (select auth.uid()) and public.is_room_host(room_id));
create policy "Hosts revoke invite links"
  on public.room_invites for delete to authenticated using (public.is_room_host(room_id));

create policy "Room members read chat"
  on public.messages for select to authenticated using (public.is_room_member(room_id));
create policy "Room members send chat"
  on public.messages for insert to authenticated
  with check (user_id = (select auth.uid()) and public.is_room_member(room_id));
create policy "Authors remove own messages"
  on public.messages for delete to authenticated
  using (user_id = (select auth.uid()) or public.is_room_host(room_id));

create policy "Users manage their saved rooms"
  on public.saved_rooms for all to authenticated
  using (user_id = (select auth.uid()))
  with check (user_id = (select auth.uid()));

create policy "Users read their support conversations"
  on public.support_conversations for select to authenticated using (user_id = (select auth.uid()));
create policy "Users create their support conversations"
  on public.support_conversations for insert to authenticated with check (user_id = (select auth.uid()));
create policy "Users read their support messages"
  on public.support_messages for select to authenticated
  using (user_id = (select auth.uid()) and exists (
    select 1 from public.support_conversations c
    where c.id = conversation_id and c.user_id = (select auth.uid())
  ));
create policy "Users can add their own support messages"
  on public.support_messages for insert to authenticated
  with check (
    user_id = (select auth.uid()) and role = 'user' and exists (
      select 1 from public.support_conversations c
      where c.id = conversation_id and c.user_id = (select auth.uid())
    )
  );

do $$
begin
  alter publication supabase_realtime add table public.messages;
exception when duplicate_object then
  null;
end;
$$;
