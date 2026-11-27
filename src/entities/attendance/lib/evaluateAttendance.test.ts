import { describe, expect, it } from "vitest";
import { evaluateAttendance, summarizeAttendance, toEnginePolicy } from "./evaluateAttendance";
import type { AttendanceRange } from "../model/types";

// attendance_range RPC 응답 예시 (2026-06-01 월 ~ 06-07 일)
const range: AttendanceRange = {
  userId: 1,
  hiredOn: "2026-05-01",
  policy: { id: 2, name: "9시 고정", isDefault: false, type: "FIXED", workStart: "09:00", graceMinutes: 10 },
  policyPeriods: [{ from: "2026-06-01", policyId: 2, type: "FIXED", workStart: "09:00", graceMinutes: 10 }],
  records: [
    { date: "2026-06-01", kind: "WORK", clockInAt: "2026-06-01T09:05:00", clockOutAt: "2026-06-01T18:00:00" },
    { date: "2026-06-02", kind: "WORK", clockInAt: "2026-06-02T09:30:00", clockOutAt: null },
    { date: "2026-06-03", kind: "LEAVE", clockInAt: null, clockOutAt: null },
  ],
  today: "2026-06-05",
};

describe("toEnginePolicy", () => {
  it("표시용 필드(id, name, isDefault)를 뗀다", () => {
    expect(toEnginePolicy(range.policy)).toEqual({ type: "FIXED", workStart: "09:00", graceMinutes: 10 });
    expect(toEnginePolicy({ id: 1, name: "자율", isDefault: true, type: "AUTONOMOUS" })).toEqual({
      type: "AUTONOMOUS",
    });
    expect(
      toEnginePolicy({
        id: 3,
        name: "코어",
        isDefault: false,
        type: "CORE_TIME",
        coreStart: "10:00",
        coreEnd: "16:00",
      }),
    ).toEqual({ type: "CORE_TIME", coreStart: "10:00", coreEnd: "16:00" });
  });
});

describe("evaluateAttendance", () => {
  it("RPC 응답 그대로 엔진에 넣어 일별 판정을 만든다", () => {
    expect(evaluateAttendance(range, "2026-06-01", "2026-06-07", range.today)).toEqual([
      { date: "2026-06-01", status: "ON_TIME" },
      { date: "2026-06-02", status: "LATE" },
      { date: "2026-06-03", status: "LEAVE" },
      { date: "2026-06-04", status: "ABSENT" },
      { date: "2026-06-05", status: null }, // 오늘, 출근 전
      { date: "2026-06-06", status: null },
      { date: "2026-06-07", status: null },
    ]);
  });

  it("규칙만 바꾸면 같은 기록도 다르게 판정된다 (판정을 저장하지 않는 이유)", () => {
    const autonomous = { ...range, policyPeriods: [{ from: "2026-06-01", policyId: 1, type: "AUTONOMOUS" as const }] };
    expect(evaluateAttendance(autonomous, "2026-06-02", "2026-06-02", range.today)).toEqual([
      { date: "2026-06-02", status: "ON_TIME" },
    ]);
  });
});

