package com.studymate.student.ui

import androidx.activity.compose.BackHandler
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.FlowRow
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.height
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.widthIn
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.foundation.verticalScroll
import androidx.compose.material3.ButtonDefaults
import androidx.compose.material3.FilterChip
import androidx.compose.material3.OutlinedButton
import androidx.compose.material3.Text
import androidx.compose.material3.TextButton
import androidx.compose.runtime.Composable
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableIntStateOf
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.sp
import com.studymate.core.AppJson
import com.studymate.core.Notebook
import com.studymate.core.SubmissionData
import com.studymate.student.Clock
import com.studymate.student.LocalState
import com.studymate.student.Nav
import com.studymate.student.Remote
import com.studymate.student.Store
import com.studymate.student.Sync
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.withContext
import java.time.LocalDate

/** 서버에서 최근 4주 퀴즈의 틀린 문제와 「이제 알아요」 표시를 받아 온다 (사진은 안 받는다) */
private fun loadNotes(st: LocalState): Pair<List<Notebook.Wrong>, Set<String>> {
    val p = st.pairing ?: return emptyList<Notebook.Wrong>() to emptySet()
    val fs = Remote.fs(p)
    val today = Clock.today(Clock.now())
    val dates = (0 until Notebook.DAYS).map { today.minusDays(it.toLong()).toString() }
    val rows = fs.queryIn("submissions", "date", dates, select = listOf("date", "type", "createdAt", "data"))
    val wrong = rows.filter { it.second.strings["type"] == "quiz" }.flatMap { (id, d) ->
        val data = d.data?.let { runCatching { AppJson.decodeFromString<SubmissionData>(it) }.getOrNull() } ?: return@flatMap emptyList()
        Notebook.wrongOf(id, d.strings["date"] ?: "", d.ints["createdAt"] ?: 0, data)
    }
    val known = fs.listRecent("notebook", "updatedAt", 1000).filter { it.second.strings["state"] == "known" }.map { it.first }.toSet()
    return Notebook.collect(wrong) to known
}

private fun mdText(date: String): String = try {
    val d = LocalDate.parse(date)
    "${d.monthValue}/${d.dayOfMonth}"
} catch (e: Exception) {
    date
}

/** 오답 노트: 최근 퀴즈에서 틀린 문제를 다시 풀어 보고, 알게 되면 「이제 알아요」 */
@Composable
fun NotebookScreen(st: LocalState, nav: Nav) {
    val ctx = LocalContext.current
    var loading by remember { mutableStateOf(true) }
    var error by remember { mutableStateOf("") }
    var items by remember { mutableStateOf<List<Notebook.Wrong>>(emptyList()) }
    var known by remember { mutableStateOf<Set<String>>(emptySet()) }
    var subject by remember { mutableStateOf("") }
    var showKnown by remember { mutableStateOf(false) }
    var reload by remember { mutableIntStateOf(0) }

    BackHandler { nav.home() }
    LaunchedEffect(reload) {
        loading = true
        error = ""
        try {
            val (w, k) = withContext(Dispatchers.IO) { loadNotes(Store.current) }
            items = w
            known = k
        } catch (e: Exception) {
            error = "불러오지 못했어요. 인터넷을 확인하고 다시 해 봐요. (${e.message?.take(80)})"
        }
        loading = false
    }

    fun mark(key: String, on: Boolean) {
        known = if (on) known + key else known - key
        Remote.writeDoc("notebook/$key", "{}", mapOf("state" to if (on) "known" else "", "by" to st.deviceId))
        Sync.kick(ctx)
    }

    val subjects = items.map { Notebook.subjectOf(it) }.distinct()
    val left = items.count { it.key !in known }
    val shown = items.filter { (subject.isBlank() || Notebook.subjectOf(it) == subject) && (showKnown || it.key !in known) }

    Column(
        Modifier.fillMaxSize().verticalScroll(rememberScrollState()).padding(24.dp),
        horizontalAlignment = Alignment.CenterHorizontally,
    ) {
        Column(Modifier.widthIn(max = 900.dp), verticalArrangement = Arrangement.spacedBy(14.dp)) {
            Row(verticalAlignment = Alignment.CenterVertically) {
                Text("📒 오답 노트", fontSize = 26.sp, fontWeight = FontWeight.ExtraBold, modifier = Modifier.weight(1f))
                TextButton({ nav.home() }) { Text("닫기", fontSize = 17.sp) }
            }
            when {
                loading -> Busy("틀린 문제를 모으는 중…")
                error.isNotBlank() -> {
                    Alert(error, fg = C.Bad, bg = C.BadSoft)
                    SoftButton("다시 불러오기", { reload++ })
                }
                items.isEmpty() -> Section {
                    Text("🎉 최근 ${Notebook.DAYS / 7}주 동안 틀린 퀴즈 문제가 없어요!", fontSize = 18.sp, fontWeight = FontWeight.Bold)
                    Text("복습 퀴즈에서 틀린 문제가 생기면 여기 모여요.", color = C.Muted)
                }
                else -> {
                    Text(
                        if (left == 0) "🎉 틀린 문제 ${items.size}개를 모두 알게 됐어요!" else "최근 ${Notebook.DAYS / 7}주 퀴즈에서 틀린 문제 ${items.size}개 · 아직 $left 개 남았어요",
                        fontSize = 16.sp,
                        color = if (left == 0) C.Ok else C.Muted,
                    )
                    FlowRow(horizontalArrangement = Arrangement.spacedBy(8.dp), verticalArrangement = Arrangement.spacedBy(8.dp)) {
                        FilterChip(selected = subject.isBlank(), onClick = { subject = "" }, label = { Text("전체", fontSize = 15.sp) })
                        subjects.forEach { sub ->
                            FilterChip(selected = subject == sub, onClick = { subject = if (subject == sub) "" else sub }, label = { Text(sub, fontSize = 15.sp) })
                        }
                        FilterChip(selected = showKnown, onClick = { showKnown = !showKnown }, label = { Text("✅ 알게 된 문제도 보기", fontSize = 15.sp) })
                    }
                    if (shown.isEmpty()) Text("이 조건에 맞는 문제가 없어요.", color = C.Muted)
                    shown.forEach { w -> NoteCard(w, w.key in known, onKnown = { mark(w.key, it) }) }
                }
            }
        }
    }
}

