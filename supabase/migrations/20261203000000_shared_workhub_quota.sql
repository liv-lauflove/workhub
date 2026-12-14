create table public.workhub_quota_buckets (
  key_hash bytea primary key,
  used integer not null check (used > 0),
  expires_at timestamptz not null
);
create index workhub_quota_buckets_expiry on public.workhub_quota_buckets (expires_at);
alter table public.workhub_quota_buckets enable row level security;
revoke all on public.workhub_quota_buckets from public, anon, authenticated, service_role;

create function public.consume_workhub_quota(p_key text, p_limit integer, p_window_seconds integer)
returns table (allowed boolean, retry_after integer, remaining integer)
language plpgsql security definer set search_path = '' as $$
declare
  bucket_hash bytea;
  window_start timestamptz := clock_timestamp();
  window_end timestamptz;
  consumed integer;
begin
  if p_key is null or btrim(p_key) = '' or octet_length(p_key) > 256
    or p_limit is null or p_limit < 1 or p_window_seconds is null or p_window_seconds < 1 then
    raise exception 'Invalid quota parameters' using errcode = '22023';
  end if;
  bucket_hash := sha256(convert_to(p_key, 'UTF8'));

  -- ON CONFLICT locks this bucket even when the allowance is exhausted.
  insert into public.workhub_quota_buckets as b (key_hash, used, expires_at)
  values (bucket_hash, 1, window_start + make_interval(secs => p_window_seconds))
  on conflict (key_hash) do update set
    used = case when b.expires_at <= window_start then 1 else b.used + 1 end,
    expires_at = case when b.expires_at <= window_start then excluded.expires_at else b.expires_at end
  where b.expires_at <= window_start or b.used < p_limit
  returning b.used into consumed;

  allowed := found;
  retry_after := 0;
  remaining := 0;
  if allowed then
    remaining := p_limit - consumed;
  else
    select b.expires_at into strict window_end
      from public.workhub_quota_buckets b where b.key_hash = bucket_hash;
    retry_after := greatest(1, ceil(extract(epoch from window_end - clock_timestamp()))::integer);
  end if;

  -- Lock our own bucket first, then reclaim expired rows without waiting on other consumers.
  delete from public.workhub_quota_buckets where key_hash in (
    select b.key_hash from public.workhub_quota_buckets b
    where b.expires_at <= window_start
    order by b.expires_at limit 16 for update skip locked
  );
  return next;
end $$;

revoke all on function public.consume_workhub_quota(text, integer, integer) from public, anon, authenticated;
grant execute on function public.consume_workhub_quota(text, integer, integer) to service_role;
