package com.studymate.core

/**
 * 시간과 상태만 보고 "지금 무엇을 알려야 하고, 잠가야 하는지"를 계산하는 순수 로직.
 * 안드로이드에 의존하지 않아서 JVM 단위 테스트로 검증한다.
 */
object Engine {

    enum class NotifyKind { START, BEFORE_END, END_REQUIRED, END_FREE, NAG, LOCK_WARNING }

    data class NotifyAction(
        val kind: NotifyKind,
        val itemId: String,
        val title: String,
        val text: String,
        /** 화면을 바로 띄워 인증을 재촉할지 */
        val openApp: Boolean = false,
    )

    data class Input(
        val now: Long,
        /** 오늘 00:00 의 epoch ms (기기 시간대 기준) */
        val dayStart: Long,
        val date: String,
        val settings: Settings,
        val command: Command,
        val schedule: Schedule?,
        val progress: Map<String, ItemProgress>,
        val pinOverrideUntil: Long,
        val previousReasons: List<LockReason> = emptyList(),
        /** 이 기기 id. command.deviceLocks 에서 이 기기 잠금을 찾는다 */
        val deviceId: String = "",
        /** 관리 강도: strong 만 잠근다. weak·tutor 는 잠글 일을 softReasons 로 알려 주기만 한다 */
        val mode: String = Modes.STRONG,
    )

    data class Output(
        val progress: Map<String, ItemProgress>,
        val states: Map<String, String>,
        val lockReasons: List<LockReason>,
        val actions: List<NotifyAction>,
        val nextWakeAt: Long,
        val currentItem: ScheduleItem?,
        val activeStudyItem: ScheduleItem?,
        val pinOverride: Boolean,
        /** 약하게·과외용: 강하게였다면 잠갔을 이유 (선생님에게 보고만 한다) */
        val softReasons: List<LockReason> = emptyList(),
    ) {
        val locked: Boolean get() = lockReasons.isNotEmpty()
    }

    data class ItemEval(
        val photoSatisfied: Boolean,
        val quizSatisfied: Boolean,
        val complete: Boolean,
        val rejectedActive: Boolean,
        val escalatedLock: Boolean,
        val state: String,
    )

    private const val MIN = 60_000L

    /**
     * 앞 일과표에 있던 집중 시간 일정 가운데 사라지거나 바뀐 것. 「수학 13:00–13:50」
     * 번호(id)도 본다: 끝난 일정의 번호만 바꾸면 늦게 알게 된 일정으로 보고 봐주고, 인증을 마친 일정의 번호를 붙이면 마친 것이 된다
     */
    fun weakened(old: Schedule?, new: Schedule?): List<String> {
        fun same(s: Schedule?, id: String) = s?.items.orEmpty().filter { it.id == id }
        return old?.items.orEmpty().filter { it.isFocus && same(new, it.id) != same(old, it.id) }.map { "${it.title} ${it.start}–${it.end}" }
    }

    fun review(cmd: Command, date: String, itemId: String): Review? = cmd.reviews[progressKey(date, itemId)]

    fun evaluate(item: ScheduleItem, p: ItemProgress, review: Review?, s: Settings, nowMin: Int): ItemEval {
        val rs = review?.status ?: ""
        val managerDone = rs == "approved" || rs == "exempt"
        val rejectedActive = rs == "rejected" && review!!.at > p.lastSubmittedAt && !p.forgiven
        val photoOk = !item.needsPhoto || managerDone || (!rejectedActive && (
            p.photoState == "accepted" || p.photoState == "flagged" ||
                (p.photoState == "escalated" && s.escalation == "pass")))
        val quizOk = !item.needsQuiz || managerDone || p.quizState == "done" || p.quizState == "skipped" ||
            (item.needsPhoto && p.photoState == "escalated") // 사진이 선생님 확인으로 넘어가면 퀴즈는 건너뜀
        val complete = (photoOk && quizOk) || p.forgiven
        val escalatedLock = item.needsPhoto && p.photoState == "escalated" && s.escalation == "lock" &&
            !managerDone && !p.forgiven && !rejectedActive
        val pastGrace = nowMin >= item.endMin + s.graceMinutes
        val state = when {
            !item.isRequired -> if (nowMin < item.startMin) "upcoming" else if (nowMin < item.endMin) "active" else "free"
            rs == "exempt" || (p.forgiven && !photoOk) -> "exempt"
            rejectedActive -> "rejected"
            escalatedLock -> "escalated"
            complete -> "done"
            nowMin < item.startMin -> "upcoming"
            photoOk && !quizOk -> if (pastGrace) "missed" else "quiz"
            nowMin < item.endMin -> "active"
            pastGrace -> "missed"
            else -> "awaiting"
        }
        return ItemEval(photoOk, quizOk, complete, rejectedActive, escalatedLock, state)
    }

