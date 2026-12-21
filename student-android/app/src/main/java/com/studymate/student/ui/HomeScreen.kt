package com.studymate.student.ui

import androidx.compose.foundation.background
import androidx.compose.foundation.border
import androidx.compose.foundation.clickable
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.BoxWithConstraints
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.FlowRow
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.Spacer
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.height
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.layout.width
import androidx.compose.foundation.layout.widthIn
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.shape.CircleShape
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.foundation.verticalScroll
import androidx.compose.material3.Text
import androidx.compose.material3.TextButton
import androidx.compose.runtime.Composable
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.alpha
import androidx.compose.ui.draw.clip
import androidx.compose.ui.graphics.Brush
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.sp
import com.studymate.core.Engine
import com.studymate.core.Exams
import com.studymate.core.ScheduleItem
import com.studymate.core.Streak
import com.studymate.core.progressKey
import com.studymate.student.Clock
import com.studymate.student.Flows
import com.studymate.student.LocalState
import com.studymate.student.Nav
import com.studymate.student.Outbox
import com.studymate.student.Plans
import com.studymate.student.Policy
import com.studymate.student.Protect
import com.studymate.student.Qna
import com.studymate.student.Screen
import com.studymate.student.Sync
import com.studymate.student.Updater
import java.time.format.DateTimeFormatter
import java.util.Locale

private val DATE_FMT = DateTimeFormatter.ofPattern("M월 d일 EEEE", Locale.KOREAN)

/** 이 일정에서 지금 동생이 할 수 있는 행동 */
private enum class Act { PHOTO, RETAKE, QUIZ, NONE }

private fun actionFor(item: ScheduleItem, state: String, st: LocalState, dk: String): Act {
    val p = st.progress[progressKey(dk, item.id)]
    return when (state) {
        "active" -> if (item.needsPhoto) Act.PHOTO else if (item.isQuizBlock) Act.QUIZ else Act.NONE
        "awaiting", "missed" -> if (item.isQuizBlock) Act.QUIZ else if (item.needsPhoto && (p?.photoState ?: "none") == "none") Act.PHOTO else Act.QUIZ
        "quiz" -> Act.QUIZ
        "rejected", "escalated" -> Act.RETAKE
        else -> Act.NONE
    }
}

@Composable
private fun ActionButton(act: Act, item: ScheduleItem, nav: Nav, big: Boolean = false) {
    val (label, go) = when (act) {
        Act.PHOTO -> "📸 인증 사진 찍기" to { nav.screen = Screen.Capture(item.id) }
        Act.RETAKE -> "📸 다시 찍기" to { nav.screen = Screen.Capture(item.id) }
        Act.QUIZ -> "🧠 퀴즈 풀기" to { nav.screen = Screen.Quiz(item.id) }
        Act.NONE -> return
    }
    if (big) BigButton(label, go, Modifier.fillMaxWidth()) else SoftButton(label, go)
}

/** 인증·퀴즈가 필요한 일정 중 끝낸 것 (면제 포함) / 전체 */
private fun requiredDone(items: List<ScheduleItem>, st: LocalState): Pair<Int, Int> {
    val req = items.filter { it.isRequired }
    return req.count { (st.states[it.id] ?: "") in setOf("done", "exempt") } to req.size
}

@Composable
fun HomeScreen(st: LocalState, now: Long, nav: Nav) {
    val today = Clock.today(now)
    val dk = today.toString()
    val minute = Clock.minuteOfDay(now)
    val sch = st.schedules[dk]
    val items = sch?.items.orEmpty().filter { it.startMin >= 0 && it.endMin > it.startMin }.sortedBy { it.startMin }
    val s = st.settings
    var pinFor by remember { mutableStateOf(false) }

    BoxWithConstraints(Modifier.fillMaxSize()) {
        val wide = maxWidth >= 960.dp
        val tileCols = if (wide || maxWidth >= 560.dp) 4 else 2
        Column(
            Modifier
                .fillMaxSize()
                .verticalScroll(rememberScrollState())
                .padding(horizontal = if (wide) 32.dp else 22.dp, vertical = 22.dp),
            horizontalAlignment = Alignment.CenterHorizontally,
        ) {
            Column(Modifier.widthIn(max = if (wide) 1240.dp else 780.dp), verticalArrangement = Arrangement.spacedBy(16.dp)) {
                Header(st, now, nav, showNav = wide, onAdmin = { pinFor = true })
                if (wide) {
                    Row(horizontalArrangement = Arrangement.spacedBy(20.dp), verticalAlignment = Alignment.Top) {
                        Column(Modifier.weight(1.1f), verticalArrangement = Arrangement.spacedBy(16.dp)) {
                            MainColumn(st, now, nav, items, dk, minute)
                            SyncLine(st, now)
                        }
                        Column(Modifier.weight(1f), verticalArrangement = Arrangement.spacedBy(16.dp)) {
                            Timetable(st, items, minute, sch?.source == "student")
                        }
                    }
                } else {
                    MainColumn(st, now, nav, items, dk, minute)
                    QuickTiles(st, nav, columns = tileCols)
                    Timetable(st, items, minute, sch?.source == "student")
                    SyncLine(st, now)
                }
            }
        }
    }

    if (pinFor) {
        PinDialog(
            title = "관리자 메뉴",
            desc = "엄마 PIN을 넣으면 설정과 연결 관리를 할 수 있어요.",
            onDismiss = { pinFor = false },
            check = { Flows.pinAdmin(it) },
            onOk = {
                pinFor = false
                nav.screen = Screen.Admin
            },
        )
    }
}

