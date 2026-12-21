-- HACHI Music Archive — Supabase PostgreSQL Schema
-- Replace OWNER_USER_ID with the owner's auth.users UUID before running.

create extension if not exists pg_trgm with schema extensions;

create or replace function public.set_updated_at()
returns trigger
language plpgsql
security invoker
set search_path = ''
as $$
begin
  new.updated_at = now();
  return new;
end;
$$;

create table public.artists (
  id text primary key,
  name text not null,
  channel_id text unique not null,
  created_at timestamptz not null default now()
);

create table public.videos (
  id text primary key,
  artist_id text not null references public.artists(id) on delete restrict,
  title text not null,
  published_at timestamptz,
  duration_sec integer check (duration_sec is null or duration_sec >= 0),
  video_type text not null check (video_type in ('原創','翻唱','Midnight','Honeycomb','演唱會','其他歌回','其他')),
  thumbnail_url text,
  source text not null default 'holodex',
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);

create trigger trg_videos_updated_at
  before update on public.videos
  for each row execute function public.set_updated_at();

create table public.songs (
  id uuid primary key default gen_random_uuid(),
  video_id text not null references public.videos(id) on delete cascade,
  artist_id text not null references public.artists(id) on delete restrict,
  title text not null,
  original_artist text,
  start_sec integer not null check (start_sec >= 0),
  end_sec integer check (end_sec is null or end_sec > start_sec),
  source text not null default 'holodex',
  notes text,
  aliases text[] not null default '{}',
  end_sec_source text check (end_sec_source is null or end_sec_source in ('holodex', 'mv', 'estimated_hachi', 'estimated_itunes', 'manual', 'short_skipped')),
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  unique (video_id, start_sec)
);

create trigger trg_songs_updated_at
  before update on public.songs
  for each row execute function public.set_updated_at();

create table public.playlists (
  id uuid primary key default gen_random_uuid(),
  user_id uuid not null references auth.users(id) on delete cascade,
  name text not null check (char_length(trim(name)) > 0),
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);

create trigger trg_playlists_updated_at
  before update on public.playlists
  for each row execute function public.set_updated_at();

create table public.playlist_items (
  id uuid primary key default gen_random_uuid(),
  playlist_id uuid not null references public.playlists(id) on delete cascade,
  song_id uuid not null references public.songs(id) on delete cascade,
  position integer not null check (position >= 0),
  created_at timestamptz not null default now()
);

create index idx_videos_artist_published on public.videos (artist_id, published_at desc);
create index idx_videos_type_published on public.videos (video_type, published_at desc);
create index idx_songs_video_start on public.songs (video_id, start_sec);
create index idx_songs_artist_id on public.songs (artist_id);
create index idx_songs_title_trgm on public.songs using gin (title extensions.gin_trgm_ops);
create index idx_songs_orig_artist_trgm on public.songs using gin (original_artist extensions.gin_trgm_ops);
create index idx_songs_aliases_gin on public.songs using gin (aliases);
create index idx_playlists_user_created on public.playlists (user_id, created_at desc);
create index idx_playlist_items_playlist_pos on public.playlist_items (playlist_id, position);
create index idx_playlist_items_song_id on public.playlist_items (song_id);

insert into public.artists (id, name, channel_id)
values ('hachi', 'HACHI', 'UC7XCjKxBEct0uAukpQXNFPw')
on conflict (id) do nothing;

revoke all on all tables in schema public from anon;
revoke all on all sequences in schema public from anon;
revoke truncate, trigger, references on all tables in schema public from authenticated;
grant select, insert, update, delete on public.artists, public.videos, public.songs, public.playlists, public.playlist_items to authenticated;

alter table public.artists enable row level security;
alter table public.videos enable row level security;
alter table public.songs enable row level security;
alter table public.playlists enable row level security;
alter table public.playlist_items enable row level security;

create policy "owner_select_artists" on public.artists for select to authenticated
  using ((select auth.uid()) = 'OWNER_USER_ID'::uuid);
