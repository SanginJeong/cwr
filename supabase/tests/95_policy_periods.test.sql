-- 정책 적용 기간: 규칙이 바뀌면 오늘부터, 지난날은 그때 규칙으로 (20261127000001_policy_periods, ADR-009)

create temp table test_results (name text, ok boolean);
grant all on test_results to anon, authenticated;

create function pg_temp.check(p_name text, p_ok boolean) returns void language sql as $$
  insert into test_results values (p_name, coalesce(p_ok, false));
$$;

-- 그 직원의 기간 수
create function pg_temp.periods(p_user bigint) returns bigint language sql as $$
  select count(*) from public.policy_periods where user_id = p_user;
$$;

-- 그 직원의 가장 최근 기간
create function pg_temp.last_period(p_user bigint) returns public.policy_periods language sql as $$
  select * from public.policy_periods where user_id = p_user order by effective_from desc limit 1;
$$;

do $$
declare
  hr bigint := public.test_signup('hr@test.com', '인사', p_company_role => 'HR_ADMIN');
  member bigint := public.test_signup('member@test.com', '팀원');
  other bigint := public.test_signup('other@test.com', '다른 팀원');
  default_policy bigint;
  fixed_policy bigint;
  old_policy bigint;
  last public.policy_periods;
  json jsonb;
