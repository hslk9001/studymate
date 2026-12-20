package com.studymate.core

/**
 * 오답 노트: 최근 퀴즈에서 틀린 문제를 모아 다시 풀어 보게 한다.
 * 「이제 알아요」를 누른 문제는 notebook/{key} 문서로 남겨서 태블릿·아이폰·매니저가 같이 본다.
 * key = "{제출 id}_{문제 번호}" (웹앱 notebook.ts 와 같은 규칙)
 */
object Notebook {
    /** 며칠 전 퀴즈까지 모을지 */
    const val DAYS = 28

    data class Wrong(
        val key: String,
        val date: String,
        val title: String,
        val subject: String,
        val q: QuizQuestion,
        val given: String,
        val feedback: String,
        val createdAt: Long,
    )

    /** 퀴즈 제출 하나에서 틀린 문제들 */
    fun wrongOf(subId: String, date: String, createdAt: Long, data: SubmissionData): List<Wrong> {
        val quiz = data.quiz ?: return emptyList()
        return quiz.questions.mapIndexedNotNull { i, q ->
            val r = quiz.results.getOrNull(i) ?: return@mapIndexedNotNull null
            if (r.correct || q.q.isBlank()) null
            else Wrong("${subId}_$i", date, data.title, data.subject, q, quiz.answers.getOrElse(i) { "" }, r.feedback, createdAt)
        }
    }

    /** 최신순, 같은 문제를 여러 번 틀렸으면 가장 최근 것만 */
    fun collect(list: List<Wrong>): List<Wrong> =
        list.sortedByDescending { it.createdAt }.distinctBy { norm(it.q.q) }

    /** 객관식 다시 풀기 채점 (보기 글자 그대로, 공백·대소문자 무시) */
    fun isRight(q: QuizQuestion, given: String): Boolean = norm(given) == norm(q.answer)

    /** 과목 칩에 쓸 이름 (없으면 일정 제목) */
    fun subjectOf(w: Wrong): String = w.subject.ifBlank { w.title }.ifBlank { "기타" }

    fun norm(s: String) = s.trim().lowercase().replace(Regex("\\s+"), " ")
}
