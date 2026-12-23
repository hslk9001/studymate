package com.studymate.student.ui

import android.graphics.Bitmap
import androidx.activity.compose.BackHandler
import androidx.compose.foundation.Image
import androidx.compose.foundation.background
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.FlowRow
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.heightIn
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.widthIn
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.foundation.verticalScroll
import androidx.compose.material3.FilterChip
import androidx.compose.material3.OutlinedTextField
import androidx.compose.material3.Text
import androidx.compose.material3.TextButton
import androidx.compose.runtime.Composable
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.rememberCoroutineScope
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clip
import androidx.compose.ui.graphics.asImageBitmap
import androidx.compose.ui.layout.ContentScale
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.sp
import com.studymate.core.AiFeatures
import com.studymate.core.Question
import com.studymate.core.qnaAutoNow
import com.studymate.core.josa
import com.studymate.student.Clock
import com.studymate.student.Flows
import com.studymate.student.LocalState
import com.studymate.student.Nav
import com.studymate.student.PhotoUtil
import com.studymate.student.Qna
import com.studymate.student.Remote
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.launch
import kotlinx.coroutines.withContext
import java.io.File
import java.time.Instant
import java.time.format.DateTimeFormatter

private val SUBJECTS = listOf("국어", "수학", "영어", "탐구", "한국사", "기타")
private val WHEN_FMT = DateTimeFormatter.ofPattern("M/d HH:mm")

private fun whenText(at: Long) = Instant.ofEpochMilli(at).atZone(Clock.ZONE).format(WHEN_FMT)

/** 질문함: 모르는 걸 글이나 사진으로 묻고, 선생님(또는 AI)의 답을 본다 */
@Composable
fun QnaScreen(st: LocalState, nav: Nav) {
    val ctx = LocalContext.current
    val scope = rememberCoroutineScope()
    var writing by remember { mutableStateOf(st.questions.isEmpty() || nav.qnaDraft.isNotBlank()) }
    var text by nav::qnaDraft
    var subject by remember { mutableStateOf("") }
    var camera by remember { mutableStateOf(false) }
    var raw by remember { mutableStateOf<File?>(null) }
    var preview by remember { mutableStateOf<Bitmap?>(null) }
    var busy by remember { mutableStateOf(false) }
    var error by remember { mutableStateOf("") }
    var sent by remember { mutableStateOf(false) }
    val s = st.settings

    LaunchedEffect(Unit) { Qna.refreshNow(ctx) }
    BackHandler(enabled = !busy) {
        if (camera) camera = false else {
            raw?.delete()
            nav.home()
        }
    }

    Column(
        Modifier.fillMaxSize().verticalScroll(rememberScrollState()).padding(24.dp),
        horizontalAlignment = Alignment.CenterHorizontally,
    ) {
        Column(Modifier.widthIn(max = 900.dp), verticalArrangement = Arrangement.spacedBy(14.dp)) {
            Row(verticalAlignment = Alignment.CenterVertically) {
                Text("질문하기", fontSize = 26.sp, fontWeight = FontWeight.ExtraBold, modifier = Modifier.weight(1f))
                if (!busy) TextButton({ raw?.delete(); nav.home() }) { Text("닫기", fontSize = 17.sp) }
            }

            if (!writing) {
                BigButton("새 질문 쓰기", { writing = true; sent = false })
                if (sent) Alert("보냈어요! ${josa(s.managerName, "이", "가")} 답하면 알림이 와요." + if (s.qnaAutoNow(Clock.minuteOfDay() / 60) && Remote.hasAi(st, AiFeatures.QNA)) " AI가 먼저 답해 줄 수도 있어요." else "", fg = C.Ok, bg = C.OkSoft)
            } else {
                Section(title = "새 질문") {
                    Text("과목", fontSize = 15.sp, color = C.Muted)
                    FlowRow(horizontalArrangement = Arrangement.spacedBy(8.dp)) {
                        SUBJECTS.forEach { sub ->
                            FilterChip(selected = subject == sub, onClick = { subject = if (subject == sub) "" else sub }, label = { Text(sub, fontSize = 15.sp) })
                        }
                    }
                    OutlinedTextField(
                        value = text,
                        onValueChange = { text = it.take(2000) },
                        modifier = Modifier.fillMaxWidth().heightIn(min = 140.dp),
                        placeholder = { Text("모르는 걸 적어 줘요. 예) 3번 문제에서 왜 x=2가 되는지 모르겠어요") },
                        enabled = !busy,
                    )
                    when {
                        camera -> CameraPermissionGate {
                            CameraView(
                                Modifier.fillMaxWidth().heightIn(min = 360.dp, max = 560.dp),
                                onCaptured = { f ->
                                    raw?.delete()
                                    raw = f
                                    camera = false
                                    scope.launch {
                                        preview = try {
                                            withContext(Dispatchers.Default) { PhotoUtil.preview(f) }
                                        } catch (e: Exception) {
                                            null
                                        }
                                    }
                                },
                                hint = "문제가 잘 보이게",
                            )
                        }
                        raw != null -> {
                            preview?.let {
                                Image(it.asImageBitmap(), null, Modifier.fillMaxWidth().heightIn(max = 380.dp), contentScale = ContentScale.Fit)
                            }
                            Row(horizontalArrangement = Arrangement.spacedBy(10.dp)) {
                                SoftButton("다시 찍기", { raw?.delete(); raw = null; preview = null; camera = true }, enabled = !busy)
                                SoftButton("사진 빼기", { raw?.delete(); raw = null; preview = null }, enabled = !busy)
                            }
                        }
                        else -> SoftButton("문제 사진 찍기 (선택)", { camera = true }, enabled = !busy)
                    }
                    if (busy) Busy("보내는 중…")
                    Row(horizontalArrangement = Arrangement.spacedBy(12.dp)) {
                        BigButton("보내기", {
                            if (text.isBlank() && raw == null) {
                                error = "질문을 적거나 사진을 찍어 줘요"
                                return@BigButton
                            }
                            busy = true
                            error = ""
                            scope.launch {
                                try {
                                    Qna.ask(ctx, text, subject, raw)
                                    raw = null
                                    preview = null
                                    text = ""
                                    writing = false
                                    sent = true
                                } catch (e: Exception) {
                                    error = "보내지 못했어요: ${Flows.friendly(e)}"
                                } finally {
                                    busy = false
                                }
                            }
                        }, enabled = !busy && !camera, color = C.Ok)
                        if (st.questions.isNotEmpty()) SoftButton("취소", { raw?.delete(); raw = null; preview = null; camera = false; writing = false }, enabled = !busy)
                    }
                }
            }
            if (error.isNotBlank()) Alert(error, fg = C.Bad, bg = C.BadSoft)

            if (st.questions.isNotEmpty()) {
                Text("내 질문", fontSize = 18.sp, fontWeight = FontWeight.Bold)
                st.questions.forEach { q -> QuestionCard(q, st) }
            }
        }
    }
}

