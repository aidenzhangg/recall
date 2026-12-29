-- Recall: one row of saved progress per account.
-- Run this once in your Supabase project: SQL Editor -> New query -> paste -> Run. It is safe to run again.

create table if not exists public.progress (
  user_id uuid primary key default auth.uid() references auth.users (id) on delete cascade,
  data jsonb not null,
  updated_at timestamptz not null default now()
);

-- Row-level security: each signed-in person can only see and change their own row.
alter table public.progress enable row level security;

drop policy if exists "read own progress" on public.progress;
drop policy if exists "insert own progress" on public.progress;
drop policy if exists "update own progress" on public.progress;
drop policy if exists "delete own progress" on public.progress;

create policy "read own progress" on public.progress for select to authenticated using (auth.uid() = user_id);
create policy "insert own progress" on public.progress for insert to authenticated with check (auth.uid() = user_id);
create policy "update own progress" on public.progress for update to authenticated using (auth.uid() = user_id) with check (auth.uid() = user_id);
create policy "delete own progress" on public.progress for delete to authenticated using (auth.uid() = user_id);

-- Recall AI: a per-person daily counter for the "ai" Edge Function (supabase/functions/ai).
-- Nobody can read or edit the counter directly; it only goes up through use_ai, one call per AI request.
create table if not exists public.ai_usage (
  user_id uuid not null references auth.users (id) on delete cascade,
  day date not null default current_date,
  count integer not null default 0,
  primary key (user_id, day)
);
alter table public.ai_usage enable row level security;

create or replace function public.use_ai(daily_limit integer) returns boolean
language plpgsql security definer set search_path = public as $$
declare used integer;
begin
  if auth.uid() is null then return false; end if;
  insert into ai_usage (user_id, day, count) values (auth.uid(), current_date, 1)
  on conflict (user_id, day) do update set count = ai_usage.count + 1
  returning count into used;
  -- The limit is capped here too, so calling this directly can never raise it.
  return used <= least(daily_limit, 1000);
end $$;
revoke all on function public.use_ai(integer) from public, anon;
grant execute on function public.use_ai(integer) to authenticated;

-- A cap on one account's saved progress (notes, chats and their picture previews), so one row cannot grow without limit.
alter table public.progress drop constraint if exists progress_size;
alter table public.progress add constraint progress_size check (octet_length(data::text) <= 8000000) not valid;


-- Search by meaning: one embedding (384 numbers from the gte-small model) per piece of a person's notes, written by the
-- "search" Edge Function (supabase/functions/search). The text itself is not stored here, only a hash that lets the
-- extension match a result to the notes it already has. As with ai_usage, the table is reached only through the
-- functions below, which always work on the signed-in person's own rows.
create extension if not exists vector with schema extensions;
create table if not exists public.note_chunks (
  user_id uuid not null references auth.users (id) on delete cascade,
  hash text not null check (hash ~ '^[0-9a-f]{32}$'),
  embedding extensions.vector(384) not null,
  primary key (user_id, hash)
);
alter table public.note_chunks enable row level security;

-- Forgets pieces that are no longer in the notes and returns the ones that still need an embedding.
create or replace function public.sync_note_chunks(hashes text[]) returns setof text
language plpgsql security definer set search_path = public, extensions as $$
begin
  if auth.uid() is null or hashes is null or cardinality(hashes) > 1000 then raise exception 'bad_request'; end if;
  delete from note_chunks c where c.user_id = auth.uid() and c.hash <> all (hashes);
  return query select distinct h from unnest(hashes) h
    where not exists (select 1 from note_chunks c where c.user_id = auth.uid() and c.hash = h);
end $$;

-- Saves [{"hash": "...", "embedding": [384 numbers]}, ...]. One account can hold at most 1000 pieces.
create or replace function public.save_note_chunks(chunks jsonb) returns void
language plpgsql security definer set search_path = public, extensions as $$
begin
  if auth.uid() is null then raise exception 'bad_request'; end if;
  insert into note_chunks (user_id, hash, embedding)
    select auth.uid(), c ->> 'hash', (c ->> 'embedding')::vector(384) from jsonb_array_elements(chunks) c
    on conflict (user_id, hash) do update set embedding = excluded.embedding;
  if (select count(*) from note_chunks c where c.user_id = auth.uid()) > 1000 then raise exception 'too_many_chunks'; end if;
end $$;

-- The person's own pieces closest in meaning to a question, best first. 1 is identical.
create or replace function public.match_note_chunks(query text, max_results integer) returns table (hash text, score double precision)
language sql stable security definer set search_path = public, extensions as $$
  select c.hash, 1 - (c.embedding <=> query::vector(384)) from note_chunks c
  where c.user_id = auth.uid() order by c.embedding <=> query::vector(384) limit least(max_results, 50);
$$;
revoke all on function public.sync_note_chunks(text[]), public.save_note_chunks(jsonb), public.match_note_chunks(text, integer) from public, anon;
grant execute on function public.sync_note_chunks(text[]), public.save_note_chunks(jsonb), public.match_note_chunks(text, integer) to authenticated;
