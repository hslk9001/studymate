package com.studymate.student.ui

import androidx.activity.compose.BackHandler
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.FlowRow
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.heightIn
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.width
import androidx.compose.foundation.layout.widthIn
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.verticalScroll
import androidx.compose.material3.Checkbox
import androidx.compose.material3.FilterChip
import androidx.compose.material3.Text
import androidx.compose.material3.TextButton
import androidx.compose.runtime.Composable
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateListOf
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.rememberCoroutineScope
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.sp
import com.studymate.core.josa
import com.studymate.student.Clock
import com.studymate.student.Flows
import com.studymate.student.Nav
import com.studymate.student.Plans
import com.studymate.student.Screen
import com.studymate.student.Store
import kotlinx.coroutines.launch

@Composable
fun PaperScreen(nav: Nav, date: String = "", back: Screen = Screen.Home) {
    val ctx = LocalContext.current
    val scope = rememberCoroutineScope()
    val today = Clock.today()
    var target by remember { mutableStateOf(date.ifBlank { today.toString() }) }
    val goBack = { nav.screen = back }
    var busy by remember { mutableStateOf(false) }
    var parsed by remember { mutableStateOf<Flows.PaperParsed?>(null) }
    val keep = remember { mutableStateListOf<Boolean>() }
    var done by remember { mutableStateOf<Boolean?>(null) }
    var error by remember { mutableStateOf("") }
    BackHandler(enabled = !busy) { goBack() }

    Column(
        Modifier
            .fillMaxSize()
            .verticalScroll(rememberScrollState())
            .padding(24.dp),
        horizontalAlignment = Alignment.CenterHorizontally,
    ) {
        Column(Modifier.widthIn(max = 860.dp), verticalArrangement = Arrangement.spacedBy(14.dp)) {
            Row(verticalAlignment = Alignment.CenterVertically) {
                Text("일과표 사진 올리기", fontSize = 26.sp, fontWeight = FontWeight.ExtraBold, modifier = Modifier.weight(1f))
                if (!busy) TextButton({ goBack() }) { Text("닫기", fontSize = 17.sp) }
            }
            val p = parsed
            val d = done
            when {
                d != null -> Section(container = C.OkSoft) {
                    Text(if (d) "일과표를 넣었어요!" else "${Store.current.settings.managerName}한테 보냈어요", fontSize = 24.sp, fontWeight = FontWeight.ExtraBold)
                    Text(
                        if (d) "이제 이 일과표대로 알림이 와요." + if (Plans.canEdit()) " 「내 일정」에서 언제든 고칠 수 있어요." else " ${josa(Store.current.settings.managerName, "이", "가")} 고칠 수도 있어요."
                        else "그날 일과표가 이미 있어서, ${josa(Store.current.settings.managerName, "이", "가")} 확인하고 바꿔 줄 거예요.",
                        fontSize = 16.sp,
                    )
                    BigButton("확인", { goBack() })
                }
                busy -> Section { Busy(if (p == null) "AI가 일과표를 읽는 중… (20~40초)" else "보내는 중…") }
                p != null -> {
                    Section(title = "${p.targetDate} 일과표 (${p.parsed.items.size}개)") {
                        Text("맞는지 확인해 주세요. 틀린 건 체크를 빼요.", fontSize = 15.sp, color = C.Muted)
                        p.parsed.items.forEachIndexed { i, it ->
                            Row(verticalAlignment = Alignment.CenterVertically) {
                                Checkbox(keep.getOrElse(i) { true }, { v -> if (i < keep.size) keep[i] = v })
                                Text("${it.start}~${it.end}", fontSize = 15.sp, color = C.Muted, modifier = Modifier.width(textWidth(110.dp)))
                                Column(Modifier.weight(1f)) {
                                    Text(it.title, fontSize = 17.sp, fontWeight = FontWeight.SemiBold)
                                    val tags = listOf(it.subject, it.detail).filter { s -> s.isNotBlank() && s != "기타" } +
                                        if (it.requirePhoto) listOf("인증") else emptyList()
                                    if (tags.isNotEmpty()) Text(tags.joinToString(" · "), fontSize = 13.sp, color = C.Muted)
                                }
                            }
                        }
                        if (p.parsed.uncertain.isNotEmpty()) {
                            Alert("AI가 잘 못 읽은 부분: " + p.parsed.uncertain.joinToString(" / "))
                        }
                    }
                    val chosen = { p.parsed.items.filterIndexed { i, _ -> keep.getOrElse(i) { true } } }
                    val ex = p.existing
                    if (ex != null && Plans.canEdit()) {
                        Alert("이 날 일정이 이미 ${ex.items.size}개 있어요. 새로 바꿀까요, 아니면 있던 일정에 더할까요?")
                    }
                    FlowRow(horizontalArrangement = Arrangement.spacedBy(12.dp), verticalArrangement = Arrangement.spacedBy(12.dp)) {
                        SoftButton("다시 찍기", { parsed = null })
                        if (ex != null && Plans.canEdit()) {
                            BigButton("있던 일정에 더하기", { done = Flows.submitPaper(ctx, p, chosen(), merge = true) }, enabled = keep.any { it })
                            BigButton("이걸로 바꾸기", { done = Flows.submitPaper(ctx, p, chosen()) }, enabled = keep.any { it }, color = C.Ok)
                        } else {
                            BigButton("이대로 올리기", { done = Flows.submitPaper(ctx, p, chosen()) }, enabled = keep.any { it }, color = C.Ok)
                        }
                    }
                }
                else -> {
                    Section {
                        Text("어느 날 일과표예요?", fontSize = 17.sp, fontWeight = FontWeight.SemiBold)
                        Row(horizontalArrangement = Arrangement.spacedBy(10.dp)) {
                            FilterChip(target == today.toString(), { target = today.toString() }, { Text("오늘 (${today.monthValue}/${today.dayOfMonth})") })
                            val tm = today.plusDays(1)
                            FilterChip(target == tm.toString(), { target = tm.toString() }, { Text("내일 (${tm.monthValue}/${tm.dayOfMonth})") })
                            val other = runCatching { java.time.LocalDate.parse(date) }.getOrNull()
                            if (other != null && other != today && other != tm) {
                                FilterChip(target == date, { target = date }, { Text("${other.monthValue}/${other.dayOfMonth}") })
                            }
                        }
                        Text("종이 전체가 보이게, 글씨가 읽히게 찍어 주세요.", fontSize = 15.sp, color = C.Muted)
                    }
                    CameraPermissionGate {
                        CameraView(
                            Modifier.fillMaxWidth().heightIn(min = 420.dp, max = 640.dp),
                            onCaptured = { f ->
                                busy = true
                                error = ""
                                scope.launch {
                                    try {
                                        val r = Flows.parsePaper(f, target)
                                        keep.clear()
                                        keep.addAll(List(r.parsed.items.size) { true })
                                        parsed = r
                                        if (r.parsed.items.isEmpty()) error = "일정을 하나도 못 읽었어요. 더 밝은 곳에서 다시 찍어 보세요."
                                    } catch (e: Exception) {
                                        error = e.message ?: "일과표를 읽지 못했어요"
                                    } finally {
                                        busy = false
                                    }
                                }
                            },
                            hint = "일과표 종이 전체가 들어오게",
                        )
                    }
                }
            }
            if (error.isNotBlank()) Alert(error, fg = C.Bad, bg = C.BadSoft)
        }
    }
}
