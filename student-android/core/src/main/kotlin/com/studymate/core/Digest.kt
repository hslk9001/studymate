package com.studymate.core

/**
 * 하루 마무리 알림: 그날 마지막 일정이 끝나고 30분 뒤(늦어도 23:55)에 선생님에게 보내는 「오늘 정리」.
 * 엔진이 매긴 상태(states)와 진행(progress)만 보고 만든다.
 */
object Digest {
    const val AFTER_LAST_MIN = 30
    private const val LATEST_MIN = 23 * 60 + 55

    /**
     * 보낼 시각(그날 0시부터 분). 일정이 없으면 null.
     * 취침은 「마지막 일정」으로 치지 않고, 자정을 넘기는 일정은 24:00 에 끝난 것으로 본다.
     */
    fun dueMin(schedule: Schedule?): Int? {
        val ends = schedule?.items.orEmpty()
            .filter { it.kind != "sleep" }
            .map { if (it.endMin <= it.startMin) 24 * 60 else it.endMin }
        if (ends.isEmpty()) return null
        return minOf(ends.max() + AFTER_LAST_MIN, LATEST_MIN)
    }

    data class Msg(val title: String, val body: String, val priority: Int)

    /**
     * 내일 일과표 한 줄. 비어 있으면 넣어 달라고, 있으면 공부 몇 개·몇 시 시작인지.
     * 취침은 「시작」으로 치지 않는다.
     */
    fun tomorrowLine(schedule: Schedule?): String {
        val items = schedule?.items.orEmpty().filter { it.startMin >= 0 && it.kind != "sleep" }.sortedBy { it.startMin }
        if (items.isEmpty()) return "📅 내일 일과표가 아직 없어요. 오늘 밤에 넣어 주세요!"
        val study = items.count { it.isStudy || it.isQuizBlock }
        return "📅 내일: " + (if (study > 0) "공부 ${study}개 · " else "일정 ${items.size}개 · ") + "${items.first().start} 시작"
    }

    /** [watchApps] 가 false(과외용 모드)면 앱을 보지 않으니 오락 시도 줄을 뺀다 */
    fun build(
        date: String,
        name: String,
        schedule: Schedule?,
        states: Map<String, String>,
        progress: Map<String, ItemProgress>,
        watchApps: Boolean = true,
        exams: List<Exams.Upcoming> = emptyList(),
        extra: List<String> = emptyList(),
    ): Msg? {
        val items = schedule?.items.orEmpty().sortedBy { it.startMin }
        if (items.isEmpty()) return null
        val required = items.filter { it.isRequired }
        val done = required.filter { states[it.id] == "done" || states[it.id] == "exempt" }
        val missed = required.filter { states[it.id] in setOf("missed", "escalated", "awaiting", "quiz") }
        val prog = items.mapNotNull { progress[progressKey(date, it.id)] }
        val distractions = prog.sumOf { it.distractions }
        val quizzes = prog.filter { it.quizScore >= 0 && it.quizQuestions.isNotEmpty() }
        val studyMin = items.filter { it.isStudy || it.isQuizBlock }.sumOf { ((it.endMin - it.startMin) + 1440) % 1440 }
        val lines = buildList {
            if (required.isNotEmpty()) {
                add("✅ 인증 ${done.size}/${required.size}" + if (missed.isNotEmpty()) " · 못 한 것: ${missed.joinToString(", ") { it.title }.take(120)}" else " · 다 했어요")
            }
            if (quizzes.isNotEmpty()) add("🧠 퀴즈 ${quizzes.sumOf { it.quizScore }}/${quizzes.sumOf { it.quizQuestions.size }}")
            if (watchApps) add(if (distractions > 0) "🎮 태블릿 오락 시도 ${distractions}번" else "🎮 태블릿 오락 시도 없음")
            if (studyMin > 0) add("⏱️ 공부 계획 ${fmtMin(studyMin)}")
            val soon = exams.filter { it.left <= 60 }.take(2)
            if (soon.isNotEmpty()) add("🎯 " + soon.joinToString(" · ") { "${it.name} ${it.label}" })
            addAll(extra)
        }
        val head = if (required.isEmpty()) "일정 ${items.size}개" else "인증 ${done.size}/${required.size}"
        val priority = if (missed.isNotEmpty() || (watchApps && distractions >= 3)) 3 else 2
        return Msg("📊 $name 오늘 정리: $head", lines.joinToString("\n"), priority)
    }

    fun fmtMin(min: Int): String {
        if (min < 60) return "${min}분"
        val h = min / 60
        val m = min % 60
        return if (m == 0) "${h}시간" else "${h}시간 ${m}분"
    }
}