@Composable
private fun Header(st: LocalState, now: Long, nav: Nav, showNav: Boolean, onAdmin: () -> Unit) {
    Row(verticalAlignment = Alignment.CenterVertically) {
        Column(Modifier.weight(1f)) {
            Text("안녕, ${st.settings.studentName}! 👋", fontSize = 30.sp, fontWeight = FontWeight.ExtraBold, letterSpacing = (-0.6).sp)
            Text("${Clock.today(now).format(DATE_FMT)} · ${Clock.hhmm(now)}", fontSize = 17.sp, color = C.Muted)
        }
        if (showNav) {
            // 가로 태블릿: 바로가기를 위에 두어 스크롤 없이 누를 수 있게
            val unread = Qna.unread(st)
            Row(horizontalArrangement = Arrangement.spacedBy(10.dp), verticalAlignment = Alignment.CenterVertically) {
                NavPill("❓", "질문하기", { nav.screen = Screen.Qna }, badge = unread)
                NavPill("📅", "내 일정", { nav.screen = Screen.Plan() })
                NavPill("📒", "오답 노트", { nav.screen = Screen.Notes })
                NavPill("📝", "일과표 사진", { nav.screen = Screen.Paper() })
            }
            Spacer(Modifier.width(4.dp))
        }
        TextButton(onAdmin) { Text("⚙️", fontSize = 24.sp) }
    }
}

@Composable
private fun NavPill(emoji: String, label: String, onClick: () -> Unit, badge: Int = 0) {
    val hot = badge > 0
    val shape = RoundedCornerShape(50)
    Row(
        Modifier
            .height(48.dp)
            .clip(shape)
            .background(if (hot) C.Ok else Color.White)
            .border(1.dp, if (hot) C.Ok else C.Line, shape)
            .clickable(onClick = onClick)
            .padding(horizontal = 16.dp),
        verticalAlignment = Alignment.CenterVertically,
    ) {
        Text(emoji, fontSize = 18.sp)
        Spacer(Modifier.width(6.dp))
        Text(label, fontSize = 16.sp, fontWeight = FontWeight.SemiBold, color = if (hot) Color.White else C.Text)
        if (hot) {
            Spacer(Modifier.width(8.dp))
            Box(
                Modifier
                    .clip(shape)
                    .background(Color.White)
                    .padding(horizontal = 8.dp, vertical = 1.dp),
            ) { Text("새 답 $badge", fontSize = 13.sp, fontWeight = FontWeight.Bold, color = C.Ok) }
        }
    }
}

