-- Stricter token check in ss_upsert_budget: a missing token or a missing
-- configuration is always rejected. `<>` yields NULL when either side is NULL,
-- and IF treats NULL as false, so the comparison must be null-safe.
--
-- Same signature and grants as 0010 (create or replace keeps them).

create or replace function public.ss_upsert_budget(p_token text, p_row jsonb)
returns text
language plpgsql
security definer
set search_path = public, extensions
as $$
declare
  cfg public.ss_config;
  uid uuid;
begin
  select * into cfg from public.ss_config where id = 1;
  if cfg.token_hash is null
    or encode(extensions.digest(p_token, 'sha256'), 'hex') is distinct from cfg.token_hash then
    raise exception 'forbidden';
  end if;

  select id into uid from auth.users where lower(email) = lower(cfg.owner_email);
  if uid is null then
    return 'owner-not-found';
  end if;

  insert into public.ss_budget as b
    (user_id, paycheck_date, paycheck_amount, available, etf_pending, fixed_income_pending, updated_at)
  values (
    uid,
    (p_row ->> 'paycheck_date')::date,
    (p_row ->> 'paycheck_amount')::numeric,
    coalesce(p_row -> 'available', '{}'::jsonb),
    coalesce((p_row ->> 'etf_pending')::numeric, 0),
    coalesce((p_row ->> 'fixed_income_pending')::numeric, 0),
    now()
  )
  on conflict (user_id) do update set
    paycheck_date = excluded.paycheck_date,
    paycheck_amount = excluded.paycheck_amount,
    available = excluded.available,
    etf_pending = excluded.etf_pending,
    fixed_income_pending = excluded.fixed_income_pending,
    updated_at = excluded.updated_at;

  return 'ok';
end;
$$;
