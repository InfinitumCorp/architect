-- One person's newest runs. Filtering the newest 500 runs of everyone loses a person's own runs
-- once other people have started enough newer ones.
create index if not exists runs_owner_created_at on architect.runs ((data->>'owner'), created_at desc);

create or replace function public.architect_list_owner_runs(p_owner text, p_limit int default 50) returns jsonb
language sql stable security definer set search_path = '' as $$
  select coalesce(jsonb_agg(data order by created_at desc), '[]'::jsonb)
  from (select data, created_at from architect.runs where data ? 'score' and data->>'owner' = p_owner order by created_at desc limit least(greatest(p_limit, 1), 500)) r;
$$;

revoke all on function public.architect_list_owner_runs(text, int) from public, anon, authenticated;
grant execute on function public.architect_list_owner_runs(text, int) to service_role, architect_worker;
