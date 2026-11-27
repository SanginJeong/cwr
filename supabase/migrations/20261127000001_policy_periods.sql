-- 정책 적용 기간 (ADR-009)
--
-- 예전에는 판정할 때 지금 정책 하나만 내려줬다. 그래서 정책을 바꾸면 지난 기록까지 새 정책으로 다시 판정됐다
-- (고정 09:00 + 유예 10분 → 유예 0분으로 바꾸면 지난달 09:05 출근이 "정상"에서 "지각"으로 바뀐다).
--
-- 이제 직원마다 "그날부터 적용된 규칙"을 policy_periods에 남긴다. 판정은 여전히 저장하지 않는다 —
-- 사실(기록)과 규칙(정책)만 저장하고, 엔진은 날짜마다 그날의 규칙으로 판정한다.
--
-- 규칙이 바뀌는 길은 세 가지이고, 모두 트리거가 refresh_policy_period로 모은다
--   1. 직원 정책 배정 (profiles.policy_id)
--   2. 정책 내용 수정 (policies의 유형·시각·유예)
--   3. 기본 정책 변경 (policies.is_default) → 정책을 따로 배정받지 않은 직원
-- 바뀐 규칙은 오늘(KST)부터 적용된다. 어제까지의 판정은 그대로다.

create table public.policy_periods (
  id              bigint generated always as identity primary key,
  user_id         bigint not null references public.profiles (id) on delete cascade,
  -- 이 날부터 다음 행의 effective_from 전날까지. 첫 행은 '-infinity' (이 기능 전의 기록은 그때 정책으로 본다)
  effective_from  date not null,
  -- 어느 정책에서 온 규칙인지. 정책을 지워도 지난 규칙은 남아야 하므로 내용은 아래 칸에 복사해 둔다
  policy_id       bigint references public.policies (id) on delete set null,
  type            text not null check (type in ('AUTONOMOUS', 'CORE_TIME', 'FIXED')),
  core_start      time,
  core_end        time,
  work_start      time,
  grace_minutes   smallint,
  created_at      timestamptz not null default now(),
  unique (user_id, effective_from)
);

-- 클라이언트에 열지 않는다. attendance_range 계열 RPC가 읽어서 준다
alter table public.policy_periods enable row level security;
revoke all on public.policy_periods from anon, authenticated;

-- 그 직원의 지금 규칙을 오늘부터 적용한다. 규칙이 같으면 아무것도 하지 않는다
create or replace function public.refresh_policy_period(p_user_id bigint)
returns void
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_policy public.policies := public.effective_policy(p_user_id);
  v_today date := public.today_kst();
  v_last public.policy_periods;
  v_prev public.policy_periods;
begin
  -- set_default_policy는 예전 기본을 끈 뒤 새 기본을 켠다. 그 사이에는 기본 정책이 없으니 건너뛴다
  if v_policy.id is null then
    return;
  end if;

  select * into v_last from public.policy_periods
  where user_id = p_user_id order by effective_from desc limit 1;

  if v_last.id is null then
    insert into public.policy_periods (user_id, effective_from, policy_id, type, core_start, core_end, work_start, grace_minutes)
    values (p_user_id, '-infinity', v_policy.id, v_policy.type,
            v_policy.core_start, v_policy.core_end, v_policy.work_start, v_policy.grace_minutes);
    return;
  end if;

  if (v_last.policy_id, v_last.type, v_last.core_start, v_last.core_end, v_last.work_start, v_last.grace_minutes)
     is not distinct from
     (v_policy.id, v_policy.type, v_policy.core_start, v_policy.core_end, v_policy.work_start, v_policy.grace_minutes) then
    return;
  end if;

  if v_last.effective_from = v_today then
    -- 오늘 이미 한 번 바뀌었다. 어제까지의 규칙으로 되돌린 거면 오늘 행을 지우고, 아니면 덮어쓴다
    select * into v_prev from public.policy_periods
    where user_id = p_user_id and effective_from < v_today order by effective_from desc limit 1;
    if v_prev.id is not null
       and (v_prev.policy_id, v_prev.type, v_prev.core_start, v_prev.core_end, v_prev.work_start, v_prev.grace_minutes)
           is not distinct from
           (v_policy.id, v_policy.type, v_policy.core_start, v_policy.core_end, v_policy.work_start, v_policy.grace_minutes) then
      delete from public.policy_periods where id = v_last.id;
    else
      update public.policy_periods set
        policy_id = v_policy.id, type = v_policy.type,
        core_start = v_policy.core_start, core_end = v_policy.core_end,
        work_start = v_policy.work_start, grace_minutes = v_policy.grace_minutes
      where id = v_last.id;
    end if;
    return;
  end if;

  insert into public.policy_periods (user_id, effective_from, policy_id, type, core_start, core_end, work_start, grace_minutes)
  values (p_user_id, v_today, v_policy.id, v_policy.type,
          v_policy.core_start, v_policy.core_end, v_policy.work_start, v_policy.grace_minutes);