    fun run(inp: Input): Output {
        val s = inp.settings
        val strong = inp.mode == Modes.STRONG
        val lockWord = if (strong) "태블릿이 잠겨요" else "${s.managerName}에게 알려요"
        val nowMin = ((inp.now - inp.dayStart) / MIN).toInt()
        val items = (inp.schedule?.takeIf { it.date == inp.date }?.items ?: emptyList())
            .filter { it.startMin >= 0 && it.endMin > it.startMin }
            .sortedBy { it.startMin }
        val progress = inp.progress.toMutableMap()
        val states = mutableMapOf<String, String>()
        val actions = mutableListOf<NotifyAction>()
        val reasons = mutableListOf<LockReason>()
        val wakes = mutableListOf<Long>()
        fun at(min: Int) = inp.dayStart + min * MIN
        val pinOverride = inp.now < inp.pinOverrideUntil
        if (pinOverride) wakes += inp.pinOverrideUntil

        var current: ScheduleItem? = null
        var activeStudy: ScheduleItem? = null

        for ((idx, item) in items.withIndex()) {
            val key = progressKey(inp.date, item.id)
            var p = progress[key] ?: ItemProgress(date = inp.date, itemId = item.id)
            val rv = review(inp.command, inp.date, item.id)
            val ev = evaluate(item, p, rv, s, nowMin)
            states[item.id] = ev.state
            val inBlock = nowMin >= item.startMin && nowMin < item.endMin
            if (inBlock && (current == null || item.isRequired)) current = item
            if (inBlock && item.isStudy) activeStudy = item
            val next = items.getOrNull(idx + 1)

            // ---- 알림 ----
            if (!p.notifiedStart && nowMin >= item.startMin) {
                if (inBlock && nowMin - item.startMin <= 15) {
                    val what = listOf(item.subject.takeIf { it.isNotBlank() && it != "기타" }, item.detail.takeIf { it.isNotBlank() })
                        .filterNotNull().joinToString(" · ")
                    actions += NotifyAction(
                        NotifyKind.START, item.id,
                        "▶️ ${item.start} ${item.title} 시작!",
                        buildString {
                            append("${item.end}까지")
                            if (what.isNotBlank()) append(" · $what")
                            if (item.needsPhoto) append(" · 끝나면 인증 사진 찍기")
                            if (item.isQuizBlock) append(" · 복습 퀴즈 풀 시간")
                        },
                        openApp = item.isQuizBlock,
                    )
                }
                p = p.copy(notifiedStart = true)
            }
            if (item.isRequired && !ev.complete) {
                val beforeMin = item.endMin - s.remindBeforeEndMin
                if (!p.notifiedBeforeEnd && s.remindBeforeEndMin > 0 && nowMin >= beforeMin && nowMin < item.endMin) {
                    if (!ev.photoSatisfied && item.needsPhoto) {
                        actions += NotifyAction(
                            NotifyKind.BEFORE_END, item.id,
                            "⏰ ${item.title} ${s.remindBeforeEndMin}분 남았어요",
                            "끝나면 한 걸 사진으로 찍어서 인증해야 해요.",
                        )
                    }
                    p = p.copy(notifiedBeforeEnd = true)
                }
                if (!p.notifiedBeforeEnd && nowMin >= item.endMin) p = p.copy(notifiedBeforeEnd = true)
            }
            if (!p.notifiedEnd && nowMin >= item.endMin) {
                val late = nowMin - item.endMin
                if (item.isRequired && !ev.complete && !ev.rejectedActive && !ev.escalatedLock && late <= s.graceMinutes + 30) {
                    actions += NotifyAction(
                        NotifyKind.END_REQUIRED, item.id,
                        if (ev.photoSatisfied) "🧠 ${item.title} 복습 퀴즈를 풀어요" else "📸 ${item.title} 끝! 인증 사진을 찍어요",
                        when {
                            s.graceMinutes > 0 -> "${s.graceMinutes}분 안에 안 하면 $lockWord."
                            strong -> "인증할 때까지 태블릿이 잠겨요."
                            else -> "지금 인증해 주세요. 안 하면 $lockWord."
                        },
                        openApp = true,
                    )
                    p = p.copy(lastNagAt = inp.now)
                } else if (!item.isRequired && late <= 15 && next != null && next.startMin - item.endMin <= 10) {
                    actions += NotifyAction(
                        NotifyKind.END_FREE, item.id,
                        "✅ ${item.title} 끝",
                        "다음: ${next.start} ${next.title}",
                    )
                }
                p = p.copy(notifiedEnd = true)
            }
            // 여유 시간 안에서 반복 재촉
            val graceEnd = item.endMin + s.graceMinutes
            if (item.isRequired && !ev.complete && !ev.rejectedActive && !ev.escalatedLock &&
                nowMin >= item.endMin && nowMin < graceEnd && p.notifiedEnd
            ) {
                val repeatMs = s.repeatEveryMin.coerceAtLeast(1) * MIN
                if (inp.now - p.lastNagAt >= repeatMs) {
                    val left = graceEnd - nowMin
                    actions += NotifyAction(
                        NotifyKind.NAG, item.id,
                        "⚠️ ${item.title} 인증 안 했어요",
                        if (strong) "${left}분 뒤에 태블릿이 잠겨요. 지금 찍어 주세요." else "${left}분 안에 찍어 주세요. 안 하면 ${s.managerName}에게 알려요.",
                        openApp = true,
                    )
                    p = p.copy(lastNagAt = inp.now)
                }
                wakes += p.lastNagAt + repeatMs
            }

            // ---- 잠금 사유 ----
            if (!p.forgiven) {
                when {
                    ev.rejectedActive -> reasons += LockReason(
                        "rejected", item.id, item.title, message = rv?.comment ?: "",
                    )
                    ev.escalatedLock -> reasons += LockReason(
                        "escalated", item.id, item.title,
                        message = "${josa(s.managerName, "이", "가")} 사진을 확인할 때까지 기다리거나 다시 찍어 보세요.",
                    )
                    item.isRequired && !ev.complete && nowMin >= graceEnd ->
                        reasons += LockReason(if (ev.photoSatisfied) "quiz" else "missing_photo", item.id, item.title)
                }
            }
            if (inp.mode != Modes.TUTOR && distractionLocks(s, p.distractions) && !p.forgiven) {
                val app = p.lastDistractionApp.takeIf { it.isNotBlank() }?.let { "($it 등) " } ?: ""
                reasons += LockReason(
                    "distraction", item.id, item.title,
                    message = "${item.title} 시간에 오락 앱${app}을 ${p.distractions}번 열려고 했어요. 경고를 ${p.distractions - 1}번 받고도 또 열었어요" +
                        if (strong) " (잠김)." else ".",
                )
            }

            // ---- 다음에 깨어날 시각 ----
            listOf(item.startMin, item.endMin - s.remindBeforeEndMin, item.endMin, graceEnd).forEach { m ->
                if (m in 0..(24 * 60)) wakes += at(m)
            }
            progress[key] = p
        }

        val mine = inp.command.deviceLocks[inp.deviceId]?.takeIf { inp.deviceId.isNotBlank() && it.locked }
        val manual = inp.command.manualLock.takeIf { it.locked } ?: mine
        if (manual != null && strong) {
            reasons.add(0, LockReason("manual", message = manual.message))
        }

        val stamped = reasons.map { r ->
            val prev = inp.previousReasons.firstOrNull { it.type == r.type && it.itemId == r.itemId }
            r.copy(since = prev?.since ?: inp.now)
        }
        val finalReasons = if (pinOverride || !strong) emptyList() else stamped
        val soft = if (strong) emptyList() else stamped
        val futureWakes = wakes.filter { it > inp.now + 1000 }
        val fallback = inp.now + 15 * MIN
        val nextWake = (futureWakes.minOrNull() ?: fallback).coerceAtMost(fallback)

        return Output(progress, states, finalReasons, actions, nextWake, current, activeStudy, pinOverride, soft)
    }

