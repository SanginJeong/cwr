import {
  ROLES,
  countIn,
  deleteAccount,
  expect,
  setAccount,
  hasPastWeekdayThisMonth,
  memberPanel,
  openTeamPage,
  reseedBeforeAll,
  reviewRowOf,
  storageStatePath,
  submitLoginForm,
  test,
  toast,
} from "../support";
import type { Page } from "@playwright/test";

// 로드맵 2 §2-4
test.describe.configure({ mode: "serial" });
test.use({ storageState: storageStatePath("hr") });
reseedBeforeAll();

const memberRows = (page: Page) => page.getByRole("region", { name: "구성원 목록" }).locator("tbody tr");
const policyCard = (page: Page, name: string) =>
  page.getByRole("list", { name: "정책 목록" }).getByRole("button").filter({ hasText: name });

/** 구성원 관리에서 그 사람의 "정보 수정" 모달을 연다 */
const openEditModal = async (page: Page, name: string) => {
  await page.goto("/admin/members");
  await page.getByLabel("이름 및 이메일 검색").fill(name);
  await page.getByRole("button", { name: `${name} 메뉴` }).click();
  await page.getByRole("button", { name: "정보 수정" }).click();
  return page.getByRole("dialog");
};

test("H1 구성원 목록: 재직 수, 시드 계정, 검색과 필터", async ({ page }) => {
  await page.goto("/admin/members");
  const header = page.getByText(/^재직 \d+명/);
  const active = await countIn(header);
  expect(active).toBeGreaterThanOrEqual(30);
  const rows = memberRows(page);
  await expect(rows).toHaveCount(active);
  for (const email of ["hr@coworkers.test", "leader@coworkers.test", "employee@coworkers.test"]) {
    await expect(rows.filter({ hasText: email })).toHaveCount(1);
  }

  const search = page.getByLabel("이름 및 이메일 검색");
  await search.fill("doyun");
  await expect(rows).toHaveCount(1);
  await expect(rows).toContainText("최도윤");
  await search.fill("최도윤");
  await expect(rows).toContainText("doyun.choi@coworkers.test");
  await search.fill("");

  await page.getByRole("button", { name: "팀", exact: true }).click();
  await page.getByRole("option", { name: "디자인팀" }).click();
  await expect(rows).toHaveCount(6);
  await expect(rows.filter({ hasNotText: "디자인팀" })).toHaveCount(0);
  await page.getByRole("button", { name: "팀", exact: true }).click();
  await page.getByRole("option", { name: "팀 전체" }).click();

  await page.getByRole("button", { name: "근태 정책" }).click();
  await page.getByRole("option", { name: "코어타임 10–16" }).click();
  await expect(rows.first()).toBeVisible();
  await expect(rows.filter({ hasNotText: "코어타임 10–16" })).toHaveCount(0);
});

test("H4 배정된 직원이 있는 정책은 지울 수 없다", async ({ page }) => {
  await page.goto("/admin/policies");
  await policyCard(page, "코어타임 10–16").click();
  const remove = page.getByRole("button", { name: "삭제" });
  await expect(remove).toBeDisabled();
  await expect(remove).toHaveAttribute("title", "배정된 직원이 있으면 지울 수 없어요");
});

test("H7 인사담당자의 휴가 승인은 회사 전체", async ({ page }) => {
  // 시드의 대기: 개발팀 박지민·최도윤·김하늘, 디자인팀 서지호, 마케팅팀 권도현, 영업팀 고은채
  await page.goto("/admin/approvals");
  for (const name of ["박지민", "김하늘", "서지호", "권도현", "고은채"]) {
    await expect(reviewRowOf(page, name).first()).toBeVisible();
  }
});

