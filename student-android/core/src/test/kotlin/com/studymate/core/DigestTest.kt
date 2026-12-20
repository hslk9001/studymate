package com.studymate.core

import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Test

class DigestTest {
    private fun item(id: String, start: String, end: String, title: String, kind: String = "study", photo: Boolean = true) =
        ScheduleItem(id = id, start = start, end = end, title = title, kind = kind, requirePhoto = photo)

    private val day = "2027-01-11"
    private val sch = Schedule(
        date = day,
        items = listOf(
            item("a", "09:00", "10:30", "수학"),
            item("b", "10:40", "11:40", "영어"),
            item("c", "12:00", "13:00", "점심", kind = "meal", photo = false),
            item("d", "13:00", "13:20", "복습 퀴즈", kind = "quiz", photo = false),
            item("e", "20:00", "21:00", "한국사"),
            item("z", "23:00", "07:00", "잠", kind = "sleep", photo = false),
        ),
    )

    @Test
    fun dueIsThirtyMinutesAfterLastNonSleepItem() {
        assertEquals(21 * 60 + 30, Digest.dueMin(sch))
        assertNull(Digest.dueMin(null))
        assertNull(Digest.dueMin(Schedule(date = day)))
        // 자정을 넘기는 일정은 24:00 에 끝난 것으로 보고, 늦어도 23:55
        val late = Schedule(items = listOf(item("x", "22:00", "00:30", "야간 자습")))
        assertEquals(23 * 60 + 55, Digest.dueMin(late))
        val onlySleep = Schedule(items = listOf(item("z", "22:00", "07:00", "잠", kind = "sleep", photo = false)))
        assertNull(Digest.dueMin(onlySleep))
    }

    @Test
    fun summarizesTheDay() {
        val states = mapOf("a" to "done", "b" to "missed", "c" to "", "d" to "done", "e" to "exempt")
        val progress = mapOf(
            progressKey(day, "a") to ItemProgress(distractions = 2),
            progressKey(day, "b") to ItemProgress(distractions = 1),
            progressKey(day, "d") to ItemProgress(
                quizQuestions = listOf(QuizQuestion(), QuizQuestion(), QuizQuestion()),
                quizScore = 2,
            ),
            // 다른 날 기록은 세지 않는다
            progressKey("2027-01-10", "a") to ItemProgress(distractions = 9),
        )
        val m = Digest.build(day, "민수", sch, states, progress)!!
        assertEquals("📊 민수 오늘 정리: 인증 3/4", m.title)
        assertTrue(m.body, m.body.contains("✅ 인증 3/4 · 못 한 것: 영어"))
        assertTrue(m.body, m.body.contains("🧠 퀴즈 2/3"))
        assertTrue(m.body, m.body.contains("🎮 태블릿 오락 시도 3번"))
        assertTrue(m.body, m.body.contains("⏱️ 공부 계획 3시간 50분"))
        assertEquals(3, m.priority)
    }

    @Test
    fun examsCountdown() {
        val today = java.time.LocalDate.parse(day)
        val exams = listOf(
            Exam("1", "기말고사", "2027-01-23"),
            Exam("2", "단원평가", "2027-01-11"),
            Exam("3", "지난 시험", "2027-01-05"),
            Exam("4", "", "2027-01-20"),
            Exam("5", "날짜 틀림", "1월 30일"),
            Exam("6", "모의고사", "2027-06-01"),
        )
        val up = Exams.upcoming(exams, today)
        assertEquals(listOf("단원평가", "기말고사", "모의고사"), up.map { it.name })
        assertEquals(listOf("D-day", "D-12"), up.take(2).map { it.label })
        val m = Digest.build(day, "민수", sch, emptyMap(), emptyMap(), exams = up)!!
        // 60일 넘게 남은 시험은 하루 정리에 안 넣는다
        assertTrue(m.body, m.body.contains("🎯 단원평가 D-day · 기말고사 D-12"))
        assertFalse(m.body, m.body.contains("모의고사"))
    }

    @Test
    fun quietDayIsLowPriorityAndTutorModeSkipsApps() {
        val states = mapOf("a" to "done", "b" to "done", "d" to "done", "e" to "done")
        val m = Digest.build(day, "민수", sch, states, emptyMap())!!
        assertTrue(m.body, m.body.contains("· 다 했어요"))
        assertTrue(m.body, m.body.contains("🎮 태블릿 오락 시도 없음"))
        assertEquals(2, m.priority)

        val busy = mapOf(progressKey(day, "a") to ItemProgress(distractions = 5))
        val t = Digest.build(day, "민수", sch, states, busy, watchApps = false)!!
        assertFalse(t.body, t.body.contains("오락"))
        assertEquals(2, t.priority)

        assertNull(Digest.build(day, "민수", Schedule(date = day), states, emptyMap()))
        val noPhoto = Schedule(items = listOf(item("c", "12:00", "13:00", "점심", kind = "meal", photo = false)))
        assertEquals("📊 민수 오늘 정리: 일정 1개", Digest.build(day, "민수", noPhoto, emptyMap(), emptyMap())!!.title)
    }

    @Test
    fun tomorrowLine() {
        assertEquals("📅 내일 일과표가 아직 없어요. 오늘 밤에 넣어 주세요!", Digest.tomorrowLine(null))
        assertEquals("📅 내일 일과표가 아직 없어요. 오늘 밤에 넣어 주세요!", Digest.tomorrowLine(Schedule("d", listOf(item("z", "23:00", "07:00", "취침", kind = "sleep")))))
        val sch = Schedule(
            "d",
            listOf(
                item("c", "13:00", "14:00", "점심", kind = "meal", photo = false),
                item("a", "09:00", "10:00", "수학"),
                item("q", "11:00", "11:30", "퀴즈", kind = "quiz", photo = false),
                item("z", "23:00", "07:00", "취침", kind = "sleep", photo = false),
            ),
        )
        assertEquals("📅 내일: 공부 2개 · 09:00 시작", Digest.tomorrowLine(sch))
        assertEquals("📅 내일: 일정 1개 · 12:00 시작", Digest.tomorrowLine(Schedule("d", listOf(item("m", "12:00", "13:00", "점심", kind = "meal", photo = false)))))
    }
}
