package com.studymate.student.ui

import android.content.Intent
import androidx.activity.compose.BackHandler
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.FlowRow
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.widthIn
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.verticalScroll
import androidx.compose.material3.OutlinedTextField
import androidx.compose.material3.OutlinedTextFieldDefaults
import androidx.compose.material3.Text
import androidx.compose.material3.TextButton
import androidx.compose.runtime.Composable
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.style.TextAlign
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.sp
import com.studymate.core.LockReason
import com.studymate.core.josa
import com.studymate.student.Clock
import com.studymate.student.Flows
import com.studymate.student.LocalState
import com.studymate.student.Nav
import com.studymate.student.Protect
import com.studymate.student.Screen
import com.studymate.student.Sync

@Composable
fun LockScreen(st: LocalState, now: Long, nav: Nav) {
    val ctx = LocalContext.current
    BackHandler(enabled = true) {} // 뒤로 가기로 못 나가게
    var showPin by remember { mutableStateOf(false) }
    var reqText by remember { mutableStateOf("") }
    var reqMsg by remember { mutableStateOf("") }
    val s = st.settings
    val dk = Clock.today(now).toString()
    val items = st.schedules[dk]?.items.orEmpty()
    val next = items.filter { it.startMin > Clock.minuteOfDay(now) }.minByOrNull { it.startMin }

    Column(
        Modifier
            .fillMaxSize()
            .verticalScroll(rememberScrollState())
            .padding(28.dp),
        horizontalAlignment = Alignment.CenterHorizontally,
    ) {
        Column(Modifier.widthIn(max = 720.dp), verticalArrangement = Arrangement.spacedBy(16.dp), horizontalAlignment = Alignment.CenterHorizontally) {
            LineIcon(Ic.Lock, tint = Color.White, size = 64)
            Text("태블릿이 잠겼어요", fontSize = 34.sp, fontWeight = FontWeight.ExtraBold, color = Color.White)
            Text(
                "아래 할 일을 하면 바로 풀려요. 안 되면 ${s.managerName}한테 풀어 달라고 할 수 있어요.",
                fontSize = 17.sp, color = C.LockMuted, textAlign = TextAlign.Center,
            )
            Text(Clock.hhmm(now), fontSize = 22.sp, color = C.LockMuted)

            st.lockReasons.forEach { r -> ReasonCard(r, st, nav) }

            // ---- 선생님에게 요청 ----
            Section(container = C.LockCard, border = C.LockLine) {
                Text("${s.managerName}한테 풀어 달라고 하기", fontSize = 18.sp, fontWeight = FontWeight.Bold, color = Color.White)
                OutlinedTextField(
                    value = reqText,
                    onValueChange = { reqText = it.take(200) },
                    placeholder = { Text("하고 싶은 말 (예: 사진 다시 찍었는데 확인해 줘)") },
                    modifier = Modifier.fillMaxWidth(),
                    colors = OutlinedTextFieldDefaults.colors(
                        focusedTextColor = Color.White, unfocusedTextColor = Color.White,
                        focusedBorderColor = C.Primary, unfocusedBorderColor = Color(0xFF3F3F48),
                        focusedPlaceholderColor = C.LockMuted, unfocusedPlaceholderColor = C.LockMuted, cursorColor = Color.White,
                    ),
                )
                Row(verticalAlignment = Alignment.CenterVertically, horizontalArrangement = Arrangement.spacedBy(12.dp)) {
                    BigButton("보내기", {
                        reqMsg = Flows.requestUnlock(ctx, reqText) ?: "보냈어요! ${josa(s.managerName, "이", "가")} 확인하면 풀려요."
                        reqText = ""
                    }, color = Color.White, content = C.Text)
                    if (st.lastUnlockRequestAt > 0) {
                        Text("마지막 요청 ${Clock.hhmm(st.lastUnlockRequestAt)}", color = C.LockMuted, fontSize = 14.sp)
                    }
                }
                if (reqMsg.isNotBlank()) Text(reqMsg, color = C.LockOk, fontSize = 15.sp)
            }

            if (next != null) Text("다음 일정: ${next.start} ${next.title}", color = C.LockMuted, fontSize = 16.sp)

            FlowRow(horizontalArrangement = Arrangement.spacedBy(10.dp), verticalArrangement = Arrangement.spacedBy(10.dp)) {
                TextButton({ showPin = true }) { Text("보호자 PIN", color = Color.White, fontSize = 16.sp) }
                TextButton({
                    try {
                        ctx.startActivity(Intent(Intent.ACTION_DIAL).addFlags(Intent.FLAG_ACTIVITY_NEW_TASK))
                    } catch (_: Exception) {
                    }
                }) { Text("전화", color = Color.White, fontSize = 16.sp) }
                TextButton({
                    Flows.allowWifiSettings()
                    try {
                        ctx.startActivity(Protect.wifiPanel().addFlags(Intent.FLAG_ACTIVITY_NEW_TASK))
                    } catch (_: Exception) {
                    }
                }) { Text("와이파이 연결", color = Color.White, fontSize = 16.sp) }
                TextButton({ Sync.kick(ctx, force = true) }) { Text("새로고침", color = Color.White, fontSize = 16.sp) }
            }
        }
    }

    if (showPin) {
        PinDialog(
            title = "보호자 PIN으로 풀기",
            desc = "${s.pinUnlockMinutes}분 동안 잠금과 딴짓 차단이 꺼지고, 지금까지 밀린 인증은 넘어가요. ${s.managerName}에게 알림이 가요.",
            onDismiss = { showPin = false },
            check = { Flows.pinUnlock(ctx, it) },
            onOk = { showPin = false },
        )
    }
}

