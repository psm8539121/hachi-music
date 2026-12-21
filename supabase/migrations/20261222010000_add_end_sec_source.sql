-- v1.2: track where each song's end time came from (additive only)
alter table public.songs
  add column if not exists end_sec_source text;

alter table public.songs drop constraint if exists songs_end_sec_source_check;
alter table public.songs
  add constraint songs_end_sec_source_check
  check (end_sec_source is null or end_sec_source in ('holodex', 'mv', 'estimated_hachi', 'estimated_itunes', 'manual', 'short_skipped'));

comment on column public.songs.end_sec_source is 'Origin of end_sec: holodex, mv, estimated_hachi, estimated_itunes, manual; short_skipped = short/acapella version left without end_sec.';

-- Backfill existing end times: standalone original/cover MV rows -> mv, everything else -> holodex
update public.songs s
set end_sec_source = case
  when s.source = 'youtube_mv' then 'mv'
  when v.video_type in ('原創', '翻唱') and s.start_sec = 0 and s.end_sec = v.duration_sec then 'mv'
  else 'holodex'
end
from public.videos v
where v.id = s.video_id
  and s.end_sec is not null
  and s.end_sec_source is null;