    /** 선생님이 「잠금 모두 풀기」를 누르거나 보호자 PIN이 들어왔을 때: 이미 지난 미인증 일정과 딴짓 기록을 용서한다. */
    fun forgive(inp: Input): Map<String, ItemProgress> {
        val nowMin = ((inp.now - inp.dayStart) / MIN).toInt()
        val out = inp.progress.toMutableMap()
        val items = inp.schedule?.takeIf { it.date == inp.date }?.items ?: return out
        for (item in items) {
            val key = progressKey(inp.date, item.id)
            val p = out[key] ?: ItemProgress(date = inp.date, itemId = item.id)
            val ev = evaluate(item, p, review(inp.command, inp.date, item.id), inp.settings, nowMin)
            var np = p.copy(distractions = 0)
            if (item.isRequired && !ev.complete && (nowMin >= item.endMin || ev.rejectedActive || ev.escalatedLock)) {
                np = np.copy(forgiven = true)
            }
            out[key] = np
        }
        return out
    }

    /** 집중 시간에 딴짓 앱을 열려고 했을 때. 한 번 열 때 화면 이벤트가 여러 번 오므로 5초 안의 중복만 한 번으로 센다.
     *  경고를 닫고 다시 열면 바로 열어도 한 번 더 센다. */
    const val DISTRACTION_DEDUP_MS = 5_000L

