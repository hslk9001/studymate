package com.studymate.student.ui

import androidx.activity.compose.BackHandler
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Column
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
import com.studymate.student.Clock
import com.studymate.student.Flows
import com.studymate.student.Nav
import com.studymate.student.Store
import kotlinx.coroutines.launch

@Composable
fun PaperScreen(nav: Nav) {
    val ctx = LocalContext.current
    val scope = rememberCoroutineScope()
    val today = Clock.today()
    var target by remember { mutableStateOf(today.toString()) }
    var busy by remember { mutableStateOf(false) }
    var parsed by remember { mutableStateOf<Flows.PaperParsed?>(null) }
    val keep = remember { mutableStateListOf<Boolean>() }
    var done by remember { mutableStateOf<Boolean?>(null) }
    var error by remember { mutableStateOf("") }
    BackHandler(enabled = !busy) { nav.home() }

    Column(
        Modifier
            .fillMaxSize()
            .verticalScroll(rememberScrollState())
            .padding(24.dp),
        horizontalAlignment = Alignment.CenterHorizontally,
    ) {
        Column(Modifier.widthIn(max = 860.dp), verticalArrangement = Arrangement.spacedBy(14.dp)) {
            Row(verticalAlignment = Alignment.CenterVertically) {
                Text("📝 종이 일과표 올리기", fontSize = 26.sp, fontWeight = FontWeight.ExtraBold, modifier = Modifier.weight(1f))
                if (!busy) TextButton({ nav.home() }) { Text("닫기", fontSize = 17.sp) }
            }
            val p = parsed
            val d = done
            when {
                d != null -> Section(container = C.OkSoft) {
                    Text(if (d) "✅ 일과표를 넣었어요!" else "📨 ${Store.current.settings.managerName}한테 보냈어요", fontSize = 24.sp, fontWeight = FontWeight.ExtraBold)
                    Text(
                        if (d) "이제 이 일과표대로 알림이 와요. ${Store.current.settings.managerName}이(가) 고칠 수도 있어요."
                        else "그날 일과표가 이미 있어서, ${Store.current.settings.managerName}이(가) 확인하고 바꿔 줄 거예요.",
                        fontSize = 16.sp,
                    )
                    BigButton("확인", { nav.home() })
                }
                busy -> Section { Busy(if (p == null) "AI가 일과표를 읽는 중… (20~40초)" else "보내는 중…") }
                p != null -> {
                    Section(title = "${p.targetDate} 일과표 (${p.parsed.items.size}개)") {
                        Text("맞는지 확인해 주세요. 틀린 건 체크를 빼요.", fontSize = 15.sp, color = C.Muted)
                        p.parsed.items.forEachIndexed { i, it ->
                            Row(verticalAlignment = Alignment.CenterVertically) {
                                Checkbox(keep.getOrElse(i) { true }, { v -> if (i < keep.size) keep[i] = v })
                                Text("${it.start}~${it.end}", fontSize = 15.sp, color = C.Muted, modifier = Modifier.width(110.dp))
                                Column(Modifier.weight(1f)) {
                                    Text("${kindEmoji(it.kind)} ${it.title}", fontSize = 17.sp, fontWeight = FontWeight.SemiBold)
                                    val tags = listOf(it.subject, it.detail).filter { s -> s.isNotBlank() && s != "기타" } +
                                        if (it.requirePhoto) listOf("📸 인증") else emptyList()
                                    if (tags.isNotEmpty()) Text(tags.joinToString(" · "), fontSize = 13.sp, color = C.Muted)
                                }
                            }
                        }
                        if (p.parsed.uncertain.isNotEmpty()) {
                            Alert("AI가 잘 못 읽은 부분: " + p.parsed.uncertain.joinToString(" / "))
                        }
                    }
                    Row(horizontalArrangement = Arrangement.spacedBy(12.dp)) {
                        SoftButton("다시 찍기", { parsed = null })
                        BigButton("이대로 올리기", {
                            val items = p.parsed.items.filterIndexed { i, _ -> keep.getOrElse(i) { true } }
                            done = Flows.submitPaper(ctx, p, items)
                        }, enabled = keep.any { it }, color = C.Ok)
                    }
                }
                else -> {
                    Section {
                        Text("어느 날 일과표예요?", fontSize = 17.sp, fontWeight = FontWeight.SemiBold)
                        Row(horizontalArrangement = Arrangement.spacedBy(10.dp)) {
                            FilterChip(target == today.toString(), { target = today.toString() }, { Text("오늘 (${today.monthValue}/${today.dayOfMonth})") })
                            val tm = today.plusDays(1)
                            FilterChip(target == tm.toString(), { target = tm.toString() }, { Text("내일 (${tm.monthValue}/${tm.dayOfMonth})") })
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
