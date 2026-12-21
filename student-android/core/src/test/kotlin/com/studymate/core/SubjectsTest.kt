package com.studymate.core

import org.junit.Assert.assertEquals
import org.junit.Assert.assertTrue
import org.junit.Test

class SubjectsTest {
    private fun study(subject: String, title: String = "", photo: Boolean = true) =
        ScheduleItem(id = "a", start = "09:00", end = "10:00", title = title, subject = subject, kind = "study", requirePhoto = photo)

    @Test
    fun groups() {
        assertEquals(Subjects.Group.MATH, Subjects.group("수학"))
        assertEquals(Subjects.Group.HISTORY, Subjects.group("한국사"))
        assertEquals(Subjects.Group.INQUIRY, Subjects.group("과학"))
        assertEquals(Subjects.Group.INQUIRY, Subjects.group("기타", "통합사회 개념 정리"))
        assertEquals(Subjects.Group.ENGLISH, Subjects.group("", "영단어 50개"))
        assertEquals(Subjects.Group.OTHER, Subjects.group("기타", "독서실 이동"))
    }

    @Test
    fun quizOnlyForInquiryAndHistory() {
        assertEquals("auto", Subjects.applyDefaults(study("한국사"), 4).quiz.mode)
        assertEquals(4, Subjects.applyDefaults(study("과학"), 4).quiz.count)
        assertEquals("none", Subjects.applyDefaults(study("수학"), 4).quiz.mode)
        assertEquals("none", Subjects.applyDefaults(study("국어").copy(quiz = QuizSpec(mode = "auto")), 3).quiz.mode)
        assertEquals("none", Subjects.applyDefaults(study("한국사", photo = false), 3).quiz.mode)
        // 선생님이 직접 넣은 문제는 건드리지 않는다
        assertEquals("manual", Subjects.applyDefaults(study("수학").copy(quiz = QuizSpec(mode = "manual")), 3).quiz.mode)
    }

    @Test
    fun qnaAutoAiNightWindow() {
        val s = Settings()
        assertTrue(s.qnaAutoNow(22)); assertTrue(s.qnaAutoNow(23)); assertTrue(s.qnaAutoNow(0)); assertTrue(s.qnaAutoNow(7))
        assertTrue(!s.qnaAutoNow(8)); assertTrue(!s.qnaAutoNow(12)); assertTrue(!s.qnaAutoNow(21))
        assertTrue(Settings(qnaAutoAi = true).qnaAutoNow(12))
        assertTrue(!Settings(qnaAutoNight = false).qnaAutoNow(23))
    }
}
