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
data class Schedule(
    val date: String = "",
    val items: List<ScheduleItem> = emptyList(),
    val note: String = "",
    val source: String = "manager",
    val paperSubmissionId: String = "",
    val updatedAt: Long = 0,
)

@Serializable
data class Settings(
    val studentName: String = "동생",
    val managerName: String = "형",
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
    val model: String = "claude-opus-5-5",
    val pinSalt: String = "",
    val pinHash: String = "",
    val pinUnlockMinutes: Int = 60,
    val ntfyServer: String = "https://ntfy.sh",
    val ntfyTopic: String = "",
    val ntfyPhotos: Boolean = true,
    val managerUrl: String = "",
)

@Serializable
data class Secrets(val claudeApiKey: String = "")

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
    /** 형이 연결을 끊은 기기 id */
    val revoked: List<String> = emptyList(),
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