/** 연속 기록·시험·알림·지금 일정·아직 안 한 것 */
@Composable
private fun MainColumn(st: LocalState, now: Long, nav: Nav, items: List<ScheduleItem>, dk: String, minute: Int) {
    val ctx = LocalContext.current
    val s = st.settings
    val today = Clock.today(now)
    val current = items.firstOrNull { it.id == st.currentItemId } ?: items.firstOrNull { minute >= it.startMin && minute < it.endMin }
    val next = items.firstOrNull { it.startMin > minute }

    // ---- 🔥 연속 기록 · 시험 D-day ----
    val todayStatus = Sync.todayStreakStatus(st, dk)
    val streak = if (st.streakDate == dk) Streak.message(st.streakPast, todayStatus) else null
    val reward = if (st.streakDate == dk) Streak.reward(s.reward, st.streakPast, todayStatus) else null
    val exams = Exams.upcoming(s.exams, today).take(3)
    if (streak != null || exams.isNotEmpty()) {
        FlowRow(horizontalArrangement = Arrangement.spacedBy(10.dp), verticalArrangement = Arrangement.spacedBy(10.dp)) {
            if (streak != null) {
                val fire = streak.startsWith("🔥")
                Chip(streak, fg = if (fire) C.Fire else C.Muted, bg = if (fire) C.FireSoft else C.Surface3)
            }
            exams.forEach { e ->
                val soon = e.left <= 7
                Row(
                    Modifier
                        .clip(RoundedCornerShape(50))
                        .background(if (soon) C.BadSoft else Color.White)
                        .padding(horizontal = 16.dp, vertical = 10.dp),
                    verticalAlignment = Alignment.CenterVertically,
                ) {
                    Text("🎯 ${e.label}", fontSize = 16.sp, fontWeight = FontWeight.ExtraBold, color = if (soon) C.Bad else C.Primary)
                    Spacer(Modifier.width(8.dp))
                    Text(e.name, fontSize = 16.sp, fontWeight = FontWeight.SemiBold, color = C.Text2)
                }
            }
        }
    }

    // ---- 🎁 보상 목표 ----
    if (reward != null) {
        val shape = RoundedCornerShape(18.dp)
        Column(
            Modifier
                .fillMaxWidth()
                .clip(shape)
                .background(if (reward.reached) C.FireSoft else Color.White)
                .border(1.dp, if (reward.reached) C.Fire.copy(alpha = 0.3f) else C.Line, shape)
                .padding(horizontal = 18.dp, vertical = 14.dp),
            verticalArrangement = Arrangement.spacedBy(8.dp),
        ) {
            Row(verticalAlignment = Alignment.CenterVertically) {
                Text(reward.label, fontSize = 17.sp, fontWeight = FontWeight.Bold, color = if (reward.reached) C.Fire else C.Text, modifier = Modifier.weight(1f))
                if (!reward.reached) Text("${reward.have}/${reward.need}", fontSize = 17.sp, fontWeight = FontWeight.ExtraBold, color = C.PrimaryDeep)
            }
            if (reward.reached) {
                Text("${s.managerName}에게 말해요!", fontSize = 15.sp, color = C.Text2)
            } else {
                ProgressBar(reward.have / reward.need.toFloat(), height = 8.dp)
            }
        }
    }

    // ---- 새 버전 ----
    if (st.updateAvailable.isNotBlank()) {
        Section(container = C.SkySoft, border = C.SkySoft) {
            Text("📲 새 버전 ${st.updateAvailable} 이 나왔어요.", fontSize = 16.sp, color = C.Sky, fontWeight = FontWeight.Bold)
            if (Updater.canInstall(ctx)) {
                SoftButton("지금 업데이트", { Updater.installPending(ctx) })
            } else {
                Text("한 번만 「이 출처 허용」을 켜 주면 다음부터 알아서 받아요.", fontSize = 14.sp, color = C.Muted)
                SoftButton("업데이트 허용", {
                    try { ctx.startActivity(Updater.permissionIntent(ctx).addFlags(android.content.Intent.FLAG_ACTIVITY_NEW_TASK)) } catch (_: Exception) {}
                })
            }
        }
    }
    // ---- 보호 기능 경고 ----
    if (st.mode != com.studymate.core.Modes.TUTOR && !Protect.requiredOk(st.protections, st.mode) && st.protectionsKnown) {
        Section(container = C.WarnSoft, border = C.WarnSoft) {
            Text("⚠️ 꺼져 있는 보호 기능이 있어요. ${s.managerName} 앱에도 경고가 떠요.", fontSize = 16.sp, color = C.Warn, fontWeight = FontWeight.SemiBold)
            SoftButton("다시 켜기", { nav.screen = Screen.Setup })
        }
    }
    if (now < st.pinOverrideUntil) {
        Alert("🔑 엄마 PIN으로 ${Clock.hhmm(st.pinOverrideUntil)}까지 잠금·딴짓 차단이 꺼져 있어요.", fg = C.PrimaryDeep, bg = C.PrimarySoft)
    }

    // ---- 📌 오늘 메모 (형이 일정 편집에서 쓴 것, 또는 종이 일과표에서 읽은 것) ----
    val sch = st.schedules[dk]
    val note = sch?.note.orEmpty().trim()
    if (note.isNotBlank()) {
        val shape = RoundedCornerShape(18.dp)
        Row(
            Modifier
                .fillMaxWidth()
                .clip(shape)
                .background(Color(0xFFFFFBEB))
                .border(1.dp, Color(0xFFFDE68A), shape)
                .padding(horizontal = 18.dp, vertical = 14.dp),
        ) {
            Text("📌", fontSize = 20.sp)
            Spacer(Modifier.width(10.dp))
            Column {
                Text(if (sch?.source == "student") "일과표 메모" else "${s.managerName}의 메모", fontSize = 13.sp, fontWeight = FontWeight.Bold, color = C.Warn)
                Text(note, fontSize = 17.sp, fontWeight = FontWeight.SemiBold, color = C.Text)
            }
        }
    }

    // ---- 지금 일정 ----
    if (current != null) {
        NowCard(st, now, nav, current, dk, minute)
    } else if (next != null) {
        Section {
            Text("다음 일정", fontSize = 15.sp, color = C.Muted, fontWeight = FontWeight.SemiBold)
            Row(verticalAlignment = Alignment.CenterVertically) {
                KindIcon(next.kind, 48)
                Spacer(Modifier.width(14.dp))
                Column(Modifier.weight(1f)) {
                    Text(next.title, fontSize = 24.sp, fontWeight = FontWeight.ExtraBold, letterSpacing = (-0.4).sp)
                    Text("${next.start}에 시작 · ${minutesLabel(next.startMin - minute)} 뒤", fontSize = 16.sp, color = C.Muted)
                }
            }
        }
    } else if (items.isNotEmpty()) {
        val (done, req) = requiredDone(items, st)
        Section(container = C.OkSoft, border = C.OkSoft) {
            Text("🎉 오늘 일정이 다 끝났어요", fontSize = 22.sp, fontWeight = FontWeight.ExtraBold, color = C.Ok)
            if (req > 0) Text("인증 $done/$req 했어요." + if (done < req) " 남은 건 아래에서 마저 해요." else " 수고했어요!", fontSize = 16.sp, color = C.Text2)
        }
    }

    // ---- 해야 할 일 (끝났는데 인증 안 한 것) ----
    val todo = items.filter { it.id != current?.id && (st.states[it.id] ?: "") in setOf("awaiting", "quiz", "missed", "rejected", "escalated") }
    if (todo.isNotEmpty()) {
        Section(title = "⚠️ 아직 안 한 것 ${todo.size}개", container = C.WarnSoft, border = Color(0xFFF7E3BC)) {
            todo.forEach { item ->
                val state = st.states[item.id] ?: ""
                Row(
                    Modifier
                        .fillMaxWidth()
                        .clip(RoundedCornerShape(16.dp))
                        .background(Color.White)
                        .padding(horizontal = 14.dp, vertical = 10.dp),
                    verticalAlignment = Alignment.CenterVertically,
                ) {
                    Column(Modifier.weight(1f), verticalArrangement = Arrangement.spacedBy(4.dp)) {
                        Text("${item.start} ${item.title}", fontSize = 17.sp, fontWeight = FontWeight.SemiBold)
                        StatePill(state)
                    }
                    ActionButton(actionFor(item, state, st, dk), item, nav)
                }
            }
            if (todo.any { (st.states[it.id] ?: "") == "awaiting" }) {
                Text("끝나고 ${s.graceMinutes}분 안에 인증하지 않으면 " + if (st.strong) "태블릿이 잠겨요." else "${s.managerName}에게 알려요.", fontSize = 14.sp, color = C.Warn)
            }
        }
    }
}

