package com.studymate.student.ui

import android.graphics.Bitmap
import androidx.activity.compose.BackHandler
import androidx.compose.foundation.Image
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.heightIn
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.widthIn
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.verticalScroll
import androidx.compose.material3.Text
import androidx.compose.material3.TextButton
import androidx.compose.runtime.Composable
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.rememberCoroutineScope
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.graphics.asImageBitmap
import androidx.compose.ui.layout.ContentScale
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.sp
import com.studymate.core.josa
import com.studymate.student.Flows
import com.studymate.student.Nav
import com.studymate.student.PhotoUtil
import com.studymate.student.Screen
import com.studymate.student.Store
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.launch
import kotlinx.coroutines.withContext
import java.io.File

@Composable
fun CaptureScreen(itemId: String, nav: Nav) {
    val ctx = LocalContext.current
    val scope = rememberCoroutineScope()
    val st = Store.current
    val item = Flows.todayItem(itemId, st)
    var raw by remember { mutableStateOf<File?>(null) }
    var preview by remember { mutableStateOf<Bitmap?>(null) }
    var busy by remember { mutableStateOf(false) }
    var result by remember { mutableStateOf<Flows.PhotoOutcome?>(null) }
    var error by remember { mutableStateOf("") }
    BackHandler(enabled = !busy) {
        raw?.delete()
        nav.home()
    }

    Column(
        Modifier
            .fillMaxSize()
            .verticalScroll(rememberScrollState())
            .padding(24.dp),
        horizontalAlignment = Alignment.CenterHorizontally,
    ) {
        Column(Modifier.widthIn(max = 900.dp), verticalArrangement = Arrangement.spacedBy(14.dp)) {
            Row(verticalAlignment = Alignment.CenterVertically) {
                Text("인증 사진", fontSize = 26.sp, fontWeight = FontWeight.ExtraBold, modifier = Modifier.weight(1f))
                if (!busy) TextButton({ raw?.delete(); nav.home() }) { Text("닫기", fontSize = 17.sp) }
            }
            if (item == null) {
                Alert("오늘 일과표에서 이 일정을 찾을 수 없어요.")
                return@Column
            }
            Section {
                Text(item.title, fontSize = 22.sp, fontWeight = FontWeight.Bold)
                val info = listOf(item.subject, item.detail).filter { it.isNotBlank() && it != "기타" }
                if (info.isNotEmpty()) Text(info.joinToString(" · "), fontSize = 16.sp)
                Text(
                    com.studymate.core.Subjects.photoHint(com.studymate.core.Subjects.group(item)) +
                        (if (item.criteria.isNotBlank()) " ${item.criteria}" else " 페이지 번호나 날짜가 나오면 더 좋아요."),
                    fontSize = 15.sp, color = C.Muted,
                )
            }

            val r = result
            when {
                r != null -> ResultCard(r, item.needsQuiz, onRetake = {
                    result = null
                    raw = null
                    preview = null
                }, onQuiz = { nav.screen = Screen.Quiz(item.id) }, onDone = { nav.home() })
                busy -> Section { Busy("AI가 사진을 확인하는 중… (10~30초)") }
                raw != null -> {
                    preview?.let {
                        Image(
                            it.asImageBitmap(), null,
                            modifier = Modifier.fillMaxWidth().heightIn(max = 560.dp),
                            contentScale = ContentScale.Fit,
                        )
                    }
                    Row(horizontalArrangement = Arrangement.spacedBy(12.dp)) {
                        SoftButton("다시 찍기", {
                            raw?.delete()
                            raw = null
                            preview = null
                        })
                        BigButton("이 사진으로 제출", {
                            val f = raw ?: return@BigButton
                            busy = true
                            error = ""
                            scope.launch {
                                try {
                                    result = Flows.submitPhoto(ctx, item.id, f)
                                } catch (e: Exception) {
                                    error = "제출하지 못했어요: ${Flows.friendly(e)}"
                                } finally {
                                    busy = false
                                    raw = null
                                    preview = null
                                }
                            }
                        }, color = C.Ok)
                    }
                }
                else -> CameraPermissionGate {
                    CameraView(
                        Modifier.fillMaxWidth().heightIn(min = 420.dp, max = 640.dp),
                        onCaptured = { f ->
                            raw = f
                            scope.launch {
                                preview = try {
                                    withContext(Dispatchers.Default) { PhotoUtil.preview(f) }
                                } catch (e: Exception) {
                                    null
                                }
                            }
                        },
                        hint = "공부한 것이 화면에 꽉 차게",
                    )
                }
            }
            if (error.isNotBlank()) Alert(error, fg = C.Bad, bg = C.BadSoft)
        }
    }
}

@Composable
private fun ResultCard(r: Flows.PhotoOutcome, itemHasQuiz: Boolean, onRetake: () -> Unit, onQuiz: () -> Unit, onDone: () -> Unit) {
    val s = Store.current.settings
    val (title, bg, fg) = when (r.status) {
        "submitted" -> Triple("통과! (${r.verdict.score}점)", C.OkSoft, C.Ok)
        "flagged" -> Triple(if (r.aiFailed) "${s.managerName}한테 보냈어요" else "${s.managerName}한테 확인을 맡겼어요", C.WarnSoft, C.Warn)
        "ai_rejected" -> Triple("다시 찍어 주세요", C.BadSoft, C.Bad)
        "escalated" -> Triple("${josa(s.managerName, "이", "가")} 직접 확인해야 해요", C.BadSoft, C.Bad)
        else -> Triple(r.status, C.PrimarySoft, C.Primary)
    }
    Section(container = bg) {
        Text(title, fontSize = 24.sp, fontWeight = FontWeight.ExtraBold, color = fg)
        if (r.verdict.studentFeedback.isNotBlank()) Text(r.verdict.studentFeedback, fontSize = 17.sp)
        when (r.status) {
            "ai_rejected" -> Text(
                "앞으로 ${r.retakesLeft}번 더 통과 못 하면 ${josa(s.managerName, "이", "가")} 직접 확인하고, 그동안 " +
                    if (s.escalation == "lock") "태블릿이 잠겨요." else "그냥 넘어가요.",
                fontSize = 15.sp, color = C.Muted,
            )
            "escalated" -> Text(
                if (s.escalation == "lock") "${josa(s.managerName, "이", "가")} 승인할 때까지 태블릿이 잠겨요. 더 잘 찍어서 다시 내도 돼요." else "${josa(s.managerName, "이", "가")} 나중에 확인해요.",
                fontSize = 15.sp, color = C.Muted,
            )
        }
        Row(horizontalArrangement = Arrangement.spacedBy(12.dp)) {
            when {
                r.needsQuiz -> BigButton("복습 퀴즈 풀기", onQuiz)
                r.status == "ai_rejected" || r.status == "escalated" -> {
                    BigButton("다시 찍기", onRetake)
                    SoftButton("나중에", onDone)
                }
                else -> BigButton("확인", onDone)
            }
        }
        if (r.needsQuiz && itemHasQuiz) Text("퀴즈까지 풀어야 이 일정이 끝나요.", fontSize = 14.sp, color = C.Muted)
    }
}
