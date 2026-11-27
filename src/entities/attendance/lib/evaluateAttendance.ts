import { evaluateRange, type AttendanceStatus, type DailyEvaluation, type Policy } from "./policy-engine";
import type { AttendanceRange, PolicyInfo, PolicyPeriod } from "../model/types";

/** 표시용 필드(id, name, from …)를 떼고 엔진이 받는 Policy만 남긴다 */
export const toEnginePolicy = (policy: PolicyInfo | PolicyPeriod): Policy => {
  switch (policy.type) {
    case "AUTONOMOUS":
      return { type: "AUTONOMOUS" };
    case "CORE_TIME":
      return { type: "CORE_TIME", coreStart: policy.coreStart, coreEnd: policy.coreEnd };
    case "FIXED":
      return { type: "FIXED", workStart: policy.workStart, graceMinutes: policy.graceMinutes };
  }
};

/** "YYYY-MM-DD" + n일. UTC로 계산해 실행 환경 타임존과 무관하다 */
const addDays = (date: string, n: number) => {
  const d = new Date(`${date}T00:00:00Z`);
  d.setUTCDate(d.getUTCDate() + n);
  return d.toISOString().slice(0, 10);
};

/**
 * attendance_range 응답을 [from, to] 일별 판정으로 바꾼다.
 * 판정은 저장하지 않고 화면에서 매번 계산한다 (ADR-007). 기준 날짜는 서버가 준 today.
 * 날짜마다 그날 적용된 규칙으로 판정한다 (ADR-009): 규칙 기간마다 엔진을 한 번씩 부른다. 엔진은 기간을 모른다.
 * 입사일 전은 판정 대상이 아니다 (null). 엔진은 입사일을 모르므로 여기서 거른다
 */
export const evaluateAttendance = (
  range: Pick<AttendanceRange, "records" | "policy" | "policyPeriods" | "hiredOn">,
  from: string,
  to: string,
  today: string,
): DailyEvaluation[] => {
  // 20261127000001_policy_periods 전의 서버는 policyPeriods를 주지 않는다. 그때는 예전처럼 지금 정책 하나로
  const periods = range.policyPeriods ?? [{ ...range.policy, from, policyId: range.policy.id }];
  const evaluations: DailyEvaluation[] = [];
  // 첫 기간 전(규칙이 없는 날)은 판정하지 않는다. 서버가 첫 기간의 from을 조회 시작일로 맞춰 주므로 보통 없다
  for (let date = from; date <= to && (periods.length === 0 || date < periods[0].from); date = addDays(date, 1)) {
    evaluations.push({ date, status: null });
  }
  periods.forEach((period, i) => {
    const lastDay = periods[i + 1] ? addDays(periods[i + 1].from, -1) : to;
    const segmentFrom = period.from > from ? period.from : from;
    const segmentTo = lastDay < to ? lastDay : to;
    if (segmentFrom > segmentTo) return;
    evaluations.push(...evaluateRange(range.records, toEnginePolicy(period), segmentFrom, segmentTo, today));
  });
  return evaluations.map((evaluation) =>
    evaluation.date < range.hiredOn ? { date: evaluation.date, status: null } : evaluation,
  );
};

export type AttendanceSummary = Record<AttendanceStatus, number>;

/** 상태별 일수. 판정 대상이 아닌 날(주말, 오늘 출근 전, 미래)은 세지 않는다 */
export const summarizeAttendance = (evaluations: DailyEvaluation[]): AttendanceSummary => {
  const summary: AttendanceSummary = { ON_TIME: 0, LATE: 0, ABSENT: 0, LEAVE: 0 };
  for (const { status } of evaluations) {
    if (status) summary[status] += 1;
  }
  return summary;
};
