---
name: 스터디메이트 디자인
description: 스터디 매니저(보호자)와 학생 웹앱이 쓰는 흰 바탕·차분한 보라 디자인 시스템
colors:
  primary: "#6863b8"
  primary-hover: "#57529f"
  primary-soft: "#eeeefb"
  ink: "#18181b"
  neutral-bg: "#ffffff"
  surface-2: "#f6f6f9"
  line: "#ebebf0"
  text: "#111114"
  muted: "#686872"
  ok: "#277a4a"
  warn: "#a35a12"
  bad: "#cd2f34"
typography:
  body:
    fontFamily: "-apple-system, 'Apple SD Gothic Neo', Pretendard, 'Noto Sans KR', 'Segoe UI', sans-serif"
    fontSize: "16px"
    fontWeight: 400
    lineHeight: 1.55
  page-title:
    fontFamily: "-apple-system, 'Apple SD Gothic Neo', Pretendard, 'Noto Sans KR', 'Segoe UI', sans-serif"
    fontSize: "1.95rem"
    fontWeight: 700
    lineHeight: 1.3
    letterSpacing: "-0.035em"
rounded:
  sm: "10px"
  md: "12px"
  lg: "14px"
  pill: "999px"
spacing:
  sm: "8px"
  md: "14px"
  lg: "20px"
components:
  button-primary:
    backgroundColor: "{colors.ink}"
    textColor: "{colors.neutral-bg}"
    rounded: "{rounded.pill}"
    padding: "9px 18px"
  button-primary-hover:
    backgroundColor: "#2e2e33"
  button-accent:
    backgroundColor: "{colors.primary}"
    textColor: "{colors.neutral-bg}"
    rounded: "{rounded.pill}"
  button-accent-hover:
    backgroundColor: "{colors.primary-hover}"
---

# Design System: 스터디메이트

## Overview
**Creative North Star: "The Quiet Desk"**
흰 책상 위에 필요한 것만 놓인 공부방처럼 조용하게 보여요. 화면은 흰 바탕과 검정 글씨를 기본으로 하고, 보라색은 지금 해야 할 일 하나를 가리킬 때만 써요. 학생이 공부 중에 화면을 봐도 눈이 덜 피곤하고, 보호자는 한눈에 상황을 읽어요.

화려한 그라데이션, 귀여운 일러스트, 여러 색의 큰 면은 쓰지 않아요. 상태(완료·대기·잠금)는 색 한 덩어리보다 글과 작은 점·테두리 띠로 알려요.

**Key Characteristics:**
- 흰 바탕, 검정 알약 버튼, 보라 한 가지 강조색
- 카드는 테두리로만 구분하고, 떠 있는 요소(탭 막대·상단 막대·창)만 살짝 띄움
- 한국어 본문에 맞춘 시스템 고딕 글꼴

## Colors
흰 바탕 위에 검정·회색 글씨를 쓰고, 강조는 차분한 보라 하나로 한정해요.

