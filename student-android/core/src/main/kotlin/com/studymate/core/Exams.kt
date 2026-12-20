package com.studymate.core

import java.time.LocalDate
import java.time.temporal.ChronoUnit

/** 시험 D-day (매니저 util.ts 의 upcomingExams 와 같은 규칙) */
object Exams {
    data class Upcoming(val name: String, val date: String, val left: Int) {
        val label: String get() = dday(left)
    }

    fun dday(left: Int) = if (left == 0) "D-day" else "D-$left"

    /** 오늘 이후 시험만, 가까운 순 */
    fun upcoming(exams: List<Exam>, today: LocalDate): List<Upcoming> =
        exams.mapNotNull { e ->
            val d = runCatching { LocalDate.parse(e.date) }.getOrNull() ?: return@mapNotNull null
            if (e.name.isBlank()) return@mapNotNull null
            val left = ChronoUnit.DAYS.between(today, d).toInt()
            if (left < 0) null else Upcoming(e.name.trim(), e.date, left)
        }.sortedBy { it.left }
}