test("H2 정책을 바꾸면 오늘부터 적용되고 지난 판정은 그대로", async ({ page }) => {
  // 05:00 고정·유예 0분이면 출근은 모두 지각이다. 예전에는 지난 기록까지 다시 판정돼 이번 달 정상이 0이 됐다.
  // 이제 바뀐 규칙은 오늘부터만 적용된다 (ADR-009). 오늘 이미 출근했다면 그 하루만 정상 → 지각으로 바뀔 수 있다
  const countOf = (text: string, label: string) => Number(text.match(new RegExp(`${label} (\\d+)`))?.[1] ?? 0);
  const policyName = `E2E 05시 고정 ${Date.now()}`;
  await page.goto("/admin/policies");
  await page.getByRole("button", { name: "새 정책" }).click();
  await page.getByLabel("이름", { exact: true }).fill(policyName);
  // "고정" 유형 카드 설명("출근 시각 + 유예")에도 같은 글자가 있어서 정확히 일치하는 라벨만
  await page.getByLabel("출근 시각", { exact: true }).fill("05:00");
  await page.getByLabel("유예 (분)", { exact: true }).fill("0");
  await page.getByRole("button", { name: "저장하기" }).click();
  await expect(toast(page, "정책을 저장했어요")).toBeVisible();

  await page.goto("/admin/members");
  await page.getByLabel("이름 및 이메일 검색").fill("박지민");
  const row = page.getByRole("row").filter({ hasText: "employee@coworkers.test" });
  await expect(row).toBeVisible();
  const before = await row.innerText();

  await page.getByRole("button", { name: "박지민 메뉴" }).click();
  await page.getByRole("button", { name: "정보 수정" }).click();
  const dialog = page.getByRole("dialog");
  await expect(dialog.getByText("오늘부터 적용돼요. 어제까지의 판정은 그대로예요.")).toBeVisible();
  await dialog.getByLabel("근태 정책").selectOption({ label: policyName });
  await dialog.getByRole("button", { name: "저장하기" }).click();
  await expect(toast(page, "정보를 저장했어요")).toBeVisible();

  await expect(row).toContainText(policyName);
  const after = await row.innerText();
  // 이번 달에 지난 평일이 있어야 판정할 기록이 있다 (매월 첫 평일에는 "기록 없음")
  if (hasPastWeekdayThisMonth()) {
    expect(countOf(after, "정상")).toBeGreaterThanOrEqual(countOf(before, "정상") - 1);
    expect(countOf(after, "지각")).toBeLessThanOrEqual(countOf(before, "지각") + 1);
  }
});

test("H3 기본 정책을 바꾸면 적용 인원이 다시 계산된다", async ({ page }) => {
  await page.goto("/admin/policies");
  const auto = policyCard(page, "자율 출퇴근");
  const fixed = policyCard(page, "고정 근무 09:00");
  await expect(auto).toContainText("기본");
  const autoBefore = await countIn(auto);
  const fixedBefore = await countIn(fixed);

  const makeDefault = async (card: typeof auto) => {
    await card.click();
    await page.getByRole("button", { name: "기본 정책으로" }).click();
    await expect(toast(page, "기본 정책을 바꿨어요").first()).toBeVisible();
    await expect(card).toContainText("기본");
  };

  // 정책을 따로 정하지 않은 직원(시드: 디자인팀)이 새 기본 정책으로 옮겨 간다
  await makeDefault(fixed);
  await expect.poll(() => countIn(fixed)).toBeGreaterThan(fixedBefore);
  expect((await countIn(fixed)) + (await countIn(auto))).toBe(autoBefore + fixedBefore);

  await makeDefault(auto);
  await expect.poll(() => countIn(auto)).toBe(autoBefore);
  expect(await countIn(fixed)).toBe(fixedBefore);
});

test("H5 팀 역할을 팀장으로 바꾸면 팀 페이지에 팀장 배지", async ({ page }) => {
  const setRole = async (role: "ADMIN" | "MEMBER", text: string) => {
    const dialog = await openEditModal(page, "최도윤");
    await dialog.getByLabel("개발팀 역할").selectOption(role);
    // 팀 배정은 저장 버튼 없이 바로 반영된다. 모달 뒤의 표가 새로 그려질 때까지 기다린다
    await expect(memberRows(page).filter({ hasText: "doyun.choi@coworkers.test" })).toContainText(text);
    await dialog.getByRole("button", { name: "닫기" }).click();
  };
  const member = memberPanel(page).getByRole("listitem").filter({ hasText: "최도윤" });

  await setRole("ADMIN", "개발팀 · 팀장");
  await openTeamPage(page, "개발팀");
  await expect(member).toContainText("팀장");

  await setRole("MEMBER", "개발팀 · 직원");
  await openTeamPage(page, "개발팀");
  await expect(member).toBeVisible();
  await expect(member).not.toContainText("팀장");
});

test("H8 이미지 없이 만든 팀의 수정 페이지가 에러 없이 열리고 이름이 채워져 있다", { tag: "@p2" }, async ({ page }) => {
  // 회귀 2건: 기본 이미지(dicebear) 호스트가 next/image 설정에 없어 수정 페이지가 깨짐, 직접 접근하면 이름 칸이 빔
  const errors: string[] = [];
  page.on("pageerror", (error) => errors.push(error.message));
  const name = `E2E 팀 ${Date.now() % 100000}`;

  await page.goto("/teams/new");
  await page.getByLabel("팀 이름").fill(name);
  await page.getByRole("button", { name: "생성하기" }).click();
  await expect(toast(page, "팀 생성 완료")).toBeVisible();
  await expect(page).toHaveURL(/\/teams\/\d+$/);
  const teamUrl = page.url();

  await page.goto(`${teamUrl}/edit`);
  await expect(page.getByLabel("팀 이름")).toHaveValue(name);
  await expect(page.getByRole("button", { name: "수정하기" })).toBeVisible();
  expect(errors).toEqual([]);

  // 정리: 만든 팀을 지운다
  await page.goto(teamUrl);
  await page.getByRole("button", { name: "팀 설정" }).click();
  await page.getByRole("button", { name: "삭제하기" }).click();
  await page.getByRole("dialog").getByRole("button", { name: "삭제하기" }).click();
  await expect(toast(page, "팀을 성공적으로 삭제")).toBeVisible();
});