@Composable
internal fun NoteCard(w: Notebook.Wrong, known: Boolean, onKnown: (Boolean) -> Unit) {
    val q = w.q
    val mc = q.type == "mc" && q.choices.isNotEmpty()
    var pick by remember(w.key) { mutableStateOf("") }
    var revealed by remember(w.key) { mutableStateOf(false) }
    val answered = revealed || pick.isNotEmpty()
    Section(container = if (known) Color(0xFFF7FBF8) else Color.White) {
        Row(verticalAlignment = Alignment.CenterVertically, horizontalArrangement = Arrangement.spacedBy(8.dp)) {
            Pill(Notebook.subjectOf(w), C.Primary, C.PrimarySoft)
            Text("${mdText(w.date)} · ${w.title}", fontSize = 14.sp, color = C.Muted, modifier = Modifier.weight(1f))
            if (known) Pill("✅ 알아요", C.Ok, C.OkSoft)
        }
        Text(q.q, fontSize = 19.sp, fontWeight = FontWeight.SemiBold)
        if (mc) {
            FlowRow(horizontalArrangement = Arrangement.spacedBy(10.dp), verticalArrangement = Arrangement.spacedBy(10.dp)) {
                q.choices.forEach { c ->
                    val isAnswer = Notebook.isRight(q, c)
                    val (fg, bg) = when {
                        pick.isEmpty() -> C.Primary to Color.White
                        isAnswer -> C.Ok to C.OkSoft
                        c == pick -> C.Bad to C.BadSoft
                        else -> C.Muted to Color.White
                    }
                    OutlinedButton(
                        onClick = { if (pick.isEmpty()) pick = c },
                        modifier = Modifier.height(52.dp),
                        shape = RoundedCornerShape(14.dp),
                        colors = ButtonDefaults.outlinedButtonColors(containerColor = bg, contentColor = fg),
                    ) { Text(c, fontSize = 17.sp) }
                }
            }
            if (pick.isNotEmpty()) {
                val right = Notebook.isRight(q, pick)
                Text(
                    if (right) "⭕ 맞았어요!" else "❌ 아쉬워요. 정답은 「${q.answer}」",
                    fontSize = 17.sp,
                    fontWeight = FontWeight.Bold,
                    color = if (right) C.Ok else C.Bad,
                )
            }
        } else if (!revealed) {
            Text("머릿속으로 답을 떠올려 본 다음 눌러요.", fontSize = 14.sp, color = C.Muted)
            SoftButton("👀 정답 보기", { revealed = true })
        } else {
            Text("정답: ${q.answer}", fontSize = 17.sp, fontWeight = FontWeight.Bold, color = C.Ok)
        }
        if (answered) {
            Text("지난번에 쓴 답: ${w.given.ifBlank { "(빈칸)" }}", fontSize = 14.sp, color = C.Muted)
            val why = q.explanation.ifBlank { w.feedback }
            if (why.isNotBlank()) Text("💡 $why", fontSize = 15.sp)
            Row(horizontalArrangement = Arrangement.spacedBy(10.dp)) {
                if (!known) BigButton("✅ 이제 알아요", { onKnown(true) }, color = C.Ok)
                else SoftButton("아직 헷갈려요", { onKnown(false) })
                if (mc) SoftButton("다시 풀기", { pick = "" })
            }
        }
    }
}
