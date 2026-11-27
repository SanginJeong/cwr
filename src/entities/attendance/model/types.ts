import type { DayRecord, Policy } from "../lib/policy-engine";
import type { UserRole } from "@/shared/api/types/UserType";

/** policy_json (supabase/migrations/..._attendance.sql). 엔진의 Policy에 표시용 필드를 더한 모양 */
export type PolicyInfo = Policy & { id: number; name: string; isDefault: boolean };

/**
 * policy_period_json. 이 날(from)부터 다음 기간 전날까지 적용된 규칙 (ADR-009).
 * policyId는 그 규칙을 낳은 정책. 정책이 지워졌으면 null (규칙 내용은 남는다)
 */
export type PolicyPeriod = Policy & { from: string; policyId: number | null };

/** attendance_range RPC 응답. records는 엔진 입력 그대로 (KST naive ISO, 승인된 휴가만 LEAVE) */
export interface AttendanceRange {
  userId: number;
  /** 입사일 "YYYY-MM-DD". 이전 날짜는 판정하지 않는다 */
  hiredOn: string;
  /** 지금 규칙 (머리말, 오늘 판정, 정책 이름 표시) */
  policy: PolicyInfo;
  /**
   * 조회 기간에 걸친 규칙들, from 오름차순. 첫 기간의 from은 조회 시작일. 지난날은 그때 규칙으로 판정한다.
   * 마이그레이션(20261127000001_policy_periods)을 적용하기 전의 서버는 주지 않는다
   */
  policyPeriods?: PolicyPeriod[];
  records: DayRecord[];
  /** 서버의 KST 날짜 "YYYY-MM-DD". 엔진의 기준 날짜로 쓴다 (브라우저 시계를 믿지 않는다) */
  today: string;
}

export interface TeamMemberAttendance extends Omit<AttendanceRange, "today"> {
  userName: string;
  role: UserRole;
}

/** team_attendance_range RPC 응답. 퇴사자는 빠져 있다 */
export interface TeamAttendanceRange {
  today: string;
  members: TeamMemberAttendance[];
}

/** clock_in / clock_out 응답 */
export interface AttendanceRecord {
  date: string;
  clockInAt: string;
  clockOutAt: string | null;
}

export type LeaveStatus = "PENDING" | "APPROVED" | "REJECTED";

/** leave_request_json */
export interface LeaveRequest {
  id: number;
  userId: number;
  date: string;
  status: LeaveStatus;
  reason: string | null;
  decidedBy: number | null;
  decidedAt: string | null;
  createdAt: string;
}

/** review_leave_requests RPC 항목 (휴가 승인 화면) */
export interface ReviewLeaveRequest extends Omit<LeaveRequest, "decidedBy"> {
  userName: string;
  userImage: string | null;
  decidedByName: string | null;
  /** 신청자의 소속 팀 이름 */
  teams: string[];
  /** 신청자와 같은 팀에 있는 다른 사람의 같은 날 휴가 (대기·승인) */
  overlaps: { userName: string; status: Extract<LeaveStatus, "PENDING" | "APPROVED"> }[];
}

/** team_leave_calendar RPC 응답 */
export interface TeamLeaveCalendar {
  today: string;
  leaves: {
    id: number;
    date: string;
    userId: number;
    userName: string;
    status: Extract<LeaveStatus, "PENDING" | "APPROVED">;
  }[];
}
