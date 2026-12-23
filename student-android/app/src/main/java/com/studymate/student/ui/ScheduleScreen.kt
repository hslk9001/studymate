package com.studymate.student.ui

import androidx.activity.compose.BackHandler
import androidx.compose.foundation.background
import androidx.compose.foundation.clickable
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.FlowRow
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.Spacer
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.width
import androidx.compose.foundation.layout.widthIn
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.foundation.text.KeyboardOptions
import androidx.compose.foundation.verticalScroll
import androidx.compose.material3.AlertDialog
import androidx.compose.material3.Checkbox
import androidx.compose.material3.FilterChip
import androidx.compose.material3.HorizontalDivider
import androidx.compose.material3.OutlinedTextField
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
import androidx.compose.ui.draw.clip
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.semantics.contentDescription
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.input.KeyboardType
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.sp
import androidx.compose.ui.window.DialogProperties
import com.studymate.core.Ids
import com.studymate.core.Schedule
import com.studymate.core.ScheduleItem
import com.studymate.core.Subjects
import com.studymate.core.josa
import com.studymate.student.Clock
import com.studymate.student.Nav
import com.studymate.student.Plans
import com.studymate.student.Screen
import com.studymate.student.Store
import androidx.lifecycle.compose.collectAsStateWithLifecycle
import java.time.LocalDate
import java.time.format.DateTimeFormatter
import java.util.Locale
import androidx.compose.foundation.layout.height
import androidx.compose.foundation.layout.IntrinsicSize

private val DAY_FMT = DateTimeFormatter.ofPattern("M월 d일 (E)", Locale.KOREAN)
private val SHORT_FMT = DateTimeFormatter.ofPattern("M/d (E)", Locale.KOREAN)

private val KINDS = listOf("study" to "공부", "rest" to "휴식", "meal" to "식사", "sleep" to "취침", "other" to "기타", "sick" to "아픔")
private val SUBJECTS = listOf("국어", "수학", "영어", "과학", "사회", "한국사", "기타")