@Composable
private fun NowCard(st: LocalState, now: Long, nav: Nav, current: ScheduleItem, dk: String, minute: Int) {
    val s = st.settings
    val state = st.states[current.id] ?: ""
    val total = (current.endMin - current.startMin).coerceAtLeast(1)
    val elapsed = (minute - current.startMin).coerceIn(0, total)
    val p = st.progress[progressKey(dk, current.id)]
    Section(
        border = C.Primary.copy(alpha = 0.28f),
        brush = Brush.verticalGradient(listOf(C.PrimarySoft, Color.White)),
    ) {
        Row(verticalAlignment = Alignment.CenterVertically) {
            Text("지금", fontSize = 15.sp, color = C.PrimaryDeep, fontWeight = FontWeight.Bold)
            Spacer(Modifier.width(10.dp))
            StatePill(state)
            Spacer(Modifier.weight(1f))
            Text("⏳ ${minutesLabel(current.endMin - minute)} 남음", fontSize = 18.sp, fontWeight = FontWeight.ExtraBold, color = C.PrimaryDeep)
        }
        Row(verticalAlignment = Alignment.CenterVertically) {
            KindIcon(current.kind, 56, Color.White)
            Spacer(Modifier.width(14.dp))
            Column(Modifier.weight(1f)) {
                Text(current.title, fontSize = 30.sp, fontWeight = FontWeight.ExtraBold, letterSpacing = (-0.6).sp)
                val sub = listOfNotNull(current.subject.takeIf { it.isNotBlank() && it != "기타" }, current.detail.takeIf { it.isNotBlank() })
                if (sub.isNotEmpty()) Text(sub.joinToString(" · "), fontSize = 17.sp, color = C.Text2)
            }
        }
        Column(verticalArrangement = Arrangement.spacedBy(6.dp)) {
            ProgressBar(elapsed / total.toFloat())
            Row {
                Text(current.start, fontSize = 14.sp, color = C.Muted)
                Spacer(Modifier.weight(1f))
                Text(current.end, fontSize = 14.sp, color = C.Muted)
            }
        }
        if (current.needsPhoto) {
            Hint(
                "📸",
                "끝나면 사진으로 인증해요. " + com.studymate.core.Subjects.photoHint(com.studymate.core.Subjects.group(current)) +
                    if (current.criteria.isNotBlank()) " (기준: ${current.criteria})" else "",
            )
        }
        p?.lastFeedback?.takeIf { it.isNotBlank() }?.let { Hint("💬", it) }
        if (st.monitors && s.blockDistractions && Policy.activeFocus(st, now)?.id == current.id) {
            val warns = Engine.warningsBeforeLock(s)
            val used = p?.distractions ?: 0
            val then = if (st.strong) "잠겨요" else "${s.managerName}에게 알려요"
            Text(
                "📵 집중 시간이라 유튜브·인스타·게임 같은 오락 앱은 막혀요." + when {
                    warns < 0 -> ""
                    warns == 0 -> " 열면 바로 $then."
                    else -> " 경고 ${warns}번 뒤에는 $then" + if (used > 0) " (지금 경고 ${used.coerceAtMost(warns)}/$warns)." else "."
                },
                fontSize = 14.sp,
                color = if (used > 0) C.Bad else C.Muted,
            )
        }
        ActionButton(actionFor(current, state, st, dk), current, nav, big = true)
    }
}

