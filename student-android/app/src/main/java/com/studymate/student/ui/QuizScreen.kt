package com.studymate.student.ui

import androidx.activity.compose.BackHandler
import androidx.compose.foundation.background
import androidx.compose.foundation.border
import androidx.compose.foundation.clickable
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.widthIn
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.foundation.verticalScroll
import androidx.compose.material3.OutlinedTextField
import androidx.compose.material3.Text
import androidx.compose.material3.TextButton
import androidx.compose.runtime.Composable
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableIntStateOf
import androidx.compose.runtime.mutableStateListOf
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.rememberCoroutineScope
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clip
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.sp
import com.studymate.core.QuizQuestion
import com.studymate.core.QuizResult
import com.studymate.student.Flows
import com.studymate.student.Nav
import kotlinx.coroutines.launch
import androidx.compose.foundation.layout.Spacer
import androidx.compose.foundation.layout.width

@Composable
fun QuizScreen(itemId: String, nav: Nav) {
    val ctx = LocalContext.current
    val scope = rememberCoroutineScope()
    val item = remember(itemId) { Flows.todayItem(itemId) }
    var load by remember { mutableStateOf<Flows.QuizLoad?>(null) }
    var attempt by remember { mutableIntStateOf(0) }
    val answers = remember { mutableStateListOf<String>() }
    var grading by remember { mutableStateOf(false) }
    var result by remember { mutableStateOf<QuizResult?>(null) }
    var error by remember { mutableStateOf("") }

    LaunchedEffect(itemId, attempt) {
        load = null
        val l = Flows.loadQuiz(itemId)
        answers.clear()
        answers.addAll(nav.quizDraft?.takeIf { it.first == l.questions }?.second ?: List(l.questions.size) { "" })
        load = l
    }
    BackHandler(enabled = !grading) { nav.home() }

    Column(
        Modifier
            .fillMaxSize()
            .verticalScroll(rememberScrollState())
            .padding(24.dp),
        horizontalAlignment = Alignment.CenterHorizontally,
    ) {
        Column(Modifier.widthIn(max = 820.dp), verticalArrangement = Arrangement.spacedBy(14.dp)) {
            Row(verticalAlignment = Alignment.CenterVertically) {
                Text("복습 퀴즈", fontSize = 26.sp, fontWeight = FontWeight.ExtraBold, modifier = Modifier.weight(1f))
                if (!grading) TextButton({ nav.home() }) { Text("닫기", fontSize = 17.sp) }
            }
            item?.let { Text(it.title, fontSize = 18.sp, color = C.Muted) }
            val l = load
            val res = result
            when {
                l == null -> Section { Busy("문제를 만드는 중… (AI가 오늘 공부한 걸 보고 내요)") }
                l.error.isNotBlank() -> Section(container = C.WarnSoft) {
                    Text(l.error, fontSize = 16.sp)
                    Row(horizontalArrangement = Arrangement.spacedBy(12.dp)) {
                        BigButton("다시 시도", { attempt++ })
                        if (l.canSkip) SoftButton("이번엔 건너뛰기", {
                            Flows.skipQuiz(ctx, itemId, l.error)
                            nav.home()
                        })
                    }
                    if (l.canSkip) Text("건너뛰면 선생님한테 기록이 남아요.", fontSize = 14.sp, color = C.Muted)
                }
                res != null -> {
                    Section(container = if (res.score * 2 >= res.total) C.OkSoft else C.WarnSoft) {
                        Text("${res.score} / ${res.total} 맞았어요", fontSize = 28.sp, fontWeight = FontWeight.ExtraBold)
                        Text(if (res.score == res.total) "완벽해요!" else "틀린 문제는 해설을 꼭 읽어 봐요.", fontSize = 16.sp)
                    }
                    res.questions.forEachIndexed { i, q ->
                        val ok = res.results.getOrNull(i)?.correct == true
                        Section(container = if (ok) Color.White else C.BadSoft) {
                            Row(verticalAlignment = Alignment.Top) {
                                LineIcon(if (ok) Ic.Check else Ic.Close, tint = if (ok) C.Ok else C.Bad, size = 22, modifier = Modifier.padding(top = 1.dp))
                                Spacer(Modifier.width(8.dp))
                                Text("${i + 1}. ${q.q}", fontSize = 17.sp, fontWeight = FontWeight.SemiBold)
                            }
                            Text("내 답: ${res.answers.getOrElse(i) { "" }.ifBlank { "(빈칸)" }}", fontSize = 15.sp)
                            if (!ok) Text("정답: ${q.answer}", fontSize = 15.sp, color = C.Ok)
                            res.results.getOrNull(i)?.feedback?.takeIf { it.isNotBlank() && !ok }?.let { Text("AI: $it", fontSize = 15.sp) }
                            if (q.explanation.isNotBlank()) Text("해설: ${q.explanation}", fontSize = 14.sp, color = C.Muted)
                        }
                    }
                    BigButton("확인", { nav.home() }, Modifier.fillMaxWidth())
                }
                else -> {
                    l.questions.forEachIndexed { i, q ->
                        QuestionCard(i, q, answers.getOrElse(i) { "" }) { v ->
                            if (i < answers.size) answers[i] = v
                            nav.quizDraft = l.questions to answers.toList()
                        }
                    }
                    if (grading) Section { Busy("채점하는 중…") } else BigButton(
                        "제출하기",
                        {
                            grading = true
                            error = ""
                            scope.launch {
                                try {
                                    result = Flows.gradeQuiz(ctx, itemId, answers.toList())
                                } catch (e: Exception) {
                                    error = "채점하지 못했어요: ${Flows.friendly(e)}"
                                } finally {
                                    grading = false
                                }
                            }
                        },
                        Modifier.fillMaxWidth(),
                        enabled = answers.isNotEmpty() && answers.all { it.isNotBlank() },
                        color = C.Ok,
                    )
                    if (answers.any { it.isBlank() }) Text("모든 문제에 답을 써야 제출할 수 있어요.", fontSize = 14.sp, color = C.Muted)
                }
            }
            if (error.isNotBlank()) Alert(error, fg = C.Bad, bg = C.BadSoft)
        }
    }
}

@Composable
private fun QuestionCard(i: Int, q: QuizQuestion, value: String, onChange: (String) -> Unit) {
    Section {
        Text("${i + 1}. ${q.q}", fontSize = 18.sp, fontWeight = FontWeight.SemiBold)
        if (q.type == "short") {
            OutlinedTextField(value, onChange, Modifier.fillMaxWidth(), placeholder = { Text("답을 써요") })
        } else {
            q.choices.forEachIndexed { ci, choice ->
                val selected = value == choice
                Row(
                    Modifier
                        .fillMaxWidth()
                        .clip(RoundedCornerShape(12.dp))
                        .background(if (selected) C.PrimarySoft else C.Surface2)
                        .border(2.dp, if (selected) C.Primary else Color.Transparent, RoundedCornerShape(12.dp))
                        .clickable { onChange(choice) }
                        .padding(14.dp),
                    verticalAlignment = Alignment.CenterVertically,
                ) {
                    Text("${"①②③④⑤⑥"[ci.coerceAtMost(5)]}  $choice", fontSize = 17.sp)
                }
            }
        }
    }
}