@Composable
private fun QuestionCard(q: Question, st: LocalState) {
    val unread = q.answers.size > (st.qnaSeen[q.id] ?: 0)
    LaunchedEffect(q.id, q.answers.size) { if (unread) Qna.markSeen(q) }
    val (label, fg, bg) = when {
        q.status == "closed" -> Triple("끝남", C.Muted, C.Surface3)
        q.answers.isNotEmpty() -> Triple(if (unread) "새 답" else "답 왔음", C.Ok, C.OkSoft)
        else -> Triple("기다리는 중", C.Warn, C.WarnSoft)
    }
    // 새 답이 온 질문은 초록 테두리로 (라벨 색이 배경에 묻히지 않게 바탕은 흰색 그대로)
    Section(border = if (unread) C.Ok.copy(alpha = 0.45f) else C.Line) {
        Row(verticalAlignment = Alignment.CenterVertically, horizontalArrangement = Arrangement.spacedBy(8.dp)) {
            Pill(label, fg, bg)
            if (q.subject.isNotBlank()) Pill(q.subject, C.Text2, C.Surface3)
            if (q.hasPhoto) MiniTag("사진")
            Text(whenText(q.createdAt), fontSize = 13.sp, color = C.Muted)
        }
        Text(q.text.ifBlank { "(사진으로 질문)" }, fontSize = 17.sp)
        q.answers.forEach { a ->
            Column(
                Modifier.fillMaxWidth().clip(RoundedCornerShape(14.dp)).background(if (a.by == "ai") C.VioletSoft else C.OkSoft).padding(12.dp),
                verticalArrangement = Arrangement.spacedBy(4.dp),
            ) {
                Text((if (a.by == "ai") "AI" else "${st.settings.managerName}") + " · " + whenText(a.at), fontSize = 13.sp, color = C.Muted)
                Text(a.text, fontSize = 16.sp)
            }
        }
        if (q.answers.any { it.by == "ai" } && q.answers.none { it.by != "ai" }) {
            Text("AI 답은 틀릴 수도 있어요. 모르겠으면 ${st.settings.managerName}에게 다시 물어봐요.", fontSize = 13.sp, color = C.Muted)
        }
        if (q.status != "closed" && q.answers.isNotEmpty()) {
            SoftButton("이해했어요 (끝내기)", { Qna.close(q) })
        }
    }
}