@Composable
private fun ReasonCard(r: LockReason, st: LocalState, nav: Nav) {
    val s = st.settings
    val narrow = narrow()
    val (icon, action) = when (r.type) {
        "missing_photo" -> Ic.Camera to ("지금 사진 찍기" to { nav.screen = Screen.Capture(r.itemId) })
        "quiz" -> Ic.Book to ("퀴즈 풀기" to { nav.screen = Screen.Quiz(r.itemId) })
        "rejected" -> Ic.Camera to ("다시 찍기" to { nav.screen = Screen.Capture(r.itemId) })
        "escalated" -> Ic.Clock to ("다시 찍어 보기" to { nav.screen = Screen.Capture(r.itemId) })
        "manual" -> Ic.Lock to null
        "distraction" -> Ic.Alert to null
        else -> Ic.Lock to null
    }
    Section(container = C.LockCard, border = C.LockLine) {
        Row(verticalAlignment = Alignment.CenterVertically, horizontalArrangement = Arrangement.spacedBy(14.dp)) {
            LineIcon(icon, tint = Color.White, size = 32)
            Column(Modifier.weight(1f)) {
                Text(Sync.describe(r, s), fontSize = 18.sp, fontWeight = FontWeight.SemiBold, color = Color.White)
                if (r.since > 0) Text("${Clock.hhmm(r.since)}부터", fontSize = 13.sp, color = C.LockMuted)
                when (r.type) {
                    "distraction", "manual" -> Text("${josa(s.managerName, "이", "가")} 풀어 주거나 보호자 PIN으로만 풀 수 있어요.", fontSize = 14.sp, color = C.LockMuted)
                    "escalated" -> Text("${josa(s.managerName, "이", "가")} 사진을 승인하면 풀려요. 더 잘 보이게 다시 찍어서 AI를 통과해도 풀려요.", fontSize = 14.sp, color = C.LockMuted)
                }
            }
            if (action != null && !narrow) BigButton(action.first, action.second, color = C.Primary)
        }
        if (action != null && narrow) BigButton(action.first, action.second, Modifier.fillMaxWidth(), color = C.Primary)
    }
}