describe("정책 적용 기간 (ADR-009)", () => {
  // 06-01·06-02 출근 09:05·09:30. 06-02부터 유예 0분으로 바뀌었다
  const changed = {
    ...range,
    policyPeriods: [
      { from: "2026-06-01", policyId: 2, type: "FIXED" as const, workStart: "09:00", graceMinutes: 10 },
      { from: "2026-06-02", policyId: 2, type: "FIXED" as const, workStart: "09:00", graceMinutes: 0 },
    ],
  };

  it("날짜마다 그날 적용된 규칙으로 판정한다 — 바뀌기 전날은 예전 규칙 그대로", () => {
    const strict = { ...range, records: [{ ...range.records[0], clockInAt: "2026-06-01T09:05:00" }] };
    // 06-01 09:05 출근: 유예 10분이던 날이라 정상. 06-02부터의 유예 0분이 거슬러 올라가지 않는다
    expect(
      evaluateAttendance({ ...strict, policyPeriods: changed.policyPeriods }, "2026-06-01", "2026-06-01", range.today),
    ).toEqual([{ date: "2026-06-01", status: "ON_TIME" }]);
    // 같은 기록에 처음부터 유예 0분이었다면 지각
    expect(
      evaluateAttendance(
        { ...strict, policyPeriods: [changed.policyPeriods[1]].map((p) => ({ ...p, from: "2026-06-01" })) },
        "2026-06-01",
        "2026-06-01",
        range.today,
      ),
    ).toEqual([{ date: "2026-06-01", status: "LATE" }]);
  });

  it("기간이 여러 개여도 날짜 순서대로 빠짐없이 한 번씩", () => {
    expect(evaluateAttendance(changed, "2026-06-01", "2026-06-07", range.today)).toEqual([
      { date: "2026-06-01", status: "ON_TIME" },
      { date: "2026-06-02", status: "LATE" },
      { date: "2026-06-03", status: "LEAVE" },
      { date: "2026-06-04", status: "ABSENT" },
      { date: "2026-06-05", status: null },
      { date: "2026-06-06", status: null },
      { date: "2026-06-07", status: null },
    ]);
  });

  it("조회 기간 밖의 기간은 무시한다 (끝 경계: 다음 기간 시작 전날까지)", () => {
    expect(evaluateAttendance(changed, "2026-06-01", "2026-06-01", range.today)).toEqual([
      { date: "2026-06-01", status: "ON_TIME" },
    ]);
    expect(evaluateAttendance(changed, "2026-06-02", "2026-06-02", range.today)).toEqual([
      { date: "2026-06-02", status: "LATE" },
    ]);
  });

  it("첫 기간 전이나 규칙이 없는 날은 판정하지 않는다 (null)", () => {
    const late = { ...range, policyPeriods: [{ ...range.policyPeriods![0], from: "2026-06-03" }] };
    expect(evaluateAttendance(late, "2026-06-01", "2026-06-03", range.today)).toEqual([
      { date: "2026-06-01", status: null },
      { date: "2026-06-02", status: null },
      { date: "2026-06-03", status: "LEAVE" },
    ]);
    expect(evaluateAttendance({ ...range, policyPeriods: [] }, "2026-06-01", "2026-06-02", range.today)).toEqual([
      { date: "2026-06-01", status: null },
      { date: "2026-06-02", status: null },
    ]);
  });
});

describe("policyPeriods가 없는 응답 (마이그레이션 전 서버)", () => {
  it("지금 정책 하나로 기간 전체를 판정한다", () => {
    const legacy = { ...range, policyPeriods: undefined };
    expect(evaluateAttendance(legacy, "2026-06-01", "2026-06-02", range.today)).toEqual([
      { date: "2026-06-01", status: "ON_TIME" },
      { date: "2026-06-02", status: "LATE" },
    ]);
  });
});

describe("입사일", () => {
  it("입사 전 평일은 결근이 아니라 판정 대상 아님 (null)", () => {
    const newcomer = { ...range, hiredOn: "2026-06-04" };
    expect(evaluateAttendance(newcomer, "2026-06-01", "2026-06-05", range.today)).toEqual([
      { date: "2026-06-01", status: null },
      { date: "2026-06-02", status: null },
      { date: "2026-06-03", status: null },
      { date: "2026-06-04", status: "ABSENT" }, // 입사일부터 판정
      { date: "2026-06-05", status: null }, // 오늘, 출근 전
    ]);
  });
});

describe("summarizeAttendance", () => {
  it("상태별 일수를 세고 판정 대상이 아닌 날은 뺀다", () => {
    const evaluations = evaluateAttendance(range, "2026-06-01", "2026-06-07", range.today);
    expect(summarizeAttendance(evaluations)).toEqual({ ON_TIME: 1, LATE: 1, ABSENT: 1, LEAVE: 1 });
  });

  it("빈 구간은 모두 0", () => {
    expect(summarizeAttendance([])).toEqual({ ON_TIME: 0, LATE: 0, ABSENT: 0, LEAVE: 0 });
  });
});
