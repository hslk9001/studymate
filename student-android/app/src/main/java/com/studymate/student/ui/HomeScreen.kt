package com.studymate.student.ui

import androidx.compose.foundation.background
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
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
import androidx.compose.foundation.verticalScroll
import androidx.compose.material3.HorizontalDivider
import androidx.compose.material3.LinearProgressIndicator
import androidx.compose.material3.Text
import androidx.compose.material3.TextButton
import androidx.compose.runtime.Composable
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clip
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.sp
import com.studymate.core.ScheduleItem
import com.studymate.core.Engine
import com.studymate.core.Exams
import com.studymate.core.Streak
import com.studymate.core.progressKey
import com.studymate.student.Updater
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
    if (big) BigButton(label, go) else SoftButton(label, go)
}

@Composable
fun HomeScreen(st: LocalState, now: Long, nav: Nav) {
    val ctx = LocalContext.current
    val today = Clock.today(now)
    val dk = today.toString()
    val minute = Clock.minuteOfDay(now)
    val sch = st.schedules[dk]
    val items = sch?.items.orEmpty().filter { it.startMin >= 0 && it.endMin > it.startMin }.sortedBy { it.startMin }
    val s = st.settings
    var pinFor by remember { mutableStateOf(false) }
    val current = items.firstOrNull { it.id == st.currentItemId } ?: items.firstOrNull { minute >= it.startMin && minute < it.endMin }
    val next = items.firstOrNull { it.startMin > minute }

    Column(
        Modifier
            .fillMaxSize()
            .verticalScroll(rememberScrollState())
            .padding(horizontal = 24.dp, vertical = 20.dp),
        horizontalAlignment = Alignment.CenterHorizontally,
    ) {
        Column(Modifier.widthIn(max = 900.dp), verticalArrangement = Arrangement.spacedBy(16.dp)) {
            // ---- 머리말 ----
            Row(verticalAlignment = Alignment.CenterVertically) {
                Column(Modifier.weight(1f)) {
                    Text("안녕, ${s.studentName}!", fontSize = 30.sp, fontWeight = FontWeight.ExtraBold)
                    Text("${today.format(DATE_FMT)} · ${Clock.hhmm(now)}", fontSize = 17.sp, color = C.Muted)
                }
                TextButton({ pinFor = true }) { Text("⚙️", fontSize = 26.sp) }
            }

            // ---- 🔥 연속 기록 ----
            if (st.streakDate == dk) {
                val msg = Streak.message(st.streakPast, Sync.todayStreakStatus(st, dk))
                if (msg != null) {
                    val fire = msg.startsWith("🔥")
                    Box(
                        Modifier
                            .fillMaxWidth()
                            .clip(RoundedCornerShape(18.dp))
                            .background(if (fire) Color(0xFFFFF1E6) else Color(0xFFF1F2F6))
                            .padding(horizontal = 18.dp, vertical = 14.dp),
                    ) {
                        Text(msg, fontSize = 18.sp, fontWeight = FontWeight.Bold, color = if (fire) Color(0xFFC2410C) else C.Muted)
                    }
                }
            }

            // ---- 시험 D-day ----
            val exams = Exams.upcoming(s.exams, today).take(3)
            if (exams.isNotEmpty()) {
                FlowRow(horizontalArrangement = Arrangement.spacedBy(10.dp), verticalArrangement = Arrangement.spacedBy(10.dp)) {
                    exams.forEach { e ->
                        val soon = e.left <= 7
                        Row(
                            Modifier
                                .clip(RoundedCornerShape(50))
                                .background(if (soon) C.BadSoft else Color.White)
                                .padding(horizontal = 16.dp, vertical = 10.dp),
                            verticalAlignment = Alignment.CenterVertically,
                        ) {
                            Text("🎯 ${e.label}", fontSize = 17.sp, fontWeight = FontWeight.ExtraBold, color = if (soon) C.Bad else C.Primary)
                            Spacer(Modifier.width(8.dp))
                            Text(e.name, fontSize = 17.sp, fontWeight = FontWeight.SemiBold)
                        }
                    }
                }
            }

            // ---- 새 버전 ----
            if (st.updateAvailable.isNotBlank()) {
                Section(container = C.PrimarySoft) {
                    Text("📲 새 버전 ${st.updateAvailable} 이 나왔어요.", fontSize = 16.sp, color = C.Primary, fontWeight = FontWeight.Bold)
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
                Section(container = C.WarnSoft) {
                    Text("⚠️ 꺼져 있는 보호 기능이 있어요. 형 앱에도 경고가 떠요.", fontSize = 16.sp, color = C.Warn)
                    SoftButton("다시 켜기", { nav.screen = Screen.Setup })
                }
            }
            if (now < st.pinOverrideUntil) {
                Alert("🔑 엄마 PIN으로 ${Clock.hhmm(st.pinOverrideUntil)}까지 잠금·딴짓 차단이 꺼져 있어요.", fg = C.Primary, bg = C.PrimarySoft)
            }

            // ---- 지금 일정 ----
            if (current != null) {
                val state = st.states[current.id] ?: ""
                val total = (current.endMin - current.startMin).coerceAtLeast(1)
                val elapsed = (minute - current.startMin).coerceIn(0, total)
                val p = st.progress[progressKey(dk, current.id)]
                Section(container = C.PrimarySoft) {
                    Row(verticalAlignment = Alignment.CenterVertically) {
                        Text("지금", fontSize = 15.sp, color = C.Primary, fontWeight = FontWeight.Bold)
                        Spacer(Modifier.width(10.dp))
                        StatePill(state)
                    }
                    Text("${kindEmoji(current.kind)} ${current.title}", fontSize = 28.sp, fontWeight = FontWeight.ExtraBold)
                    val sub = listOf(current.subject.takeIf { it.isNotBlank() && it != "기타" }, current.detail.takeIf { it.isNotBlank() }).filterNotNull()
                    if (sub.isNotEmpty()) Text(sub.joinToString(" · "), fontSize = 17.sp)
                    Text("${current.start} ~ ${current.end} · ${current.endMin - minute}분 남음", fontSize = 16.sp, color = C.Muted)
                    LinearProgressIndicator(progress = { elapsed / total.toFloat() }, modifier = Modifier.fillMaxWidth())
                    if (current.needsPhoto) Text("끝나면 사진으로 인증해요. " + com.studymate.core.Subjects.photoHint(com.studymate.core.Subjects.group(current)) + if (current.criteria.isNotBlank()) " (기준: ${current.criteria})" else "", fontSize = 15.sp, color = C.Muted)
                    p?.lastFeedback?.takeIf { it.isNotBlank() }?.let { Text("💬 $it", fontSize = 15.sp) }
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
            } else if (next != null) {
                Section {
                    Text("다음 일정", fontSize = 15.sp, color = C.Muted)
                    Text("${kindEmoji(next.kind)} ${next.start} ${next.title}", fontSize = 24.sp, fontWeight = FontWeight.Bold)
                    Text("${next.startMin - minute}분 뒤에 시작해요", fontSize = 16.sp, color = C.Muted)
                }
            }

            // ---- 해야 할 일 (끝났는데 인증 안 한 것) ----
            val todo = items.filter { it.id != current?.id && (st.states[it.id] ?: "") in setOf("awaiting", "quiz", "missed", "rejected", "escalated") }
            if (todo.isNotEmpty()) {
                Section(title = "⚠️ 아직 안 한 것", container = C.WarnSoft) {
                    todo.forEach { item ->
                        val state = st.states[item.id] ?: ""
                        Row(verticalAlignment = Alignment.CenterVertically) {
                            Column(Modifier.weight(1f)) {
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

            // ---- 오늘 일과표 ----
            Section(title = "📅 오늘 일과표") {
                if (items.isEmpty()) {
                    Text(if (Plans.canEdit(st)) "오늘 일과표가 아직 없어요. 일과표 사진을 올리거나 「내 일정」에서 직접 넣어요." else "오늘 일과표가 아직 없어요. 종이에 쓴 일과표를 찍어서 올려 주세요.", fontSize = 16.sp, color = C.Muted)
                }
                items.forEachIndexed { i, item ->
                    if (i > 0) HorizontalDivider(color = Color(0xFFEDEEF3))
                    val state = st.states[item.id] ?: ""
                    val isNow = minute >= item.startMin && minute < item.endMin
                    Row(
                        Modifier
                            .fillMaxWidth()
                            .clip(RoundedCornerShape(12.dp))
                            .background(if (isNow) C.PrimarySoft else Color.Transparent)
                            .padding(vertical = 8.dp, horizontal = 6.dp),
                        verticalAlignment = Alignment.CenterVertically,
                    ) {
                        Text("${item.start}\n${item.end}", fontSize = 14.sp, color = C.Muted, modifier = Modifier.width(56.dp))
                        Text(kindEmoji(item.kind), fontSize = 22.sp)
                        Spacer(Modifier.width(10.dp))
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
                if (sch != null && sch.source == "student") Text("✏️ 내가 올린 일과표예요 (${s.managerName}도 고칠 수 있어요)", fontSize = 13.sp, color = C.Muted)
            }

            FlowRow(horizontalArrangement = Arrangement.spacedBy(12.dp), verticalArrangement = Arrangement.spacedBy(12.dp)) {
                val unread = Qna.unread(st)
                BigButton("❓ 질문하기" + if (unread > 0) " · 새 답 $unread" else "", { nav.screen = Screen.Qna }, color = if (unread > 0) C.Ok else C.Primary)
                SoftButton("📅 내 일정 (하루·일주일)", { nav.screen = Screen.Plan() })
                SoftButton("📒 오답 노트", { nav.screen = Screen.Notes })
                SoftButton("📝 일과표 사진 올리기", { nav.screen = Screen.Paper() })
            }

            // ---- 동기화 상태 ----
            val ago = if (st.lastSyncOk > 0) ((now - st.lastSyncOk) / 60_000).toInt() else -1
            val pending = remember(st.lastSyncOk, st.lastStatusAt) { Outbox.size() }
            Text(
                buildString {
                    append(if (ago < 0) "아직 동기화 안 됨" else if (ago < 1) "방금 동기화됨" else "${ago}분 전 동기화")
                    if (pending > 0) append(" · 보낼 것 ${pending}개 대기 중")
                    if (st.lastError.isNotBlank() && ago != 0) append(" · ${st.lastError}")
                },
                fontSize = 13.sp, color = C.Muted,
            )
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