/** 내 일정: 하루 보기 · 일주일 보기. 약하게·과외용이면 직접 넣고 고치고 지울 수 있다 */
@Composable
fun ScheduleScreen(nav: Nav, startDate: String = "", startWeek: Boolean = false) {
    val ctx = LocalContext.current
    val st by Store.state.collectAsStateWithLifecycle()
    val editable = Plans.canEdit(st)
    val today = Clock.today()
    var week by remember { mutableStateOf(startWeek) }
    var date by remember { mutableStateOf(runCatching { LocalDate.parse(startDate) }.getOrNull() ?: today) }
    var data by remember { mutableStateOf<Map<String, Schedule?>>(emptyMap()) }
    var loading by remember { mutableStateOf(true) }
    var offline by remember { mutableStateOf(false) }
    var reload by remember { mutableIntStateOf(0) }
    var editing by remember { mutableStateOf<ScheduleItem?>(null) }
    var message by remember { mutableStateOf("") }
    val days = if (week) Plans.weekOf(date) else listOf(date)
    val keys = days.map { it.toString() }

    LaunchedEffect(keys, reload) {
        loading = true
        val r = Plans.load(keys)
        data = data + r.schedules
        offline = r.offline
        loading = false
    }
    BackHandler { if (week || date == today) nav.home() else date = today }

    // 오늘·내일은 보고 있는 동안 선생님이 바꾼 것도 바로 보인다 (모르고 덮어쓰지 않게)
    fun scheduleOf(key: String) = Plans.newest(data[key], Plans.cached(key, st))

    fun saveDay(d: LocalDate, items: List<ScheduleItem>, change: String) {
        val sch = Plans.save(ctx, d.toString(), scheduleOf(d.toString()), items, change)
        data = data + (d.toString() to sch)
        message = "저장했어요 · $change"
    }

    Column(
        Modifier
            .fillMaxSize()
            .verticalScroll(rememberScrollState())
            .padding(24.dp),
        horizontalAlignment = Alignment.CenterHorizontally,
    ) {
        Column(Modifier.widthIn(max = 860.dp), verticalArrangement = Arrangement.spacedBy(14.dp)) {
            Row(verticalAlignment = Alignment.CenterVertically) {
                Text("내 일정", fontSize = 26.sp, fontWeight = FontWeight.ExtraBold, modifier = Modifier.weight(1f))
                TextButton({ nav.home() }) { Text("닫기", fontSize = 17.sp) }
            }
            // 폰에서는 날짜 넘기기가 다음 줄로 내려간다
            FlowRow(Modifier.fillMaxWidth(), horizontalArrangement = Arrangement.SpaceBetween) {
                Row(horizontalArrangement = Arrangement.spacedBy(10.dp)) {
                    FilterChip(!week, { week = false }, { Text("하루", fontSize = 16.sp) })
                    FilterChip(week, { week = true }, { Text("일주일", fontSize = 16.sp) })
                }
                Row(verticalAlignment = Alignment.CenterVertically) {
                    TextButton({ date = date.minusDays(if (week) 7 else 1) }, Modifier.semantics { contentDescription = if (week) "지난주" else "하루 전" }) { LineIcon(Ic.ChevL, tint = C.Text, size = 22) }
                    TextButton({ date = today }) { Text(if (week) "이번 주" else "오늘", fontSize = 16.sp) }
                    TextButton({ date = date.plusDays(if (week) 7 else 1) }, Modifier.semantics { contentDescription = if (week) "다음 주" else "하루 뒤" }) { LineIcon(Ic.ChevR, tint = C.Text, size = 22) }
                }
            }
            Text(
                if (week) "${days.first().format(SHORT_FMT)} ~ ${days.last().format(SHORT_FMT)}" else date.format(DAY_FMT) + dayTag(date, today),
                fontSize = 22.sp, fontWeight = FontWeight.Bold,
            )
            if (offline) Alert("인터넷이 안 돼서 갖고 있는 일정만 보여요.")
            if (!editable) Text("강하게 관리 받는 기기라 일정은 ${st.settings.managerName}만 바꿀 수 있어요. 종이 일과표를 찍어 올리면 ${josa(st.settings.managerName, "이", "가")} 확인해요.", fontSize = 14.sp, color = C.Muted)
            if (message.isNotBlank()) Text(message, fontSize = 14.sp, color = C.Ok)

            if (week) {
                days.forEach { d ->
                    val sch = scheduleOf(d.toString())
                    Section(container = if (d == today) C.PrimarySoft else Color.White) {
                        Row(
                            Modifier.fillMaxWidth().clickable {
                                week = false
                                date = d
                            },
                            verticalAlignment = Alignment.CenterVertically,
                        ) {
                            Text(d.format(SHORT_FMT) + dayTag(d, today), fontSize = 18.sp, fontWeight = FontWeight.Bold, modifier = Modifier.weight(1f))
                            Text(if (sch == null || sch.items.isEmpty()) "일정 없음" else "${sch.items.size}개 ›", fontSize = 15.sp, color = C.Muted)
                        }
                        sch?.items?.forEach { item ->
                            Row(verticalAlignment = Alignment.CenterVertically) {
                                Text("${item.start}~${item.end}", fontSize = 14.sp, color = C.Muted, modifier = Modifier.width(textWidth(104.dp)))
                                Text(item.title, fontSize = 15.sp, modifier = Modifier.weight(1f))
                                if (item.needsPhoto) MiniTag("인증")
                                if (item.needsQuiz) MiniTag("퀴즈")
                            }
                        }
                    }
                }
                if (loading) Busy("일정 불러오는 중…")
            } else {
                val key = date.toString()
                val sch = scheduleOf(key)
                // 있는지 모르는 날에 새로 넣으면 이미 있던 일정이 지워진다
                val unknown = sch == null && (loading || offline)
                val items = sch?.items.orEmpty()
                Section {
                    when {
                        loading && sch == null -> Busy("일정 불러오는 중…")
                        unknown -> Text("인터넷이 되면 이 날 일정을 보고 고칠 수 있어요.", fontSize = 16.sp, color = C.Muted)
                        items.isEmpty() -> Text("이 날은 아직 일정이 없어요.", fontSize = 16.sp, color = C.Muted)
                    }
                    items.forEachIndexed { i, item ->
                        if (i > 0) HorizontalDivider(color = C.Line)
                        Row(
                            Modifier
                                .fillMaxWidth()
                                .clip(RoundedCornerShape(12.dp))
                                .clickable(enabled = editable) { editing = item }
                                .height(IntrinsicSize.Min)
                                .padding(vertical = 10.dp, horizontal = 6.dp),
                            verticalAlignment = Alignment.CenterVertically,
                        ) {
                            Column(Modifier.width(textWidth(56.dp))) {
                                Text(item.start, fontSize = 15.sp, fontWeight = FontWeight.ExtraBold, color = C.Text)
                                Text(item.end, fontSize = 13.sp, fontWeight = FontWeight.SemiBold, color = C.Muted)
                            }
                            SubjectBar(item)
                            Spacer(Modifier.width(12.dp))
                            Column(Modifier.weight(1f)) {
                                Text(item.title, fontSize = 17.sp, fontWeight = FontWeight.SemiBold)
                                val tags = buildList {
                                    if (item.subject.isNotBlank() && item.subject != "기타") add(item.subject)
                                    if (item.detail.isNotBlank()) add(item.detail)
                                    if (item.needsPhoto) add("인증")
                                    if (item.needsQuiz) add("복습 문제")
                                }
                                if (tags.isNotEmpty()) Text(tags.joinToString(" · "), fontSize = 13.sp, color = C.Muted)
                            }
                            if (editable) Text("고치기", fontSize = 14.sp, fontWeight = FontWeight.SemiBold, color = C.Muted)
                        }
                    }
                    if (sch != null && sch.items.isNotEmpty()) {
                        Text(if (sch.source == "student") "내가 넣은 일정" else "${josa(st.settings.managerName, "이", "가")} 넣은 일정", fontSize = 13.sp, color = C.Muted)
                    }
                }
                FlowRow(horizontalArrangement = Arrangement.spacedBy(12.dp), verticalArrangement = Arrangement.spacedBy(12.dp)) {
                    if (editable && !unknown) {
                        BigButton("+ 일정 추가", {
                            val last = items.maxByOrNull { it.endMin }
                            val start = last?.end?.takeIf { it < "23:00" } ?: "09:00"
                            editing = ScheduleItem(id = "", start = start, end = Plans.normTime(addMin(start, 60)), kind = "study", requirePhoto = true)
                        })
                    }
                    SoftButton("사진으로 올리기", { nav.screen = Screen.Paper(key, back = Screen.Plan(key)) })
                    if (editable && !unknown && items.isEmpty()) {
                        val prevKey = date.minusDays(1).toString()
                        val prev = scheduleOf(prevKey)
                        val src = prev?.items.orEmpty()
                        SoftButton("전날 일정 가져오기", {
                            saveDay(date, src.map { it.copy(id = Ids.random(12)) }, "전날 일정 ${src.size}개를 가져왔어요")
                        }, enabled = src.isNotEmpty())
                    }
                }
                LaunchedEffect(key, editable) {
                    // 전날 일정 가져오기 버튼을 위해 전날 것도 읽어 둔다
                    if (editable && data[date.minusDays(1).toString()] == null) {
                        val r = Plans.load(listOf(date.minusDays(1).toString()))
                        data = data + r.schedules
                    }
                }
            }
        }
    }

    val e = editing
    if (e != null) {
        val items = scheduleOf(date.toString())?.items.orEmpty()
        ItemEditor(
            item = e,
            onDismiss = { editing = null },
            onSave = { it ->
                editing = null
                if (items.none { x -> x.id == e.id }) {
                    saveDay(date, items + it.copy(id = Ids.random(12)), "「${it.title}」 ${it.start}~${it.end} 추가")
                } else {
                    saveDay(date, items.map { x -> if (x.id == e.id) it else x }, "「${it.title}」 ${it.start}~${it.end} 로 고침")
                }
            },
            onDelete = if (e.id.isBlank()) null else {
                {
                    editing = null
                    saveDay(date, items.filter { it.id != e.id }, "「${e.title}」 ${e.start}~${e.end} 지움")
                }
            },
        )
    }
}

