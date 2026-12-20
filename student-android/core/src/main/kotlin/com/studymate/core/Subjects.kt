package com.studymate.core

/**
 * 과목별 기본 규칙. manager/src/subjects.ts 와 같은 내용을 유지한다.
 * - 수학: 문제와 풀이 과정 위주로 사진 확인
 * - 국어·영어: 밑줄·필기가 있는지 확인
 * - 탐구(과학·사회)·한국사: 공부한 개념 페이지를 찍고, 그 사진으로 복습 퀴즈 자동 출제
 */
object Subjects {
    enum class Group(val label: String) { MATH("수학"), KOREAN("국어"), ENGLISH("영어"), INQUIRY("탐구"), HISTORY("한국사"), OTHER("기타") }

    private val KEYWORDS: List<Pair<Group, List<String>>> = listOf(
        Group.HISTORY to listOf("한국사"),
        Group.MATH to listOf("수학", "수1", "수2", "수Ⅰ", "수Ⅱ", "미적", "확통", "확률과 통계", "기하", "대수", "쎈", "개념원리", "정석", "rpm", "마플"),
        Group.KOREAN to listOf("국어", "문학", "독서", "비문학", "언매", "언어와 매체", "화작", "화법", "작문", "고전"),
        Group.ENGLISH to listOf("영어", "영단어", "영문법", "단어장", "보카", "voca", "english", "리딩", "듣기"),
        Group.INQUIRY to listOf(
            "탐구", "과학", "사회", "물리", "화학", "생명", "생물", "지구", "통과", "통사", "사문", "사회문화", "윤리", "생윤", "윤사",
            "지리", "한지", "세지", "세계사", "동아시아", "동사", "경제", "정치", "정법", "법과",
        ),
    )

    fun group(subject: String, title: String = ""): Group {
        for (text in listOf(subject, title)) {
            val t = text.lowercase().replace(Regex("""\s+"""), " ").replace("독서실", "")
            if (t.isBlank() || t == "기타") continue
            for ((g, words) in KEYWORDS) if (words.any { t.contains(it.lowercase()) }) return g
        }
        return Group.OTHER
    }

    fun group(item: ScheduleItem): Group = group(item.subject, item.title)

    fun quizByDefault(g: Group): Boolean = g == Group.INQUIRY || g == Group.HISTORY

    fun photoHint(g: Group): String = when (g) {
        Group.MATH -> "푼 문제와 풀이 과정이 보이게 찍어요."
        Group.KOREAN, Group.ENGLISH -> "밑줄 긋고 필기한 지문이 보이게 찍어요."
        Group.INQUIRY, Group.HISTORY -> "오늘 공부한 개념 페이지를 찍어요. 이 사진으로 복습 퀴즈가 나와요."
        Group.OTHER -> "한 것이 잘 보이게 찍어요."
    }

    fun judgeRubric(g: Group): String = when (g) {
        Group.MATH -> "수학: 문제와 풀이 과정을 위주로 봐요. 답만 적혀 있거나 풀이가 거의 없으면 믿기 어려워요. 채점·오답 표시가 있으면 좋아요."
        Group.KOREAN -> "국어: 지문에 밑줄, 표시, 필기가 있는지 확인해요. 깨끗한 지문만 있으면 읽었다는 증거가 약해요."
        Group.ENGLISH -> "영어: 지문·문장에 밑줄, 표시, 단어 뜻 필기가 있는지 확인해요. 깨끗한 페이지만 있으면 증거가 약해요."
        Group.INQUIRY, Group.HISTORY -> "탐구·한국사: 공부한 개념 페이지(교과서·개념서·필기 노트)를 찍은 사진이에요. 과목과 범위에 맞는 개념 페이지이고 내용이 읽히면 통과예요. 밑줄·필기가 있으면 더 좋아요. 이 사진으로 복습 퀴즈를 내므로 글자가 읽히지 않으면 다시 찍게 해요."
        Group.OTHER -> ""
    }

    /** 과목을 알아냈을 때 기본 규칙: 복습 퀴즈는 탐구·한국사만 자동, 나머지는 자동 퀴즈를 끈다 (직접 넣은 문제는 그대로) */
    fun applyDefaults(item: ScheduleItem, quizCount: Int): ScheduleItem {
        if (item.kind != "study") return item
        val g = group(item)
        val q = item.quiz
        val quiz = when {
            item.requirePhoto && quizByDefault(g) && q.mode == "none" -> q.copy(mode = "auto", count = quizCount.takeIf { it > 0 } ?: q.count)
            !(item.requirePhoto && quizByDefault(g)) && q.mode == "auto" -> q.copy(mode = "none")
            else -> q
        }
        return item.copy(quiz = quiz)
    }
}
