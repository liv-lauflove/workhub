begin;

do $$
declare
  client_role text;
begin
  foreach client_role in array array['anon','authenticated','service_role'] loop
    assert not has_table_privilege(client_role,'public.workhub_quota_buckets','select,insert,update,delete,truncate'),
      'Clients should only access counters through the server RPC';
    assert has_function_privilege(client_role,'public.consume_workhub_quota(text,integer,integer)','execute')
      = (client_role = 'service_role'), 'Unexpected RPC grant';
  end loop;
  assert (select relrowsecurity from pg_class where oid = 'public.workhub_quota_buckets'::regclass);
end $$;

set local role service_role;
do $$
declare
  result record;
begin
  select * into strict result from public.consume_workhub_quota('issue153.fixture.ai.a', 2, 60);
  assert result.allowed and result.remaining = 1 and result.retry_after = 0;
  select * into strict result from public.consume_workhub_quota('issue153.fixture.ai.a', 2, 60);
  assert result.allowed and result.remaining = 0;
  select * into strict result from public.consume_workhub_quota('issue153.fixture.ai.a', 2, 60);
  assert not result.allowed and result.remaining = 0 and result.retry_after between 1 and 60;
  select * into strict result from public.consume_workhub_quota('issue153.fixture.ai.b', 2, 60);
  assert result.allowed and result.remaining = 1, 'Different actors should have independent allowances';
  select * into strict result from public.consume_workhub_quota('issue153.fixture.auth.a', 2, 60);
  assert result.allowed and result.remaining = 1, 'Different features should have independent allowances';
  begin
    perform public.consume_workhub_quota(null, 2, 60);
    raise exception 'Null quota key accepted';
  exception when invalid_parameter_value then null; end;
  begin
    perform public.consume_workhub_quota('issue153.fixture.ai.a', 0, 60);
    raise exception 'Nonpositive quota accepted';
  exception when invalid_parameter_value then null; end;
  begin
    perform public.consume_workhub_quota('issue153.fixture.ai.a', 2, 0);
    raise exception 'Nonpositive window accepted';
  exception when invalid_parameter_value then null; end;
end $$;
reset role;

-- Advance only the synthetic counters without waiting or changing the database clock.
update public.workhub_quota_buckets set expires_at = '-infinity'
  where key_hash in (sha256(convert_to('issue153.fixture.ai.a', 'UTF8')), sha256(convert_to('issue153.fixture.auth.a', 'UTF8')));
set local role service_role;
do $$
declare
  result record;
begin
  select * into strict result from public.consume_workhub_quota('issue153.fixture.ai.a', 2, 60);
  assert result.allowed and result.remaining = 1 and result.retry_after = 0, 'Expired window should reset';
end $$;
reset role;

do $$ begin
  assert not exists (select 1 from public.workhub_quota_buckets
    where key_hash = sha256(convert_to('issue153.fixture.auth.a', 'UTF8'))), 'Expired unused bucket should be reclaimed';
  assert exists (select 1 from public.workhub_quota_buckets
    where key_hash = sha256(convert_to('issue153.fixture.ai.b', 'UTF8')) and used = 1), 'Active bucket should remain intact';
end $$;
rollback;
select 'Shared quota and privilege checks passed; fixtures rolled back' as result;