private fun dayTag(d: LocalDate, today: LocalDate) = when (d) {
    today -> " · 오늘"
    today.plusDays(1) -> " · 내일"
    today.minusDays(1) -> " · 어제"
    else -> ""
}

private fun addMin(hm: String, min: Int): String {
    val t = com.studymate.core.parseHm(hm)
    if (t < 0) return "10:00"
    val v = (t + min).coerceAtMost(24 * 60)
    return "%02d:%02d".format(v / 60, v % 60)
}

@Composable
internal fun ItemEditor(item: ScheduleItem, onDismiss: () -> Unit, onSave: (ScheduleItem) -> Unit, onDelete: (() -> Unit)?) {
    var start by remember { mutableStateOf(item.start) }
    var end by remember { mutableStateOf(item.end) }
    var title by remember { mutableStateOf(item.title) }
    var subject by remember { mutableStateOf(item.subject) }
    var detail by remember { mutableStateOf(item.detail) }
    var kind by remember { mutableStateOf(item.kind.takeIf { k -> KINDS.any { it.first == k } } ?: "other") }
    var photo by remember { mutableStateOf(item.requirePhoto) }
    var confirmDelete by remember { mutableStateOf(false) }
    val draft = item.copy(
        start = Plans.normTime(start),
        end = Plans.normTime(end),
        title = title.trim().ifBlank { if (kind == "study") subject.trim() else "" },
        subject = if (kind == "study") subject.trim() else "",
        detail = detail.trim(),
        kind = kind,
        requirePhoto = kind == "study" && photo,
    )
    val problem = Plans.problem(draft)
    val g = Subjects.group(draft)

    AlertDialog(
        onDismissRequest = onDismiss,
        // 좁은 화면에서는 안드로이드가 창 폭을 두 가지로 번갈아 재서, 글자 칸이 있으면 떠 있는 내내 다시 그린다
        properties = DialogProperties(usePlatformDefaultWidth = false),
        modifier = Modifier.padding(24.dp),
        title = { Text(if (item.id.isBlank()) "일정 추가" else "일정 고치기", fontWeight = FontWeight.Bold) },
        text = {
            Column(Modifier.verticalScroll(rememberScrollState()), verticalArrangement = Arrangement.spacedBy(10.dp)) {
                Row(horizontalArrangement = Arrangement.spacedBy(10.dp), verticalAlignment = Alignment.CenterVertically) {
                    OutlinedTextField(start, { start = it }, label = { Text("시작") }, singleLine = true, modifier = Modifier.weight(1f), keyboardOptions = KeyboardOptions(keyboardType = KeyboardType.Number))
                    Text("~")
                    OutlinedTextField(end, { end = it }, label = { Text("끝") }, singleLine = true, modifier = Modifier.weight(1f), keyboardOptions = KeyboardOptions(keyboardType = KeyboardType.Number))
                }
                FlowRow(horizontalArrangement = Arrangement.spacedBy(8.dp)) {
                    KINDS.forEach { (k, label) -> FilterChip(kind == k, { kind = k }, { Text(label) }) }
                }
                if (kind == "study") {
                    FlowRow(horizontalArrangement = Arrangement.spacedBy(8.dp)) {
                        SUBJECTS.forEach { sj -> FilterChip(subject == sj, { subject = sj }, { Text(sj) }) }
                    }
                    OutlinedTextField(subject, { subject = it }, label = { Text("과목 (예: 통합과학, 수학)") }, singleLine = true, modifier = Modifier.fillMaxWidth())
                }
                OutlinedTextField(title, { title = it }, label = { Text(if (kind == "study") "할 일 (비우면 과목 이름)" else "할 일") }, singleLine = true, modifier = Modifier.fillMaxWidth())
                OutlinedTextField(detail, { detail = it }, label = { Text("범위·교재 (선택)") }, singleLine = true, modifier = Modifier.fillMaxWidth())
                if (kind == "study") {
                    Row(verticalAlignment = Alignment.CenterVertically) {
                        Checkbox(photo, { photo = it })
                        Text("끝나고 사진 인증", fontSize = 15.sp)
                    }
                    if (photo) {
                        Text(
                            Subjects.photoHint(g) + if (Subjects.quizByDefault(g)) "" else if (g != Subjects.Group.OTHER) " (복습 문제는 탐구·한국사만 나와요)" else "",
                            fontSize = 13.sp, color = C.Muted,
                        )
                    }
                }
                if (problem != null && (title.isNotBlank() || subject.isNotBlank())) Text(problem, fontSize = 14.sp, color = C.Bad)
                if (onDelete != null) {
                    if (confirmDelete) {
                        Row(
                            Modifier.clip(RoundedCornerShape(10.dp)).background(C.BadSoft).padding(10.dp),
                            verticalAlignment = Alignment.CenterVertically,
                        ) {
                            Text("정말 지울까요?", color = C.Bad, modifier = Modifier.weight(1f))
                            TextButton(onDelete) { Text("지우기", color = C.Bad, fontWeight = FontWeight.Bold) }
                        }
                    } else {
                        TextButton({ confirmDelete = true }) { Text("이 일정 지우기", color = C.Bad) }
                    }
                }
            }
        },
        confirmButton = { TextButton({ onSave(draft) }, enabled = problem == null) { Text("저장", fontWeight = FontWeight.Bold) } },
        dismissButton = { TextButton(onDismiss) { Text("취소") } },
    )
}
