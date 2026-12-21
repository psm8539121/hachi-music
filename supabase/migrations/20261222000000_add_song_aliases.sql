-- v1.1: song aliases for search (additive only)
alter table public.songs
  add column if not exists aliases text[] not null default '{}';

comment on column public.songs.aliases is 'Alternative names (romaji / English / other spellings) used for search.';

create index if not exists idx_songs_aliases_gin on public.songs using gin (aliases);