test("H11 재직 상태·소속 없음 필터, 내 행에는 퇴사 처리가 없다", async ({ page }) => {
  await page.goto("/admin/members");
  const rows = memberRows(page);
  await expect(rows.first()).toBeVisible();
  const filter = async (label: string, option: string) => {
    await page.getByRole("button", { name: label, exact: true }).click();
    await page.getByRole("option", { name: option, exact: true }).click();
  };

  // 시드의 인사담당자(이서연)는 팀이 없다
  await filter("팀", "소속 없음");
  await expect(rows.filter({ hasText: ROLES.hr.email })).toHaveCount(1);
  await expect(rows.filter({ hasNotText: "소속 없음" })).toHaveCount(0);
  await filter("팀", "팀 전체");

  // 퇴사 필터에는 퇴사자만, 메뉴는 복직. 시드에는 퇴사자가 없어 한 명을 잠시 퇴사로 바꾼다
  const resigned = "haeun.noh@coworkers.test";
  await setAccount(resigned, { active: false });
  try {
    await page.reload();
    await expect(rows.filter({ hasText: resigned })).toHaveCount(0);
    await filter("재직 상태", "퇴사");
    await expect(rows).toHaveCount(1);
    await expect(rows).toContainText("노하은");
    await page.getByRole("button", { name: "노하은 메뉴" }).click();
    await expect(page.getByRole("button", { name: "복직" })).toBeVisible();
    await expect(page.getByRole("button", { name: "퇴사 처리" })).toHaveCount(0);
    await page.keyboard.press("Escape");
  } finally {
    await setAccount(resigned, { active: true });
  }
  await page.reload();

  await page.getByRole("button", { name: `${ROLES.hr.name} 메뉴` }).click();
  await expect(page.getByRole("button", { name: "정보 수정" })).toBeVisible();
  await expect(page.getByRole("button", { name: "퇴사 처리" })).toHaveCount(0);
});

test("H10 이미 있는 이메일·이름으로는 등록할 수 없고 입력란에 이유가 보인다", async ({ page }) => {
  await page.goto("/admin/members");
  await page.getByRole("button", { name: "직원 추가" }).click();
  const dialog = page.getByRole("dialog");
  const name = dialog.getByLabel("이름", { exact: true });
  const email = dialog.getByLabel("이메일 (로그인 아이디)");
  const submit = dialog.getByRole("button", { name: "추가하기" });

  await name.fill(`E2E 중복 ${Date.now() % 100000}`);
  await email.fill(ROLES.employee.email);
  await submit.click();
  await expect(dialog.getByText("이미 등록된 이메일입니다.")).toBeVisible();
  await expect(email).toHaveAttribute("aria-invalid", "true");

  await name.fill(ROLES.employee.name);
  await email.fill(`e2e-dup-${Date.now()}@coworkers.test`);
  await submit.click();
  await expect(dialog.getByText("이미 사용중인 이름입니다.")).toBeVisible();
  await expect(name).toHaveAttribute("aria-invalid", "true");
});

test("H9 직원 추가 → 임시 비밀번호로 로그인, 목록에 팀과 함께 보인다", async ({ page, browser }) => {
  const stamp = Date.now() % 1_000_000;
  const nickname = `E2E 신입 ${stamp}`;
  const email = `e2e-new-${stamp}@coworkers.test`;
  try {
    await page.goto("/admin/members");
    const before = await countIn(page.getByText(/^재직 \d+명/));
    await page.getByRole("button", { name: "직원 추가" }).click();
    const dialog = page.getByRole("dialog");
    await dialog.getByLabel("이름", { exact: true }).fill(nickname);
    await dialog.getByLabel("이메일 (로그인 아이디)").fill(email);
    await dialog.getByRole("combobox", { name: "팀", exact: true }).selectOption({ label: "디자인팀" });
    await dialog.getByRole("button", { name: "추가하기" }).click();

    await expect(dialog.getByText(`${nickname}님을 등록했어요`)).toBeVisible();
    const password = (await dialog.locator("code").innerText()).trim();
    expect(password).toMatch(/^\S{12}$/);
    await dialog.getByRole("button", { name: "확인" }).click();

    await expect(page.getByText(/^재직 \d+명/)).toContainText(`재직 ${before + 1}명`);
    await page.getByLabel("이름 및 이메일 검색").fill(email);
    await expect(memberRows(page)).toHaveCount(1);
    await expect(memberRows(page)).toContainText("디자인팀 · 직원");

    // 새 브라우저(로그인 안 됨)에서 임시 비밀번호로 로그인
    const context = await browser.newContext({ storageState: { cookies: [], origins: [] } });
    const newcomer = await context.newPage();
    await submitLoginForm(newcomer, email, password);
    await expect(newcomer).toHaveURL(/\/attendance$/);
    await context.close();
  } finally {
    await deleteAccount(email);
  }
});

