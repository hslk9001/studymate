package com.studymate.core

import org.junit.Assert.assertEquals
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Test

class StreakTest {
    private fun item(id: String, kind: String = "study", photo: Boolean = true, end: String = "10:00") =
        ScheduleItem(id = id, start = "09:00", end = end, title = id, kind = kind, requirePhoto = photo)

    @Test
    fun countsBackFromYesterdaySkippingFreeDays() {
        val today = "2027-01-11"
        val reviews = mapOf("2027-01-07_a" to Review(status = "exempt"))
        val subs = listOf(
            Streak.SubLite("2027-01-10", "a", "submitted"),
            Streak.SubLite("2027-01-10", "b", "approved"),
            Streak.SubLite("2027-01-09", "a", "flagged"),
            Streak.SubLite("2027-01-06", "a", "ai_rejected"),
            Streak.SubLite("2027-01-05", "a", "submitted"),
        )
        val sch = mapOf(
            "2027-01-10" to Schedule(items = listOf(item("a"), item("b"), item("r", kind = "rest", photo = false))),
            "2027-01-09" to Schedule(items = listOf(item("a"))),
            // 1/8: 일정 없음 → 건너뜀
            "2027-01-07" to Schedule(items = listOf(item("a"))), // 선생님이 면제
            "2027-01-06" to Schedule(items = listOf(item("a"))), // AI 반려만 → 놓침
            "2027-01-05" to Schedule(items = listOf(item("a"))),
        )
        val dates = (1..7).map { java.time.LocalDate.parse(today).minusDays(it.toLong()).toString() }
        val results = dates.map { Streak.dayResult(it, sch[it], subs, reviews, today, 0) }
        assertEquals(3, Streak.past(results))
        assertEquals(Streak.DayResult("2027-01-10", 2, 2, 0, 0), results[0])
        // 퀴즈 칸은 제출이 있어야 함
        val quizDay = Schedule(items = listOf(item("q", kind = "quiz", photo = false)))
        assertEquals(1, Streak.dayResult("2027-01-04", quizDay, emptyList(), emptyMap(), today, 0).missed)
        // 오늘 아직 안 끝난 일정은 later
        assertEquals(1, Streak.dayResult(today, Schedule(items = listOf(item("x", end = "23:00"))), emptyList(), emptyMap(), today, 600).later)
    }

    @Test
    fun todayAndMessages() {
        assertEquals("none", Streak.todayStatus(emptyList()))
        assertEquals("complete", Streak.todayStatus(listOf("done", "exempt")))
        assertEquals("broken", Streak.todayStatus(listOf("done", "missed")))
        assertEquals("progress", Streak.todayStatus(listOf("done", "awaiting")))
        assertEquals("🔥 4일 연속 다 했어요!", Streak.message(3, "complete"))
        assertEquals("🔥 3일 연속 중 · 오늘도 다 하면 4일!", Streak.message(3, "progress"))
        assertEquals("오늘 할 일을 다 하면 🔥 1일째!", Streak.message(0, "progress"))
        assertNull(Streak.message(0, "broken"))
        assertNull(Streak.message(0, "none"))
        assertEquals("🔥 3일 연속 다 했어요", Streak.digestLine(2, "complete"))
        assertNull(Streak.digestLine(0, "complete"))
        assertEquals("💔 5일 연속 기록이 오늘 끊겼어요", Streak.digestLine(5, "broken"))
    }

    @Test
    fun rewardGoal() {
        val g = RewardGoal(7, " 주말 게임 1시간 ")
        assertNull(Streak.reward(RewardGoal(7, ""), 3, "progress"))
        assertNull(Streak.reward(RewardGoal(1, "x"), 3, "progress"))
        assertEquals(Streak.RewardProgress(4, 7, false, "주말 게임 1시간"), Streak.reward(g, 4, "progress"))
        assertEquals("7일 연속 다 하면 「주말 게임 1시간」", Streak.reward(g, 4, "progress")!!.label)
        // 오늘 다 해서 7일째: 달성 + 하루 정리 줄
        val hit = Streak.reward(g, 6, "complete")!!
        assertTrue(hit.reached)
        assertEquals(7, hit.have)
        assertEquals("🎉 7일 연속 달성! 「주말 게임 1시간」", hit.label)
        assertEquals("🎁 보상 목표 7일 연속 달성! 「주말 게임 1시간」 챙겨 주세요", Streak.rewardDigestLine(g, 6, "complete"))
        // 다음 날(아직 진행 중)도 달성으로 보이지만 정리 줄은 다시 안 간다
        assertTrue(Streak.reward(g, 7, "progress")!!.reached)
        assertNull(Streak.rewardDigestLine(g, 7, "progress"))
        // 그다음 날 다 하면 1/7 부터 다시, 14일째에 또 달성
        assertEquals(1, Streak.reward(g, 7, "complete")!!.have)
        assertTrue(Streak.reward(g, 13, "complete")!!.reached)
        // 끊기면 0/7
        assertEquals(Streak.RewardProgress(0, 7, false, "주말 게임 1시간"), Streak.reward(g, 5, "broken"))
        assertNull(Streak.rewardDigestLine(g, 5, "broken"))
    }
}
