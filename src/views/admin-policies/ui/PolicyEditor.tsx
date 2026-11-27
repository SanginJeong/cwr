"use client";

import { useState } from "react";
import { toEnginePolicy, type Policy, type PolicyInfo, type PolicyType } from "@/entities/attendance";
import type { AdminPolicy } from "@/entities/employee";
import { useDeletePolicy, useSavePolicy, useSetDefaultPolicy } from "@/features/policy/manage-policy";
import { cn } from "@/shared/lib/cn";
import { BaseButton } from "@/shared/ui/button";
import { Input } from "@/shared/ui/input";

const TYPES: { type: PolicyType; name: string; desc: string }[] = [
  { type: "AUTONOMOUS", name: "자율", desc: "기록만 있으면 정상" },
  { type: "CORE_TIME", name: "코어타임", desc: "시작 시각까지 출근" },
  { type: "FIXED", name: "고정", desc: "출근 시각 + 유예" },
];

const FIELD_STYLE =
  "h-12 w-full rounded-xl border border-border-primary bg-background-secondary px-3.5 text-lg-regular text-text-primary";

interface PolicyEditorProps {
  /** 없으면 새 정책 */
  policy: AdminPolicy<PolicyInfo> | null;
  /** 다른 정책들의 이름. 같은 이름이 둘이면 구성원 수정 모달·필터에서 구별할 수 없다 */
  otherNames: string[];
  onSaved: (id: number) => void;
  onDeleted: () => void;
}

/** 입력값 → 엔진 Policy. 유효하지 않으면 이유를 돌려준다 (DB CHECK와 같은 규칙) */
const buildPolicy = (form: {
  type: PolicyType;
  coreStart: string;
  coreEnd: string;
  workStart: string;
  graceMinutes: string;
}): { policy: Policy } | { error: string } => {
  if (form.type === "AUTONOMOUS") return { policy: { type: "AUTONOMOUS" } };
  if (form.type === "CORE_TIME") {
    if (!form.coreStart || !form.coreEnd) return { error: "코어타임 시작과 끝을 입력해주세요." };
    if (form.coreStart >= form.coreEnd) return { error: "코어타임 시작은 끝보다 빨라야 해요." };
    return { policy: { type: "CORE_TIME", coreStart: form.coreStart, coreEnd: form.coreEnd } };
  }
  if (!form.workStart) return { error: "출근 시각을 입력해주세요." };
  // 빈 칸은 Number("") = 0이라 따로 본다. 예전에는 유예 0분으로 저장됐다
  if (!form.graceMinutes.trim()) return { error: "유예를 입력해주세요." };
  const grace = Number(form.graceMinutes);
  if (!Number.isInteger(grace) || grace < 0 || grace > 180) return { error: "유예는 0~180분이에요." };
  return { policy: { type: "FIXED", workStart: form.workStart, graceMinutes: grace } };
};

/**
 * 정책 만들기·수정. 유형별 입력을 보여준다.
 * "저장하면 이렇게 바뀌어요" 미리보기는 범위 밖 (roadmap §0, 시뮬레이터)
 */
