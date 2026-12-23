package com.studymate.core

import kotlinx.serialization.Serializable
import kotlinx.serialization.json.Json

// 관리 웹앱(manager/src/types.ts)과 같은 모양. 필드 이름을 바꾸면 두 쪽을 같이 바꿔야 한다.

val AppJson = Json {
    ignoreUnknownKeys = true
    encodeDefaults = true
    explicitNulls = false
    coerceInputValues = true
}

@Serializable
data class QuizQuestion(
    val id: String = "",
    val type: String = "mc", // mc | short
    val q: String = "",
    val choices: List<String> = emptyList(),
    val answer: String = "",
    val explanation: String = "",
)

@Serializable
data class QuizSpec(
    val mode: String = "none", // none | auto | manual
    val count: Int = 3,
    val questions: List<QuizQuestion> = emptyList(),
)

@Serializable
data class ScheduleItem(
    val id: String = "",
    val start: String = "00:00",
    val end: String = "00:00",
    val title: String = "",
    val subject: String = "",
    val detail: String = "",
    val kind: String = "study", // study | quiz | other | rest | meal | sleep | sick
    val requirePhoto: Boolean = false,
    val criteria: String = "",
    val quiz: QuizSpec = QuizSpec(),
) {
    val startMin: Int get() = parseHm(start)
    val endMin: Int get() = parseHm(end)
    val isQuizBlock: Boolean get() = kind == "quiz"
    val needsPhoto: Boolean get() = requirePhoto && !isQuizBlock
    val needsQuiz: Boolean get() = isQuizBlock || (needsPhoto && quiz.mode != "none")
    val isRequired: Boolean get() = needsPhoto || isQuizBlock
    val isStudy: Boolean get() = kind == "study"
    /** 쉬는 시간 계열 (휴식·식사·취침·아픔). 이때는 오락 앱을 막지 않는다 */
    val isRest: Boolean get() = kind in REST_KINDS
    /** 집중 시간: 쉬는 시간 계열이 아닌 모든 일정 (공부·퀴즈·기타) */
    val isFocus: Boolean get() = !isRest

    companion object {
        val REST_KINDS = setOf("rest", "meal", "sleep", "sick")
    }
}

@Serializable
data class Exam(val id: String = "", val name: String = "", val date: String = "")

@Serializable
data class RewardGoal(val days: Int = 7, val text: String = "")

@Serializable
data class Schedule(
    val date: String = "",
    val items: List<ScheduleItem> = emptyList(),
    val note: String = "",
    val source: String = "manager",
    val paperSubmissionId: String = "",
    val updatedAt: Long = 0,
) {
    /** 새어 나간 코드로 지어낸 수천 줄·수백만 글자짜리 일정에 화면이 굳지 않게 */
    fun bounded(): Schedule = copy(
        items = items.take(MAX_ITEMS).map { it.copy(title = it.title.take(200), subject = it.subject.take(50), detail = it.detail.take(2000), criteria = it.criteria.take(2000)) },
        note = note.take(2000),
    )

    companion object {
        const val MAX_ITEMS = 100
    }
}