### Primary
- **Calm Violet** (#6863b8): 주요 강조. 「지금」 꼬리표, 활성 링크, 강조 버튼에 써요.
- **Violet Deep** (#57529f): 강조 버튼에 마우스를 올렸을 때.
- **Violet Mist** (#eeeefb): 「지금」 줄과 선택된 항목의 옅은 바탕.

### Neutral
- **Ink Black** (#18181b): 주요 버튼과 활성 탭 바탕, 로고 바탕.
- **Paper White** (#ffffff): 기본 바탕과 카드 바탕.
- **Cloud Gray** (#f6f6f9): 보조 바탕, 부가 카드.
- **Hairline** (#ebebf0): 카드와 구분선 테두리.
- **Ash Text** (#686872): 설명과 비활성 글씨.

### Status
- **Done Green** (#277a4a), **Wait Amber** (#a35a12), **Stop Red** (#cd2f34): 완료, 대기, 잠금과 오류를 알릴 때만 써요.

### Named Rules
**The One Accent Rule.** 한 화면에서 보라는 가장 중요한 한 요소에만 써요.

## Typography
**Body:** -apple-system, Apple SD Gothic Neo, Pretendard, Noto Sans KR, Segoe UI 순서의 시스템 고딕. 한국어 글꼴을 먼저 골라 읽기 쉽게 해요.

### Hierarchy
- **Page Title** (700, 1.95rem, 자간 -0.035em): 화면 제목. 숫자 D-day는 같은 글자 폭으로 맞춰요.
- **Card Title** (700, 1.06rem): 카드 제목.
- **Body** (400, 16px, 줄간 1.55): 기본 글.
- **Small** (0.86rem): 설명과 보조 문구.

## Layout
- 최대 너비 1000px (매니저), 720px (학생 웹앱), 가운데 정렬.
- 화면 가장자리 여백 18px, 카드 안쪽 여백 20px 22px.
- 아래쪽에는 떠 있는 탭 막대(68px)를 위해 여백을 둬요.
- 간격은 8px 단위로 맞춰요.

## Elevation & Depth
기본은 평평해요. 카드는 그림자 없이 옅은 테두리로만 구분해요. 탭 막대, 상단 막대, 창(모달)처럼 떠 있는 요소만 살짝 띄워요.

**Shadow Vocabulary:**
- `0 1px 2px rgba(17,17,20,0.04)`: 아주 작은 띄움 (기본 그림자 값).
- `0 10px 30px rgba(17,17,20,0.1)`: 하단 탭 막대.
- `0 14px 36px rgba(17,17,20,0.12)`: 창과 큰 떠 있는 요소.

**The Lifted-Only Rule.** 그림자는 화면 위에 떠 있는 것과 로그인 화면의 선택 카드에만 써요. 일반 카드에는 그림자를 주지 않아요. 선택 카드는 흰 바탕과 `0 1px 2px rgba(17,17,20,0.04)` 그림자를 써요.

## Shapes
- 카드와 큰 면: 14px 둥근 모서리.
- 보조 면: 12px, 입력 칸과 작은 면: 10px.
- 버튼과 상태 알약: 완전한 둥근 모서리(999px).
- 테두리는 1px 옅은 선이 기본이고, 강조가 필요하면 2~4px 색 띠를 위쪽에 둬요.

## Components
- **Buttons:** 기본은 검정 알약(Ink Black 바탕, 흰 글씨). 강조 버튼은 보라 알약. 높이 최소 42px, 좌우 18px.
- **Login choice buttons:** 로그인 화면의 「구글로 시작하기」「매니저 코드로 접속」은 흰 카드형이에요. 15px 모서리, Hairline 테두리, 옅은 그림자(`0 1px 2px rgba(17,17,20,0.04)`)를 써요. 검정 알약과 다른 모양이에요.
- **Cards:** 흰 바탕, Hairline 테두리, 14px 모서리. 「지금」 카드는 위쪽에 보라 띠.
- **Tab bar:** 화면 아래쪽에 떠 있는 유리 알약, 활성 탭은 검정 알약.
- **Chips and badges:** 빨간 원형 숫자는 확인이 필요한 항목 수를 알려요.
- **Inputs:** 옅은 테두리와 10px 모서리.
- **States:** hover는 색을 한 단계 진하게, focus는 보라 링(#6863b8 24%), disabled는 흐리게.

## Do's and Don'ts
### Do:
- **Do** 보라는 한 화면에서 가장 중요한 요소 하나에만 쓰세요.
- **Do** 상태는 색 면보다 글과 작은 띠로 알려 주세요.
- **Do** 다크 모드는 기기 설정을 따르는 기본 색 변수로 맞추세요.

### Don't:
- **Don't** 일반 카드에 그림자를 주지 마세요. 떠 있는 요소와 로그인 선택 카드에만 쓰세요.
- **Don't** 그라데이션과 큰 색 면을 쓰지 마세요.
- **Don't** 과목 색(국어·수학 등)을 강조 버튼에 쓰지 마세요. 과목 줄의 왼쪽 막대에만 쓰세요.