end;
$$;

revoke execute on function public.refresh_policy_period(bigint) from public, anon, authenticated;

-- 1. 직원 정책 배정 (새 계정 포함)
create or replace function public.policy_periods_on_profile()
returns trigger
language plpgsql
security definer
set search_path = ''
as $$
begin
  perform public.refresh_policy_period(new.id);
  return null;
end;
$$;

revoke execute on function public.policy_periods_on_profile() from public, anon, authenticated;

create trigger refresh_policy_period
  after insert or update of policy_id on public.profiles
  for each row execute function public.policy_periods_on_profile();

-- 2·3. 정책 내용 수정, 기본 정책 변경
create or replace function public.policy_periods_on_policy()
returns trigger
language plpgsql
security definer
set search_path = ''
as $$
begin
  perform public.refresh_policy_period(p.id)
  from public.profiles p
  where p.policy_id = new.id or (p.policy_id is null and (new.is_default or old.is_default));
  return null;
end;
$$;

revoke execute on function public.policy_periods_on_policy() from public, anon, authenticated;

create trigger refresh_policy_period
  after update of type, core_start, core_end, work_start, grace_minutes, is_default on public.policies
  for each row execute function public.policy_periods_on_policy();

-- 기존 직원: 지금 정책을 처음부터 적용한 것으로 채운다 (이전의 변경 이력은 남아 있지 않다)
insert into public.policy_periods (user_id, effective_from, policy_id, type, core_start, core_end, work_start, grace_minutes)
select p.id, '-infinity', pol.id, pol.type, pol.core_start, pol.core_end, pol.work_start, pol.grace_minutes
from public.profiles p
cross join lateral public.effective_policy(p.id) pol
where pol.id is not null;

-- ───────────────────────── 엔진 입력 ─────────────────────────

-- 기간의 규칙 → 엔진의 Policy 모양 + from (policy_json과 같은 시각 형식)
create or replace function public.policy_period_json(p_period public.policy_periods, p_from date)
returns jsonb
language sql
stable
set search_path = ''
as $$
  select jsonb_build_object('from', greatest(p_period.effective_from, p_from), 'policyId', p_period.policy_id, 'type', p_period.type)
    || case p_period.type
         when 'CORE_TIME' then jsonb_build_object(
           'coreStart', to_char(p_period.core_start, 'HH24:MI'),
           'coreEnd', to_char(p_period.core_end, 'HH24:MI'))
         when 'FIXED' then jsonb_build_object(
           'workStart', to_char(p_period.work_start, 'HH24:MI'),
           'graceMinutes', p_period.grace_minutes)
         else '{}'::jsonb
       end;
$$;

revoke execute on function public.policy_period_json(public.policy_periods, date) from public, anon, authenticated;

-- policyPeriods 추가: [from, to]에 걸치는 규칙들. 첫 기간의 from은 p_from으로 자른다.
-- policy는 지금 규칙 (내 근태 머리말, 오늘 판정, 구성원 목록의 정책 이름)
create or replace function public.attendance_range_json(p_user_id bigint, p_from date, p_to date)
returns jsonb
language sql
stable
security definer
set search_path = ''
as $$
  select jsonb_build_object(
    'userId', p_user_id,
    'hiredOn', (select hired_on from public.profiles where id = p_user_id),
    'policy', public.policy_json(public.effective_policy(p_user_id)),
    'policyPeriods', coalesce((
      select jsonb_agg(public.policy_period_json(pp, p_from) order by pp.effective_from)
      from public.policy_periods pp
      where pp.user_id = p_user_id
        and pp.effective_from <= p_to
        and pp.effective_from >= coalesce((
          select max(effective_from) from public.policy_periods
          where user_id = p_user_id and effective_from <= p_from
        ), '-infinity')
    ), '[]'::jsonb),
    'records', coalesce((
      select jsonb_agg(r.record order by r.date)
      from (
        select a.date, public.attendance_record_json(a) || jsonb_build_object('kind', 'WORK') as record
        from public.attendance_records a
        where a.user_id = p_user_id and a.date between p_from and p_to
        union all
        select l.date, jsonb_build_object('date', l.date, 'kind', 'LEAVE', 'clockInAt', null, 'clockOutAt', null)
        from public.leave_requests l
        where l.user_id = p_user_id and l.status = 'APPROVED' and l.date between p_from and p_to
      ) r
    ), '[]'::jsonb)
  );
$$;

revoke execute on function public.attendance_range_json(bigint, date, date) from public, anon, authenticated;