@Serializable
data class Settings(
    val studentName: String = "학생",
    val managerName: String = "선생님",
    val graceMinutes: Int = 10,
    val maxRetakes: Int = 2,
    val escalation: String = "lock", // lock | pass
    val remindBeforeEndMin: Int = 5,
    val repeatEveryMin: Int = 3,
    val strictness: String = "normal",
    val blockDistractions: Boolean = true,
    val blockGames: Boolean = true,
    val distractingApps: List<String> = emptyList(),
    /** 집중 시간에 오락 앱을 N번째 열면 잠금. 그 전 N-1번은 경고만 (0 = 경고만) */
    val distractionLockThreshold: Int = 3,
    /** 언제나 허용할 앱 (패키지). 딴짓 목록·게임 분류·AI 판단보다 우선 */
    val allowedApps: List<String> = emptyList(),
    /** 목록에 없는 앱을 AI가 오락인지 판단 */
    val aiAppCheck: Boolean = true,
    val defaultQuizCount: Int = 3,
    /** 기본 AI 회사: claude | gemini | openai */
    val provider: String = "claude",
    val model: String = "claude-opus-5-6",
    val geminiModel: String = DEFAULT_GEMINI_MODEL,
    val openaiModel: String = DEFAULT_OPENAI_MODEL,
    /** 기능별로 따로 고른 AI (키: AiFeatures). 없는 기능은 기본 AI */
    val aiRoutes: Map<String, AiRoute> = emptyMap(),
    val pinSalt: String = "",
    val pinHash: String = "",
    val pinUnlockMinutes: Int = 60,
    /** 선생님이 알림을 켰으면 notify 문서로 쓴다 (서버 함수가 선생님 기기로 보냄) */
    val pushOn: Boolean = false,
    /** 서비스 모드의 AI 중계 서버 주소. 비면 각 AI 회사에 직접 */
    val aiBase: String = "",
    /** 학생이 질문하면 AI가 먼저 바로 답하기 */
    val qnaAutoAi: Boolean = false,
    /** 밤에는 qnaAutoAi 를 꺼 둬도 AI가 먼저 바로 답한다 (기본 22시~8시, 한국 시간) */
    val qnaAutoNight: Boolean = true,
    val qnaNightStart: Int = 22,
    val qnaNightEnd: Int = 8,
    /** AI가 질문에 답할 때 따를 선생님의 공통 지침 · 과목별 지침(키: 국어·수학·영어·탐구·한국사·기타) */
    val qnaGuide: String = "",
    val qnaGuides: Map<String, String> = emptyMap(),
    /** 그날 마지막 일정이 끝나고 30분 뒤 선생님에게 「오늘 정리」 알림 (태블릿이 보냄) */
    val dailyDigest: Boolean = true,
    /** 다가오는 시험 (첫 화면에 D-day 로 보인다) */
    val exams: List<Exam> = emptyList(),
    /** 🎁 보상 목표: 연속 N일 다 하면 받을 것 (text 가 비면 꺼짐) */
    val reward: RewardGoal = RewardGoal(),
)

const val DEFAULT_GEMINI_MODEL = "gemini-helium"
const val DEFAULT_OPENAI_MODEL = "gpt-6-luna"
const val DEFAULT_CLAUDE_MODEL = "claude-opus-5-6"

/** families/{id}/aiUsage/{id} 의 data: AI를 한 번 부를 때 쓴 토큰 (매니저 types.ts 의 UsageDoc) */
@Serializable
data class UsageDoc(
    val feature: String = "",
    val provider: String = "",
    val model: String = "",
    val inTok: Long = 0,
    val outTok: Long = 0,
    val at: Long = 0,
    val deviceId: String = "",
    val source: String = "",
)

/** 기능별 AI. model 이 비면 그 회사의 기본 모델 */
@Serializable
data class AiRoute(val provider: String = "", val model: String = "")

/** AI를 쓰는 기능 (매니저 types.ts 의 AiFeature 와 같은 키) */
object AiFeatures {
    const val PHOTO = "photo"
    const val SCHEDULE = "schedule"
    const val QUIZ = "quiz"
    const val QNA = "qna"
    const val APPS = "apps"
}

val AI_PROVIDERS = setOf("claude", "gemini", "openai")

/** 이 기능에 쓸 회사와 모델 (키는 보지 않는다) */
fun Settings.routeFor(feature: String?): AiRoute {
    val r = feature?.let { aiRoutes[it] }
    val p = r?.provider?.takeIf { it in AI_PROVIDERS } ?: provider.takeIf { it in AI_PROVIDERS } ?: "claude"
    val m = r?.takeIf { it.provider == p }?.model?.trim().orEmpty().ifBlank { defaultModelFor(p) }
    return AiRoute(p, m)
}

fun Settings.defaultModelFor(p: String): String = when (p) {
    "gemini" -> geminiModel.trim().ifBlank { DEFAULT_GEMINI_MODEL }
    "openai" -> openaiModel.trim().ifBlank { DEFAULT_OPENAI_MODEL }
    else -> model.trim().ifBlank { DEFAULT_CLAUDE_MODEL }
}

@Serializable
data class Secrets(val claudeApiKey: String = "", val geminiApiKey: String = "", val openaiApiKey: String = "") {
    fun keyFor(p: String): String = when (p) {
        "gemini" -> geminiApiKey
        "openai" -> openaiApiKey
        else -> claudeApiKey
    }
}