create policy "owner_insert_artists" on public.artists for insert to authenticated
  with check ((select auth.uid()) = 'OWNER_USER_ID'::uuid);
create policy "owner_update_artists" on public.artists for update to authenticated
  using ((select auth.uid()) = 'OWNER_USER_ID'::uuid)
  with check ((select auth.uid()) = 'OWNER_USER_ID'::uuid);
create policy "owner_delete_artists" on public.artists for delete to authenticated
  using ((select auth.uid()) = 'OWNER_USER_ID'::uuid);

create policy "owner_select_videos" on public.videos for select to authenticated
  using ((select auth.uid()) = 'OWNER_USER_ID'::uuid);
create policy "owner_insert_videos" on public.videos for insert to authenticated
  with check ((select auth.uid()) = 'OWNER_USER_ID'::uuid);
create policy "owner_update_videos" on public.videos for update to authenticated
  using ((select auth.uid()) = 'OWNER_USER_ID'::uuid)
  with check ((select auth.uid()) = 'OWNER_USER_ID'::uuid);
create policy "owner_delete_videos" on public.videos for delete to authenticated
  using ((select auth.uid()) = 'OWNER_USER_ID'::uuid);

create policy "owner_select_songs" on public.songs for select to authenticated
  using ((select auth.uid()) = 'OWNER_USER_ID'::uuid);
create policy "owner_insert_songs" on public.songs for insert to authenticated
  with check ((select auth.uid()) = 'OWNER_USER_ID'::uuid);
create policy "owner_update_songs" on public.songs for update to authenticated
  using ((select auth.uid()) = 'OWNER_USER_ID'::uuid)
  with check ((select auth.uid()) = 'OWNER_USER_ID'::uuid);
create policy "owner_delete_songs" on public.songs for delete to authenticated
  using ((select auth.uid()) = 'OWNER_USER_ID'::uuid);

create policy "owner_select_playlists" on public.playlists for select to authenticated
  using ((select auth.uid()) = 'OWNER_USER_ID'::uuid and user_id = (select auth.uid()));
create policy "owner_insert_playlists" on public.playlists for insert to authenticated
  with check ((select auth.uid()) = 'OWNER_USER_ID'::uuid and user_id = (select auth.uid()));
create policy "owner_update_playlists" on public.playlists for update to authenticated
  using ((select auth.uid()) = 'OWNER_USER_ID'::uuid and user_id = (select auth.uid()))
  with check ((select auth.uid()) = 'OWNER_USER_ID'::uuid and user_id = (select auth.uid()));
create policy "owner_delete_playlists" on public.playlists for delete to authenticated
  using ((select auth.uid()) = 'OWNER_USER_ID'::uuid and user_id = (select auth.uid()));

create policy "owner_select_playlist_items" on public.playlist_items for select to authenticated
  using (
    (select auth.uid()) = 'OWNER_USER_ID'::uuid
    and exists (
      select 1 from public.playlists p
      where p.id = playlist_id and p.user_id = (select auth.uid())
    )
  );
create policy "owner_insert_playlist_items" on public.playlist_items for insert to authenticated
  with check (
    (select auth.uid()) = 'OWNER_USER_ID'::uuid
    and exists (
      select 1 from public.playlists p
      where p.id = playlist_id and p.user_id = (select auth.uid())
    )
  );
create policy "owner_update_playlist_items" on public.playlist_items for update to authenticated
  using (
    (select auth.uid()) = 'OWNER_USER_ID'::uuid
    and exists (
      select 1 from public.playlists p
      where p.id = playlist_id and p.user_id = (select auth.uid())
    )
  )
  with check (
    (select auth.uid()) = 'OWNER_USER_ID'::uuid
    and exists (
      select 1 from public.playlists p
      where p.id = playlist_id and p.user_id = (select auth.uid())
    )
  );
create policy "owner_delete_playlist_items" on public.playlist_items for delete to authenticated
  using (
    (select auth.uid()) = 'OWNER_USER_ID'::uuid
    and exists (
      select 1 from public.playlists p
      where p.id = playlist_id and p.user_id = (select auth.uid())
    )
  );
