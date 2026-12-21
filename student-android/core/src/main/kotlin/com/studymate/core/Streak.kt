package com.studymate.core

/**
 * 🔥 연속 기록: 할 일(사진 인증·퀴즈)을 다 한 날이 며칠 이어지나.
 * 매니저·학생 웹 outcomes.ts 와 같은 규칙: 할 일이 없는 날은 건너뛰고 끊지 않는다.
 */
object Streak {
    const val DAYS = 30

    data class SubLite(val date: String, val itemId: String, val status: String)
    data class DayResult(val date: String, val required: Int, val done: Int, val missed: Int, val later: Int)

    private val DONE = setOf("submitted", "approved", "flagged")

    /** 일정 하나가 어떻게 끝났는지: done | exempt | missed | later | none (제출물·선생님의 확인 기준) */
    fun outcome(date: String, item: ScheduleItem, subs: List<SubLite>, reviews: Map<String, Review>, today: String, nowMin: Int): String {
        if (!item.isRequired) return "none"
        val review = reviews["${date}_${item.id}"]?.status
        val mine = subs.filter { it.date == date && it.itemId == item.id }
        if (review == "exempt" || mine.any { it.status == "exempt" }) return "exempt"
        if (review == "approved" || mine.any { it.status in DONE }) return "done"
        if (date > today || (date == today && item.endMin > nowMin)) return "later"
        return "missed"
    }

    fun dayResult(date: String, schedule: Schedule?, subs: List<SubLite>, reviews: Map<String, Review>, today: String, nowMin: Int): DayResult {
        val outs = schedule?.items.orEmpty().map { outcome(date, it, subs, reviews, today, nowMin) }.filter { it != "none" }
        return DayResult(date, outs.size, outs.count { it == "done" || it == "exempt" }, outs.count { it == "missed" }, outs.count { it == "later" })
    }

    /** 어제부터 거꾸로 (newestFirst), 다 한 날이 며칠 이어지나 */
    fun past(newestFirst: List<DayResult>): Int {
        var n = 0
        for (r in newestFirst) {
            if (r.required == 0) continue
            if (r.missed > 0 || r.later > 0 || r.done < r.required) break
            n++
        }
        return n
    }

    /** 오늘 할 일들의 상태(엔진이 매긴 값)로: complete | progress | broken | none */
    fun todayStatus(requiredStates: List<String>): String = when {
        requiredStates.isEmpty() -> "none"
        requiredStates.any { it == "missed" } -> "broken"
        requiredStates.all { it == "done" || it == "exempt" } -> "complete"
        else -> "progress"
    }

    /** 학생 첫 화면 한 줄 (보여 줄 게 없으면 null) */
    fun message(past: Int, today: String): String? = when {
        today == "complete" -> "🔥 ${past + 1}일 연속 다 했어요!"
        today == "broken" -> if (past > 0) "${past}일 이어 온 기록이 끊겼어요. 내일 다시 시작해요" else null
        past > 0 -> "🔥 ${past}일 연속 중 · 오늘도 다 하면 ${past + 1}일!"
        today == "progress" -> "오늘 할 일을 다 하면 🔥 1일째!"
        else -> null
    }

    /** 선생님에게 가는 하루 정리 한 줄 (2일 이상일 때만) */
    fun digestLine(past: Int, today: String): String? = when {
        today == "complete" && past + 1 >= 2 -> "🔥 ${past + 1}일 연속 다 했어요"
        today != "complete" && today != "none" && past >= 2 -> "💔 ${past}일 연속 기록이 오늘 끊겼어요"
        else -> null
    }

    /** 🎁 보상 목표 진행: 연속 기록이 목표 일수의 배수가 되면 달성 (7일 목표면 7·14·21일째). types.ts·outcomes.ts 와 같은 규칙 */
    data class RewardProgress(val have: Int, val need: Int, val reached: Boolean, val text: String) {
        val label: String get() = if (reached) "🎉 ${need}일 연속 달성! 「$text」" else "${need}일 연속 다 하면 「$text」"
    }

    fun reward(goal: RewardGoal, past: Int, today: String): RewardProgress? {
        val need = goal.days
        val text = goal.text.trim()
        if (need < 2 || text.isBlank()) return null
        val count = when (today) {
            "complete" -> past + 1
            "broken" -> 0
            else -> past
        }
        val reached = count > 0 && count % need == 0
        return RewardProgress(if (reached) need else count % need, need, reached, text)
    }

    /** 선생님에게 가는 하루 정리 한 줄: 오늘 다 해서 목표에 닿은 날만 */
    fun rewardDigestLine(goal: RewardGoal, past: Int, today: String): String? {
        val r = reward(goal, past, today) ?: return null
        return if (today == "complete" && r.reached) "🎁 보상 목표 ${r.need}일 연속 달성! 「${r.text}」 챙겨 주세요" else null
    }
}