begin
  select id into default_policy from public.policies where is_default;
  insert into public.policies (name, type, work_start, grace_minutes) values ('9시 고정', 'FIXED', '09:00', 10)
  returning id into fixed_policy;

  -- ── 새 계정: 처음부터 기본 정책 ──
  last := pg_temp.last_period(member);
  perform pg_temp.check('새 계정: 기간 하나, 처음부터(-infinity) 기본 정책',
    pg_temp.periods(member) = 1 and last.effective_from = '-infinity'
    and last.policy_id = default_policy and last.type = 'AUTONOMOUS');

  -- ── 1. 정책 배정: 오늘부터 ──
  perform public.test_login(hr);
  perform public.set_employee_policy(member, fixed_policy);
  perform public.test_logout();
  last := pg_temp.last_period(member);
  perform pg_temp.check('배정: 오늘(KST)부터 새 규칙, 예전 기간은 남는다',
    pg_temp.periods(member) = 2 and last.effective_from = public.today_kst()
    and last.policy_id = fixed_policy and last.type = 'FIXED'
    and last.work_start = '09:00' and last.grace_minutes = 10);

  -- ── 2. 정책 수정: 같은 날 다시 바꾸면 오늘 기간을 덮어쓴다 ──
  perform public.test_login(hr);
  update public.policies set grace_minutes = 0 where id = fixed_policy;
  perform public.test_logout();
  last := pg_temp.last_period(member);
  perform pg_temp.check('같은 날 수정: 오늘 기간을 덮어쓴다 (행이 늘지 않음)',
    pg_temp.periods(member) = 2 and last.effective_from = public.today_kst() and last.grace_minutes = 0);

  perform public.test_login(hr);
  update public.policies set name = '9시 고정 (유예 없음)' where id = fixed_policy;
  perform public.test_logout();
  perform pg_temp.check('이름만 바꾸면 규칙은 그대로 (기간 안 생김)', pg_temp.periods(member) = 2);

  -- ── 같은 날 어제까지의 규칙으로 되돌리면 오늘 기간을 지운다 ──
  perform public.test_login(hr);
  perform public.set_employee_policy(member, null);
  perform public.test_logout();
  last := pg_temp.last_period(member);
  perform pg_temp.check('같은 날 되돌리기: 오늘 기간을 지운다',
    pg_temp.periods(member) = 1 and last.effective_from = '-infinity' and last.type = 'AUTONOMOUS');

  -- ── 3. 기본 정책 변경: 정책을 따로 배정받지 않은 직원 ──
  perform public.test_login(hr);
  perform public.set_employee_policy(other, fixed_policy);
  perform public.set_default_policy(fixed_policy);
  perform public.test_logout();
  last := pg_temp.last_period(member);
  perform pg_temp.check('기본 정책 변경: 배정 없는 직원은 오늘부터 새 기본 정책',
    pg_temp.periods(member) = 2 and last.effective_from = public.today_kst() and last.policy_id = fixed_policy);
  perform pg_temp.check('기본 정책 변경: 이미 그 정책인 직원은 그대로', pg_temp.periods(other) = 2);

  perform public.test_login(hr);
  perform public.set_default_policy(default_policy);
  perform public.test_logout();
  perform pg_temp.check('기본 정책 되돌리기: 오늘 기간을 지운다', pg_temp.periods(member) = 1);

  -- ── 지난날은 그때 규칙으로 (이력을 직접 만든다: 06-03부터 고정, 그 전은 자율) ──
  insert into public.attendance_records (user_id, date, clock_in_at) values
    (member, date '2026-06-01', timestamptz '2026-06-01 09:05:00+09'),
    (member, date '2026-06-04', timestamptz '2026-06-04 09:05:00+09');
  insert into public.policy_periods (user_id, effective_from, policy_id, type, work_start, grace_minutes)
  values (member, date '2026-06-03', fixed_policy, 'FIXED', '09:00', 0);

  perform public.test_login(member);
  json := public.attendance_range('2026-06-01', '2026-06-07');
  perform pg_temp.check('조회: 기간에 걸친 규칙 둘, 첫 기간의 from은 조회 시작일로 자른다',
    jsonb_array_length(json -> 'policyPeriods') = 2
    and json -> 'policyPeriods' -> 0 = format('{"from": "2026-06-01", "policyId": %s, "type": "AUTONOMOUS"}', default_policy)::jsonb
    and json -> 'policyPeriods' -> 1 = format(
      '{"from": "2026-06-03", "policyId": %s, "type": "FIXED", "workStart": "09:00", "graceMinutes": 0}', fixed_policy)::jsonb);
  perform pg_temp.check('조회: policy는 지금 규칙 (자율)', json -> 'policy' ->> 'type' = 'AUTONOMOUS');

  json := public.attendance_range('2026-06-04', '2026-06-07');
  perform pg_temp.check('조회: 기간 중간부터 보면 그때 규칙 하나',
    jsonb_array_length(json -> 'policyPeriods') = 1
    and json -> 'policyPeriods' -> 0 ->> 'from' = '2026-06-04'
    and json -> 'policyPeriods' -> 0 ->> 'type' = 'FIXED');

  json := public.attendance_range('2026-05-01', '2026-05-31');
  perform pg_temp.check('조회: 바뀌기 전 달은 그때 규칙 하나',
    jsonb_array_length(json -> 'policyPeriods') = 1
    and json -> 'policyPeriods' -> 0 ->> 'type' = 'AUTONOMOUS');

  -- ── 정책을 지워도 지난 규칙은 남는다 ──
  perform public.test_logout();
  insert into public.policies (name, type, core_start, core_end) values ('옛 코어타임', 'CORE_TIME', '10:00', '16:00')
  returning id into old_policy;
  insert into public.policy_periods (user_id, effective_from, policy_id, type, core_start, core_end)
  values (member, date '2026-05-01', old_policy, 'CORE_TIME', '10:00', '16:00');
  perform public.test_login(hr);
  delete from public.policies where id = old_policy;
  perform public.test_logout();
  perform pg_temp.check('정책 삭제: 지난 기간은 내용을 지닌 채 policy_id만 비운다',
    (select policy_id is null and type = 'CORE_TIME' and core_start = '10:00'
     from public.policy_periods where user_id = member and effective_from = date '2026-05-01'));

  -- ── 클라이언트는 직접 읽지 못한다 ──
  perform public.test_login(member);
  perform pg_temp.check('직원: policy_periods 직접 조회 불가',
    public.test_error('select * from public.policy_periods') = '42501');
  perform pg_temp.check('직원: refresh_policy_period 호출 불가',
    public.test_error(format('select public.refresh_policy_period(%s)', member)) = '42501');
  perform public.test_logout();
end $$;

do $$
declare
  failures text := (select string_agg(name, E'\n    ') from test_results where not ok);
begin
  if failures is not null then
    raise exception E'실패한 항목:\n    %', failures;
  end if;
  if (select count(*) from test_results) < 15 then
    raise exception '검사 항목 수가 너무 적음: %', (select count(*) from test_results);
  end if;
end $$;
