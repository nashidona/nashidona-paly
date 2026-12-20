-- Apply to an isolated Supabase project first.
begin;

create table public.track_admin_members (
  user_id uuid primary key references auth.users(id) on delete cascade,
  role text not null check (role in ('admin', 'editor', 'publisher'))
);

create table public.track_submissions (
  id uuid primary key default gen_random_uuid(),
  track_id integer references public.tracks(id),
  author_id uuid not null references auth.users(id),
  title text not null check (length(btrim(title)) between 1 and 500),
  album_id integer references public.albums(id),
  artist_id integer references public.artists(id),
  year text,
  track_no text,
  lyrics text,
  baseline jsonb,
  upload_key text,
  pending_upload_key text,
  pending_upload_size integer,
  audio_version text,
  revision integer not null default 0,
  status text not null default 'draft'
    check (status in ('draft', 'pending', 'returned', 'published', 'discarded')),
  review_note text,
  reviewer_id uuid references auth.users(id),
  published_track_id integer references public.tracks(id),
  created_at timestamptz not null default now()
);

create unique index track_one_active_edit on public.track_submissions(track_id)
  where track_id is not null and status in ('draft', 'pending', 'returned');

alter table public.track_admin_members enable row level security;
alter table public.track_submissions enable row level security;
revoke all on public.track_admin_members, public.track_submissions
  from public, anon, authenticated;
grant select, insert, update, delete on public.track_admin_members to service_role;
grant select, insert, update on public.track_submissions to service_role;

create sequence public.track_admin_id_seq as integer;
revoke all on sequence public.track_admin_id_seq from public, anon, authenticated;
lock table public.tracks in share row exclusive mode;
select setval('public.track_admin_id_seq', greatest(coalesce(max(id)::bigint, 0), 0) + 1, false)
  from public.tracks;

create function public.track_admin_publish(
  submission_id uuid, expected_revision integer, actor uuid, approved_url text
) returns integer
language plpgsql
set search_path = ''
as $$
declare
  draft public.track_submissions%rowtype;
  result_id integer;
  current_track jsonb;
begin
  if not exists (
    select 1 from public.track_admin_members where user_id = actor and role in ('admin', 'publisher')
  ) then
    raise exception 'publisher_required' using errcode = '42501';
  end if;

  select * into draft from public.track_submissions where id = submission_id for update;
  if not found or draft.revision <> expected_revision or draft.status <> 'pending' then
    raise exception 'submission_changed' using errcode = '40001';
  end if;
  if (draft.audio_version is not null) <> (approved_url is not null) then
    raise exception 'audio_state_mismatch';
  end if;

  if draft.track_id is null then
    if approved_url is null then
      raise exception 'audio_required';
    end if;
    loop
      result_id := nextval('public.track_admin_id_seq');
      insert into public.tracks (id, title, album_id, artist_id, year, track_no, lyrics, cdn_url, created_at)
      values (result_id, draft.title, draft.album_id, draft.artist_id, draft.year, draft.track_no, draft.lyrics, approved_url, current_date)
      on conflict (id) do nothing;
      exit when found;
    end loop;
  else
    result_id := draft.track_id;
    select jsonb_build_object(
      'title', t.title, 'album_id', t.album_id, 'artist_id', t.artist_id,
      'year', t.year, 'track_no', t.track_no, 'lyrics', t.lyrics, 'cdn_url', t.cdn_url
    ) into current_track from public.tracks t where t.id = result_id for update;
    if current_track is distinct from draft.baseline then
      raise exception 'track_changed' using errcode = '40001';
    end if;
    update public.tracks set
      title = draft.title, album_id = draft.album_id, artist_id = draft.artist_id,
      year = draft.year, track_no = draft.track_no, lyrics = draft.lyrics,
      cdn_url = coalesce(approved_url, cdn_url)
    where id = result_id;
  end if;

  update public.track_submissions set status = 'published', reviewer_id = actor,
    published_track_id = result_id, revision = revision + 1 where id = submission_id;
  return result_id;
end;
$$;

create function public.track_admin_set_role(actor uuid, account_email text, new_role text)
returns void
language plpgsql
security definer
set search_path = ''
as $$
declare
  target uuid;
begin
  lock table public.track_admin_members in share row exclusive mode;
  if not exists (select 1 from public.track_admin_members where user_id = actor and role = 'admin') then
    raise exception 'admin_required' using errcode = '42501';
  end if;
  select id into target from auth.users where lower(email) = lower(btrim(account_email))
    and email_confirmed_at is not null;
  if target is null then
    raise exception 'account_not_found';
  end if;
  if target = actor then
    raise exception 'cannot_change_own_role';
  end if;
  if new_role is null then
    delete from public.track_admin_members where user_id = target;
  else
    insert into public.track_admin_members (user_id, role) values (target, new_role)
    on conflict (user_id) do update set role = excluded.role;
  end if;
end;
$$;

revoke all on function public.track_admin_publish(uuid, integer, uuid, text) from public, anon, authenticated;
revoke all on function public.track_admin_set_role(uuid, text, text) from public, anon, authenticated;
grant execute on function public.track_admin_publish(uuid, integer, uuid, text) to service_role;
grant execute on function public.track_admin_set_role(uuid, text, text) to service_role;
grant usage on sequence public.track_admin_id_seq to service_role;
commit;