/** 기기 관리 강도. strong: 잠금 포함 / weak: 경고·보고만 / tutor: 일정·사진·퀴즈·질문만 (앱 감시 없음) */
object Modes {
    const val STRONG = "strong"
    const val WEAK = "weak"
    const val TUTOR = "tutor"
    val ALL = setOf(STRONG, WEAK, TUTOR)
    fun norm(m: String?): String? = m?.takeIf { it in ALL }
    fun label(m: String): String = when (m) {
        WEAK -> "약하게 (경고·보고만)"
        TUTOR -> "과외용 (일정·사진·질문)"
        else -> "강하게 (잠금 포함)"
    }
    fun help(m: String): String = when (m) {
        WEAK -> "딴짓하거나 할 일을 안 하면 경고하고 알려요. 잠그지는 않아요."
        TUTOR -> "일정 알림, 인증 사진, 복습 문제, 질문만 해요. 앱은 보지 않아요."
        else -> "할 일을 안 하거나 딴짓을 계속하면 태블릿이 잠겨요."
    }
}

@Serializable
data class Review(
    val status: String = "", // approved | rejected | exempt
    val comment: String = "",
    val at: Long = 0,
    val submissionId: String = "",
)

@Serializable
data class ManualLock(val locked: Boolean = false, val message: String = "", val at: Long = 0)

@Serializable
data class Command(
    val rev: Long = 0,
    /** 모든 기기 잠금 */
    val manualLock: ManualLock = ManualLock(),
    /** 기기별 잠금 (key: 기기 id) */
    val deviceLocks: Map<String, ManualLock> = emptyMap(),
    /** 선생님이 연결을 끊은 기기 id */
    val revoked: List<String> = emptyList(),
    /** 기기별 관리 강도 (key: 기기 id). 없으면 연결 코드에 들어 있던 값 */
    val deviceModes: Map<String, String> = emptyMap(),
    val forgiveRev: Long = 0,
    val reviews: Map<String, Review> = emptyMap(),
    val updatedAt: Long = 0,
)

@Serializable
data class LockReason(
    val type: String, // manual | missing_photo | rejected | escalated | quiz | distraction
    val itemId: String = "",
    val title: String = "",
    val since: Long = 0,
    val message: String = "",
    /** 다른 기기에서 따라온 잠금이면 그 기기 이름 */
    val source: String = "",
)

@Serializable
data class Protections(
    val accessibility: Boolean = false,
    val deviceAdmin: Boolean = false,
    val overlay: Boolean = false,
    val notifications: Boolean = false,
    val exactAlarm: Boolean = false,
    val batteryOptIgnored: Boolean = false,
    val deviceOwner: Boolean = false,
    val autoTime: Boolean = true,
)

@Serializable
data class ItemProgressSummary(
    val state: String = "",
    val attempts: Int = 0,
    val lastVerdict: String = "",
    val distractions: Int = 0,
)

@Serializable
data class TodaySummary(val date: String = "", val items: Map<String, ItemProgressSummary> = emptyMap())

@Serializable
data class DeviceStatus(
    val id: String = "",
    val kind: String = "android", // android | windows
    val name: String = "",
    val model: String = "",
    val lastSeen: Long = 0,
    val appVersion: String = "",
    val battery: Int = 0,
    val charging: Boolean = false,
    val locked: Boolean = false,
    val lockReasons: List<LockReason> = emptyList(),
    val pinOverrideUntil: Long = 0,
    val currentItemId: String = "",
    val protections: Protections = Protections(),
    val today: TodaySummary = TodaySummary(),
    val lastCommandRev: Long = 0,
    val foregroundApp: String = "",
    val clockSkewSec: Long = 0,
    /** AI가 판단한 앱 (최근 것 먼저) */
    val aiApps: List<AiAppVerdict> = emptyList(),
    /** 지금 쓰는 관리 강도 */
    val mode: String = Modes.STRONG,
    /** 느린 PIN 해시(p2:…)를 안다 */
    val pinV: Int = 2,
)

// ---- 질문하기 (Q&A). families/{id}/qna/{질문 id}, 사진은 qnaPhotos/{질문 id} ----

@Serializable
data class QnaAnswer(val text: String = "", val at: Long = 0, val by: String = "manager") // manager | ai

@Serializable
data class Question(
    val id: String = "",
    val text: String = "",
    val hasPhoto: Boolean = false,
    val subject: String = "",
    val createdAt: Long = 0,
    val deviceId: String = "",
    val answers: List<QnaAnswer> = emptyList(),
    val status: String = "open", // open | answered | closed
    val studentSeenAt: Long = 0,
)