@Composable
private fun Hint(icon: String, text: String) {
    Row(
        Modifier
            .fillMaxWidth()
            .clip(RoundedCornerShape(14.dp))
            .background(Color.White.copy(alpha = 0.85f))
            .padding(horizontal = 14.dp, vertical = 10.dp),
    ) {
        Text(icon, fontSize = 16.sp)
        Spacer(Modifier.width(8.dp))
        Text(text, fontSize = 15.sp, color = C.Text2)
    }
}

@Composable
private fun Chip(text: String, fg: Color, bg: Color) {
    Box(
        Modifier
            .clip(RoundedCornerShape(50))
            .background(bg)
            .padding(horizontal = 16.dp, vertical = 10.dp),
    ) { Text(text, fontSize = 16.sp, fontWeight = FontWeight.Bold, color = fg) }
}

@Composable
private fun KindIcon(kind: String, size: Int, bg: Color = kindTint(kind)) {
    Box(
        Modifier
            .size(size.dp)
            .clip(CircleShape)
            .background(bg),
        contentAlignment = Alignment.Center,
    ) { Text(kindEmoji(kind), fontSize = (size * 0.46f).sp) }
}

@Composable
private fun QuickTiles(st: LocalState, nav: Nav, columns: Int) {
    val unread = Qna.unread(st)
    val tiles: List<@Composable (Modifier) -> Unit> = listOf(
        { m -> Tile("❓", "질문하기", { nav.screen = Screen.Qna }, m, sub = if (unread > 0) "새 답이 왔어요" else "모르는 문제 물어보기", badge = if (unread > 0) "새 답 $unread" else "") },
        { m -> Tile("📅", "내 일정", { nav.screen = Screen.Plan() }, m, sub = "하루·일주일 보기") },
        { m -> Tile("📒", "오답 노트", { nav.screen = Screen.Notes }, m, sub = "틀린 문제 다시 풀기") },
        { m -> Tile("📝", "일과표 사진", { nav.screen = Screen.Paper() }, m, sub = "종이 일과표 올리기") },
    )
    Column(verticalArrangement = Arrangement.spacedBy(12.dp)) {
        tiles.chunked(columns).forEach { row ->
            Row(horizontalArrangement = Arrangement.spacedBy(12.dp)) {
                row.forEach { tile -> tile(Modifier.weight(1f)) }
                repeat(columns - row.size) { Spacer(Modifier.weight(1f)) }
            }
        }
    }
}

