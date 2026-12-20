package com.studymate.core

import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertTrue
import org.junit.Test

class NotebookTest {
    private val q1 = QuizQuestion(id = "q1", type = "mc", q = "물의 화학식은?", choices = listOf("H2O", "CO2"), answer = "H2O")
    private val q2 = QuizQuestion(id = "q2", type = "short", q = "광합성에 필요한 기체는?", answer = "이산화탄소", explanation = "식물은 CO2를 흡수")
    private fun sub(score: List<Boolean>, answers: List<String>) = SubmissionData(
        title = "통합과학 복습",
        subject = "과학",
        quiz = QuizResult(listOf(q1, q2), answers, score.map { QuizItemResult(it, if (it) "" else "다시 봐요") }, score.count { it }, 2),
    )

    @Test
    fun picksOnlyWrongOnes() {
        val w = Notebook.wrongOf("s1", "2027-01-11", 100, sub(listOf(true, false), listOf("H2O", "산소")))
        assertEquals(1, w.size)
        assertEquals("s1_1", w[0].key)
        assertEquals("산소", w[0].given)
        assertEquals("다시 봐요", w[0].feedback)
        assertEquals("과학", Notebook.subjectOf(w[0]))
        assertTrue(Notebook.wrongOf("s2", "d", 1, SubmissionData(title = "사진")).isEmpty())
    }

    @Test
    fun newestFirstAndNoRepeats() {
        val old = Notebook.wrongOf("a", "2027-01-10", 100, sub(listOf(false, false), listOf("CO2", "산소")))
        val new = Notebook.wrongOf("b", "2027-01-12", 300, sub(listOf(true, false), listOf("H2O", "질소")))
        val all = Notebook.collect(old + new)
        assertEquals(listOf("b_1", "a_0"), all.map { it.key })
        assertEquals("질소", all[0].given)
    }

    @Test
    fun grading() {
        assertTrue(Notebook.isRight(q1, " h2o "))
        assertFalse(Notebook.isRight(q1, "CO2"))
        assertEquals("기타", Notebook.subjectOf(Notebook.Wrong("k", "d", "", "", q1, "", "", 0)))
    }
}