    fun recordDistraction(p: ItemProgress, now: Long, app: String = ""): ItemProgress? {
        if (now - p.lastDistractionAt < DISTRACTION_DEDUP_MS) return null
        return p.copy(distractions = p.distractions + 1, lastDistractionAt = now, lastDistractionApp = app)
    }

    /** 딴짓 count 번째에 잠그는지. 그 전까지는 경고만 한다 */
    fun distractionLocks(s: Settings, count: Int): Boolean = s.distractionLockThreshold in 1..count

    /** 잠기기 전까지 받을 수 있는 경고 수 (0 = 바로 잠금, -1 = 잠그지 않음) */
    fun warningsBeforeLock(s: Settings): Int = if (s.distractionLockThreshold <= 0) -1 else s.distractionLockThreshold - 1

    /** AI 판정 결과를 진행 상황에 반영. 반환: (새 진행 상황, 제출물 상태) */
    fun applyVerdict(p: ItemProgress, verdict: AiVerdict, s: Settings, now: Long, submissionId: String, photoFile: String): Pair<ItemProgress, String> {
        val attempt = p.attempts + 1
        val status: String
        val photoState: String
        when (verdict.verdict) {
            "pass" -> { status = "submitted"; photoState = "accepted" }
            "suspicious" -> { status = "flagged"; photoState = "flagged" }
            else -> if (attempt <= s.maxRetakes) {
                status = "ai_rejected"; photoState = if (p.photoState == "escalated") "escalated" else "none"
            } else {
                status = "escalated"; photoState = "escalated"
            }
        }
        val np = p.copy(
            attempts = attempt,
            photoState = photoState,
            lastSubmittedAt = now,
            lastSubmissionId = submissionId,
            lastVerdict = verdict.verdict,
            lastFeedback = verdict.studentFeedback,
            lastPhotoFile = if (photoState == "accepted" || photoState == "flagged") photoFile else p.lastPhotoFile,
            // 선생님이 반려한 뒤 새로 찍은 경우 용서 상태는 초기화
            forgiven = false,
        )
        return np to status
    }

    fun sameAnswer(a: String, b: String): Boolean = normalize(a) == normalize(b)
    fun gradeMc(q: QuizQuestion, answer: String): Boolean = sameAnswer(q.answer, answer)

    /** AI 채점이 안 될 때 쓰는 단순 비교 */
    fun gradeShortSimple(q: QuizQuestion, answer: String): Boolean {
        val a = normalize(answer)
        val b = normalize(q.answer)
        return a.isNotEmpty() && (a == b || (b.length >= 2 && a.contains(b)))
    }

    /** 숫자 앞의 - 와 . 은 남긴다 (「-2」와 「2」, 「1.5」와 「15」는 다른 답) */
    private fun normalize(v: String) = v.lowercase().replace('−', '-').replace(Regex("""[\s,!?'"()\[\]·~]|[.-](?!\d)"""), "")
}