const PolicyEditor = ({ policy, otherNames, onSaved, onDeleted }: PolicyEditorProps) => {
  const engine = policy ? toEnginePolicy(policy) : null;
  const [name, setName] = useState(policy?.name ?? "");
  const [form, setForm] = useState({
    type: (engine?.type ?? "FIXED") as PolicyType,
    coreStart: engine?.type === "CORE_TIME" ? engine.coreStart : "10:00",
    coreEnd: engine?.type === "CORE_TIME" ? engine.coreEnd : "16:00",
    workStart: engine?.type === "FIXED" ? engine.workStart : "09:00",
    graceMinutes: engine?.type === "FIXED" ? String(engine.graceMinutes) : "10",
  });

  const { mutate: save, isPending: isSaving } = useSavePolicy();
  const { mutate: remove, isPending: isDeleting } = useDeletePolicy();
  const { mutate: makeDefault, isPending: isSettingDefault } = useSetDefaultPolicy();

  const built = buildPolicy(form);
  const normalize = (value: string) => value.trim().toLowerCase();
  const nameError = otherNames.some((other) => normalize(other) === normalize(name))
    ? "이미 있는 정책 이름이에요."
    : undefined;
  const canDelete = policy && !policy.isDefault && policy.assignedCount === 0;
  const set = (key: keyof typeof form) => (value: string) => setForm((f) => ({ ...f, [key]: value }));

  const submit = () => {
    if (!("policy" in built) || !name.trim() || nameError) return;
    save({ id: policy?.id, name, policy: built.policy }, { onSuccess: onSaved });
  };

  return (
    <section
      aria-labelledby="policy-editor-title"
      className="flex-1 min-w-0 rounded-[20px] bg-background-primary p-5 tablet:p-7 flex flex-col gap-6"
    >
      <div className="flex flex-wrap items-baseline justify-between gap-2">
        <h2 id="policy-editor-title" className="text-xl-semibold text-text-primary">
          {policy ? policy.name : "새 정책"}
          {policy?.isDefault && (
            <span className="ml-2 align-middle rounded px-1.5 text-xs-medium bg-brand-secondary text-icon-brand">
              기본
            </span>
          )}
        </h2>
        {policy && <span className="text-sm-medium text-text-default">{policy.employeeCount}명 적용 중</span>}
      </div>

      <Input
        label="이름"
        value={name}
        maxLength={50}
        placeholder="예: 고정 근무 09:00"
        error={nameError}
        onChange={(e) => setName(e.target.value)}
      />

      <fieldset className="flex flex-col gap-2.5">
        <legend className="mb-2.5 text-lg-medium text-text-primary">유형</legend>
        <div className="grid grid-cols-1 tablet:grid-cols-3 gap-2">
          {TYPES.map(({ type, name: typeName, desc }) => (
            <label
              key={type}
              className={cn(
                "flex flex-col gap-1 rounded-[14px] bg-background-secondary p-3.5 cursor-pointer border",
                form.type === type ? "border-2 border-brand-primary" : "border-border-primary",
              )}
            >
              <span className="flex items-center gap-2 text-lg-semibold text-text-primary">
                <input
                  type="radio"
                  name="policy-type"
                  value={type}
                  checked={form.type === type}
                  onChange={() => set("type")(type)}
                  className="accent-brand-primary"
                />
                {typeName}
              </span>
              <span className="text-xs-regular text-text-default">{desc}</span>
            </label>
          ))}
        </div>
      </fieldset>

      {form.type === "CORE_TIME" && (
        <div className="grid grid-cols-2 gap-4">
          <label className="flex flex-col gap-2 text-md-medium text-text-primary">
            코어타임 시작
            <input
              type="time"
              className={FIELD_STYLE}
              value={form.coreStart}
              onChange={(e) => set("coreStart")(e.target.value)}
            />
          </label>
          <label className="flex flex-col gap-2 text-md-medium text-text-primary">
            코어타임 끝
            <input
              type="time"
              className={FIELD_STYLE}
              value={form.coreEnd}
              onChange={(e) => set("coreEnd")(e.target.value)}
            />
          </label>
        </div>
      )}
      {form.type === "FIXED" && (
        <div className="grid grid-cols-2 gap-4">
          <label className="flex flex-col gap-2 text-md-medium text-text-primary">
            출근 시각
            <input
              type="time"
              className={FIELD_STYLE}
              value={form.workStart}
              onChange={(e) => set("workStart")(e.target.value)}
            />
          </label>
          <label className="flex flex-col gap-2 text-md-medium text-text-primary">
            유예 (분)
            <input
              type="number"
              min={0}
              max={180}
              className={FIELD_STYLE}
              value={form.graceMinutes}
              onChange={(e) => set("graceMinutes")(e.target.value)}
            />
          </label>
        </div>
      )}

      {"error" in built && <p className="text-md-regular text-status-danger">{built.error}</p>}
      {policy && (
        <p className="text-sm-regular text-text-default">
          저장하면 이 정책을 쓰는 직원에게 오늘부터 적용돼요. 어제까지의 판정은 그대로예요.
        </p>
      )}

      <div className="flex flex-wrap items-center justify-between gap-2">
        <div className="flex gap-2">
          {policy && !policy.isDefault && (
            <button
              type="button"
              disabled={isSettingDefault}
              onClick={() => makeDefault(policy.id)}
              className="h-12 px-4 rounded-xl border border-border-secondary text-md-semibold text-text-secondary hover:bg-background-tertiary disabled:opacity-50"
            >
              기본 정책으로
            </button>
          )}
          {policy && !policy.isDefault && (
            <button
              type="button"
              disabled={!canDelete || isDeleting}
              title={canDelete ? undefined : "배정된 직원이 있으면 지울 수 없어요"}
              onClick={() => remove(policy.id, { onSuccess: onDeleted })}
              className="h-12 px-4 rounded-xl text-md-semibold text-status-danger hover:bg-background-tertiary disabled:opacity-40"
            >
              삭제
            </button>
          )}
        </div>
        <BaseButton
          variant="solid"
          size="large"
          className="w-auto px-6"
          onClick={submit}
          disabled={isSaving || !name.trim() || !!nameError || "error" in built}
        >
          {isSaving ? "저장 중..." : "저장하기"}
        </BaseButton>
      </div>
    </section>
  );
};

export default PolicyEditor;