test("H12 정책 만들기 → 수정 → 삭제, 저장 직후 편집기가 다른 정책으로 튀지 않는다", async ({ page }) => {
  const name = `E2E 정책 ${Date.now()}`;
  const editor = page.locator('[aria-labelledby="policy-editor-title"]');
  const heading = page.locator("#policy-editor-title");
  await page.goto("/admin/policies");
  await expect(policyCard(page, "자율 출퇴근")).toBeVisible();

  await page.getByRole("button", { name: "새 정책" }).click();
  await page.getByLabel("이름", { exact: true }).fill(name);
  await page.getByRole("radio", { name: /^자율/ }).check();
  // 회귀: 저장 직후 목록을 다시 받기 전까지 편집기가 첫 정책(기본 정책)의 폼으로 바뀌었다
  await page.evaluate(() => {
    const seen: string[] = [];
    (window as unknown as { __headings: string[] }).__headings = seen;
    new MutationObserver(() => {
      const text = document.getElementById("policy-editor-title")?.firstChild?.textContent;
      if (text && seen.at(-1) !== text) seen.push(text);
    }).observe(document.body, { subtree: true, childList: true, characterData: true });
  });
  await page.getByRole("button", { name: "저장하기" }).click();
  await expect(toast(page, "정책을 저장했어요")).toBeVisible();
  await expect(heading).toContainText(name);
  await expect(policyCard(page, name)).toHaveAttribute("aria-pressed", "true");
  const headings = await page.evaluate(() => (window as unknown as { __headings: string[] }).__headings);
  expect(headings.filter((h) => h !== "새 정책" && h !== name)).toEqual([]);

  // 유형을 바꾸면 그 유형의 칸이 저장된다. 유형 라디오의 이름에는 설명("시작 시각까지 출근")도 붙는다
  await editor.getByRole("radio", { name: /^코어타임/ }).check();
  await editor.getByLabel("코어타임 시작", { exact: true }).fill("11:00");
  await editor.getByRole("button", { name: "저장하기" }).click();
  await expect(toast(page, "정책을 저장했어요").first()).toBeVisible();
  await page.reload();
  await policyCard(page, name).click();
  await expect(editor.getByRole("radio", { name: /^코어타임/ })).toBeChecked();
  await expect(editor.getByLabel("코어타임 시작", { exact: true })).toHaveValue("11:00");

  // 아무도 쓰지 않는 정책은 지울 수 있고, 지우면 기본 정책으로 돌아간다
  await editor.getByRole("button", { name: "삭제" }).click();
  await expect(toast(page, "정책을 지웠어요")).toBeVisible();
  await expect(policyCard(page, name)).toHaveCount(0);
  await expect(heading).toContainText("자율 출퇴근");
});

test("H13 유예를 비우거나 이미 있는 이름이면 저장할 수 없다", async ({ page }) => {
  await page.goto("/admin/policies");
  await page.getByRole("button", { name: "새 정책" }).click();
  const save = page.getByRole("button", { name: "저장하기" });

  // 회귀: 빈 칸이 Number("") = 0으로 읽혀 유예 0분으로 저장됐다
  await page.getByLabel("이름", { exact: true }).fill(`E2E 유예 ${Date.now()}`);
  await page.getByLabel("유예 (분)", { exact: true }).fill("");
  await expect(page.getByText("유예를 입력해주세요.")).toBeVisible();
  await expect(save).toBeDisabled();
  await page.getByLabel("유예 (분)", { exact: true }).fill("10");
  await expect(save).toBeEnabled();

  // 회귀: 같은 이름의 정책이 둘 생겨 구성원 수정 모달·필터에서 구별할 수 없었다 (앞뒤 공백·대소문자 무시)
  const nameInput = page.getByLabel("이름", { exact: true });
  await nameInput.fill(" 고정 근무 09:00 ");
  await expect(page.getByText("이미 있는 정책 이름이에요.")).toBeVisible();
  await expect(nameInput).toHaveAttribute("aria-invalid", "true");
  await expect(save).toBeDisabled();

  // 자기 이름은 그대로 저장할 수 있다
  await policyCard(page, "고정 근무 09:00").click();
  await expect(page.getByText("이미 있는 정책 이름이에요.")).toHaveCount(0);
  await expect(save).toBeEnabled();
});