/** 목록에 없던 앱을 AI가 오락인지 판단한 결과. types.ts 의 AiAppVerdict */
@Serializable
data class AiAppVerdict(
    val type: String = "app", // app | site
    val app: String = "",
    val label: String = "",
    val entertainment: Boolean = false,
    val category: String = "other",
    val reason: String = "",
    val at: Long = 0,
)

@Serializable
data class AiVerdict(
    val verdict: String = "suspicious", // pass | retake | suspicious
    val score: Int = 0,
    val summary: String = "",
    val reasons: List<String> = emptyList(),
    val studentFeedback: String = "",
    val managerNote: String = "",
)

@Serializable
data class QuizItemResult(val correct: Boolean = false, val feedback: String = "")

@Serializable
data class QuizResult(
    val questions: List<QuizQuestion> = emptyList(),
    val answers: List<String> = emptyList(),
    val results: List<QuizItemResult> = emptyList(),
    val score: Int = 0,
    val total: Int = 0,
)

@Serializable
data class DuplicateInfo(val similarTo: String = "", val distance: Int = 0)

@Serializable
data class ScheduleSubmissionInfo(
    val items: List<ScheduleItem> = emptyList(),
    val applied: Boolean = false,
    val targetDate: String = "",
)

@Serializable
data class SubmissionData(
    val title: String = "",
    val subject: String = "",
    val attempt: Int = 1,
    val ai: AiVerdict? = null,
    val duplicate: DuplicateInfo? = null,
    val quiz: QuizResult? = null,
    val schedule: ScheduleSubmissionInfo? = null,
    val managerComment: String? = null,
)

/** 기기에만 저장되는 일정별 진행 상황. key = "${date}_${itemId}" */
@Serializable
data class ItemProgress(
    val date: String = "",
    val itemId: String = "",
    val attempts: Int = 0,
    val photoState: String = "none", // none | accepted | flagged | escalated
    val lastSubmittedAt: Long = 0,
    val lastSubmissionId: String = "",
    val lastVerdict: String = "",
    val lastFeedback: String = "",
    val lastPhotoFile: String = "",
    val quizState: String = "none", // none | pending | done | skipped
    val quizQuestions: List<QuizQuestion> = emptyList(),
    val quizScore: Int = -1,
    val distractions: Int = 0,
    val lastDistractionAt: Long = 0,
    /** 마지막으로 막은 앱 이름 (잠금 사유에 씀) */
    val lastDistractionApp: String = "",
    val forgiven: Boolean = false,
    val notifiedStart: Boolean = false,
    val notifiedBeforeEnd: Boolean = false,
    val notifiedEnd: Boolean = false,
    val lastNagAt: Long = 0,
)

fun progressKey(date: String, itemId: String) = "${date}_$itemId"

fun parseHm(v: String): Int {
    val m = Regex("""^\s*(\d{1,2}):(\d{2})\s*$""").find(v) ?: return -1
    val h = m.groupValues[1].toInt()
    val mi = m.groupValues[2].toInt()
    if (h > 24 || mi > 59) return -1
    return h * 60 + mi
}

fun hm(min: Int): String = "%02d:%02d".format(min / 60, min % 60)

private val LETTER = Regex("""([가-힣A-Za-z0-9])[^가-힣A-Za-z0-9]*$""")

/** 받침에 맞는 조사: josa("민수", "이", "가") → 「민수가」. 한글로 끝나지 않으면 「Tom이(가)」 */
fun josa(word: String, a: String, b: String): String {
    val c = LETTER.find(word)?.groupValues?.get(1)?.first() ?: ' '
    return word + if (c in '가'..'힣') (if ((c - '가') % 28 != 0) a else b) else "$a($b)"
}

/** 지금 이 질문에 AI가 먼저 바로 답할까: 항상 켜 뒀거나, 밤 시간(기본 22시~8시)이거나. [hour] 는 한국 시간의 시(0~23). */
fun Settings.qnaAutoNow(hour: Int): Boolean {
    if (qnaAutoAi) return true
    if (!qnaAutoNight || qnaNightStart == qnaNightEnd) return false
    return if (qnaNightStart < qnaNightEnd) hour in qnaNightStart until qnaNightEnd
    else hour >= qnaNightStart || hour < qnaNightEnd
}