@Composable
private fun Timetable(st: LocalState, items: List<ScheduleItem>, minute: Int, mine: Boolean) {
    val s = st.settings
    val (done, req) = requiredDone(items, st)
    Section {
        Row(verticalAlignment = Alignment.CenterVertically) {
            Text("📅 오늘 일과표", fontSize = 18.sp, fontWeight = FontWeight.Bold, modifier = Modifier.weight(1f))
            if (req > 0) Pill("인증 $done/$req", if (done == req) C.Ok else C.PrimaryDeep, if (done == req) C.OkSoft else C.PrimarySoft)
        }
        if (req > 0) ProgressBar(done / req.toFloat(), height = 6.dp)
        if (items.isEmpty()) {
            Text(
                if (Plans.canEdit(st)) "오늘 일과표가 아직 없어요. 일과표 사진을 올리거나 「내 일정」에서 직접 넣어요." else "오늘 일과표가 아직 없어요. 종이에 쓴 일과표를 찍어서 올려 주세요.",
                fontSize = 16.sp, color = C.Muted,
            )
        }
        Column(verticalArrangement = Arrangement.spacedBy(2.dp)) {
            items.forEach { item ->
                val state = st.states[item.id] ?: ""
                val isNow = minute >= item.startMin && minute < item.endMin
                val past = item.endMin <= minute && state in setOf("", "done", "exempt", "free", "upcoming")
                Row(
                    Modifier
                        .fillMaxWidth()
                        .clip(RoundedCornerShape(14.dp))
                        .background(if (isNow) C.PrimarySoft else Color.Transparent)
                        .padding(vertical = 8.dp, horizontal = 8.dp)
                        .alpha(if (past) 0.55f else 1f),
                    verticalAlignment = Alignment.CenterVertically,
                ) {
                    Column(Modifier.width(54.dp)) {
                        Text(item.start, fontSize = 15.sp, fontWeight = FontWeight.SemiBold, color = if (isNow) C.PrimaryDeep else C.Text2)
                        Text(item.end, fontSize = 13.sp, color = C.Muted)
                    }
                    KindIcon(item.kind, 38, if (isNow) Color.White else kindTint(item.kind))
                    Spacer(Modifier.width(12.dp))
                    Column(Modifier.weight(1f)) {
                        Text(item.title, fontSize = 17.sp, fontWeight = FontWeight.SemiBold)
                        val tags = buildList {
                            if (item.subject.isNotBlank() && item.subject != "기타") add(item.subject)
                            if (item.needsPhoto) add("📸 인증")
                            if (item.needsQuiz) add("🧠 퀴즈")
                        }
                        if (tags.isNotEmpty()) Text(tags.joinToString(" · "), fontSize = 13.sp, color = C.Muted)
                    }
                    if (item.isRequired || state == "active") StatePill(state)
                }
            }
        }
        if (mine) Text("✏️ 내가 올린 일과표예요 (${s.managerName}도 고칠 수 있어요)", fontSize = 13.sp, color = C.Muted)
    }
}

@Composable
private fun SyncLine(st: LocalState, now: Long) {
    val ago = if (st.lastSyncOk > 0) ((now - st.lastSyncOk) / 60_000).toInt() else -1
    val pending = remember(st.lastSyncOk, st.lastStatusAt) { Outbox.size() }
    val bad = st.lastError.isNotBlank() && ago != 0
    Row(verticalAlignment = Alignment.CenterVertically) {
        Box(
            Modifier
                .size(8.dp)
                .clip(CircleShape)
                .background(if (bad || ago < 0 || ago > 10) C.Warn else C.Ok),
        )
        Spacer(Modifier.width(8.dp))
        Text(
            buildString {
                append(if (ago < 0) "아직 동기화 안 됨" else if (ago < 1) "방금 동기화됨" else "${ago}분 전 동기화")
                if (pending > 0) append(" · 보낼 것 ${pending}개 대기 중")
                if (bad) append(" · ${st.lastError}")
            },
            fontSize = 13.sp, color = C.Muted,
        )
    }
}
