package com.studymate.student.ui

import com.studymate.core.Ai
import com.studymate.core.AiFeatures
import com.studymate.core.Modes
import com.studymate.student.Remote

import androidx.activity.compose.BackHandler
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.FlowRow
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.widthIn
import androidx.compose.foundation.lazy.LazyColumn
import androidx.compose.foundation.lazy.items
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.verticalScroll
import androidx.compose.material3.AlertDialog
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
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.sp
import androidx.lifecycle.compose.collectAsStateWithLifecycle
import com.studymate.student.Updater
import com.studymate.student.BuildConfig
import com.studymate.student.Clock
import com.studymate.student.Flows
import com.studymate.student.Nav
import com.studymate.student.Outbox
import com.studymate.student.Protect
import com.studymate.student.Screen
import com.studymate.student.Store
import com.studymate.student.Sync
import kotlinx.coroutines.launch

/** 보호자 PIN 을 넣어야 들어오는 관리자 메뉴 */
@Composable
fun AdminScreen(nav: Nav) {
    val ctx = LocalContext.current
    val scope = rememberCoroutineScope()
    val st by Store.state.collectAsStateWithLifecycle()
    var confirmUnpair by remember { mutableStateOf(false) }
    var confirmOwner by remember { mutableStateOf(false) }
    var licenses by remember { mutableStateOf(false) }
    var msg by remember { mutableStateOf("") }
    BackHandler { nav.home() }

    Column(
        Modifier
            .fillMaxSize()
            .verticalScroll(rememberScrollState())
            .padding(24.dp),
        horizontalAlignment = Alignment.CenterHorizontally,
    ) {
        Column(Modifier.widthIn(max = 760.dp), verticalArrangement = Arrangement.spacedBy(14.dp)) {
            Row(verticalAlignment = Alignment.CenterVertically) {
                Text("관리자 메뉴", fontSize = 26.sp, fontWeight = FontWeight.ExtraBold, modifier = Modifier.weight(1f))
                TextButton({ nav.home() }) { Text("닫기", fontSize = 17.sp) }
            }
            Section(title = "연결") {
                val p = st.pairing
                Text("Firebase 프로젝트: ${p?.projectId ?: "-"}", fontSize = 15.sp)
                Text("가족 ID: ${p?.fid?.take(6) ?: "-"}…", fontSize = 15.sp)
                Text("마지막 동기화: ${if (st.lastSyncOk > 0) Clock.hhmm(st.lastSyncOk) else "없음"} · 보낼 것 ${Outbox.size()}개", fontSize = 15.sp)
                if (st.lastError.isNotBlank()) Text("최근 오류: ${st.lastError}", fontSize = 14.sp, color = C.Bad)
                Text("AI: ${if (Remote.hasAi(st)) "키 있음 · ${Ai.resolve(st.settings, st.secrets, null).let { "${it.provider} ${it.model}" }}" else "키 없음 (선생님 앱에서 설정)"}", fontSize = 15.sp)
                val routed = listOf(AiFeatures.PHOTO to "사진", AiFeatures.SCHEDULE to "일과표", AiFeatures.QUIZ to "퀴즈", AiFeatures.QNA to "질문", AiFeatures.APPS to "앱 판단")
                    .filter { (f, _) -> st.settings.aiRoutes.containsKey(f) }
                    .joinToString(" · ") { (f, l) -> Ai.resolve(st.settings, st.secrets, f).let { "$l: ${it.model}" } }
                if (routed.isNotBlank()) Text("기능별 AI: $routed", fontSize = 14.sp, color = C.Muted)
                Text("관리 강도: ${Modes.label(st.mode)}", fontSize = 15.sp)
                val skew = Clock.skewSec()
                if (kotlin.math.abs(skew) > 120) Text("기기 시계가 ${skew / 60}분 틀려요. 앱은 서버 시간으로 동작해요.", fontSize = 14.sp, color = C.Warn)
                FlowRow(horizontalArrangement = Arrangement.spacedBy(10.dp), verticalArrangement = Arrangement.spacedBy(10.dp)) {
                    SoftButton("지금 동기화", {
                        Sync.kick(ctx, force = true)
                        msg = "동기화를 시작했어요"
                    })
                    SoftButton("보호 기능 설정", { nav.screen = Screen.Setup })
                }
            }
            Section(title = "강력 잠금 (기기 소유자)") {
                if (st.protections.deviceOwner) {
                    Text("켜져 있어요. 잠기면 홈·최근 앱 버튼이 막히고, 공부 시간엔 딴짓 앱이 정지돼요. 앱 삭제와 안전 모드도 막혀 있어요.", fontSize = 15.sp)
                    SoftButton("강력 잠금 해제", { confirmOwner = true })
                } else {
                    Text("꺼져 있어요. 켜는 방법은 설명서(README)의 「강력 잠금」을 보세요. (컴퓨터와 USB 케이블 필요)", fontSize = 15.sp)
                }
            }
            Section(title = "보호자 PIN 잠금 해제 상태") {
                Text(
                    if (Clock.now() < st.pinOverrideUntil) "${Clock.hhmm(st.pinOverrideUntil)}까지 풀려 있어요" else "사용 중 아님",
                    fontSize = 15.sp,
                )
                if (Clock.now() < st.pinOverrideUntil) SoftButton("지금 다시 잠금 켜기", {
                    Store.update { it.copy(pinOverrideUntil = 0) }
                    Sync.kick(ctx)
                })
            }
            Section(title = "연결 끊기") {
                Text("이 태블릿의 기록을 지우고 처음 화면으로 돌아가요. 선생님 앱에 기록이 남아요.", fontSize = 15.sp)
                SoftButton("연결 끊기", { confirmUnpair = true })
            }
            if (Updater.enabled()) {
                Section(title = "업데이트") {
                    Text(
                        when {
                            st.updateAvailable.isNotBlank() -> "새 버전 ${st.updateAvailable} 이 있어요."
                            st.updateError.isNotBlank() -> "확인 실패: ${st.updateError}"
                            st.updateCheckedAt > 0 -> "최신 버전이에요."
                            else -> "아직 확인하지 않았어요."
                        },
                        fontSize = 15.sp,
                    )
                    SoftButton("지금 확인", {
                        Updater.maybeCheck(ctx, force = true)
                        msg = "새 버전을 확인하고 있어요. 있으면 바로 설치 창이 떠요."
                    })
                }
            }
            Row(verticalAlignment = Alignment.CenterVertically) {
                Text("스터디메이트 ${BuildConfig.VERSION_NAME}", fontSize = 13.sp, color = C.Muted)
                TextButton({ licenses = true }) { Text("오픈소스 라이선스", fontSize = 13.sp, color = C.Muted) }
            }
            if (msg.isNotBlank()) Alert(msg, fg = C.Primary, bg = C.PrimarySoft)
        }
    }

    if (licenses) {
        val lines = remember { ctx.assets.open("licenses.txt").bufferedReader().use { it.readText() }.split("\n\n") }
        AlertDialog(
            onDismissRequest = { licenses = false },
            title = { Text("오픈소스 라이선스") },
            text = { LazyColumn { items(lines) { Text(it, Modifier.padding(bottom = 10.dp), fontSize = 12.sp, lineHeight = 17.sp) } } },
            confirmButton = { TextButton({ licenses = false }) { Text("닫기") } },
        )
    }
    if (confirmUnpair) {
        AlertDialog(
            onDismissRequest = { confirmUnpair = false },
            title = { Text("연결을 끊을까요?") },
            text = { Text("다시 쓰려면 선생님 앱의 QR 코드로 다시 연결해야 해요.") },
            confirmButton = {
                TextButton({
                    confirmUnpair = false
                    scope.launch { Flows.unpair(ctx) }
                }) { Text("끊기") }
            },
            dismissButton = { TextButton({ confirmUnpair = false }) { Text("취소") } },
        )
    }
    if (confirmOwner) {
        AlertDialog(
            onDismissRequest = { confirmOwner = false },
            title = { Text("강력 잠금을 해제할까요?") },
            text = { Text("다시 켜려면 컴퓨터에서 설정을 다시 해야 해요.") },
            confirmButton = {
                TextButton({
                    confirmOwner = false
                    Protect.releaseOwner(ctx)
                    Store.update { it.copy(suspended = emptyList(), suspendedFor = "") }
                    Sync.kick(ctx)
                    msg = "강력 잠금을 해제했어요"
                }) { Text("해제") }
            },
            dismissButton = { TextButton({ confirmOwner = false }) { Text("취소") } },
        )
    }
}
