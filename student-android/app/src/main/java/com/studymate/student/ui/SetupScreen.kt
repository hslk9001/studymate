package com.studymate.student.ui

import android.Manifest
import android.content.Context
import android.content.Intent
import android.content.pm.PackageManager
import android.os.Build
import androidx.activity.compose.rememberLauncherForActivityResult
import androidx.activity.result.contract.ActivityResultContracts
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.widthIn
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.verticalScroll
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
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.sp
import androidx.core.content.ContextCompat
import androidx.lifecycle.Lifecycle
import androidx.lifecycle.compose.LifecycleEventEffect
import com.studymate.student.Updater
import com.studymate.core.Modes
import com.studymate.core.josa
import com.studymate.student.Protect
import com.studymate.student.Store
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.shape.CircleShape
import androidx.compose.foundation.background
import androidx.compose.foundation.border
import androidx.compose.ui.draw.clip
import kotlinx.coroutines.delay

private fun open(ctx: Context, i: Intent) {
    try {
        ctx.startActivity(i.addFlags(Intent.FLAG_ACTIVITY_NEW_TASK))
    } catch (e: Exception) {
        try {
            ctx.startActivity(Protect.appDetails(ctx).addFlags(Intent.FLAG_ACTIVITY_NEW_TASK))
        } catch (_: Exception) {
        }
    }
}

@Composable
fun SetupScreen(firstTime: Boolean, onDone: () -> Unit) {
    val ctx = LocalContext.current
    var tick by remember { mutableIntStateOf(0) }
    LifecycleEventEffect(Lifecycle.Event.ON_RESUME) { tick++ }
    LaunchedEffect(Unit) { while (true) { delay(2_000); tick++ } } // 접근성 서비스는 켜고 나서 조금 뒤에 붙는다
    val p = remember(tick) { Protect.check(ctx) }
    val camOk = remember(tick) { ContextCompat.checkSelfPermission(ctx, Manifest.permission.CAMERA) == PackageManager.PERMISSION_GRANTED }
    val notifLauncher = rememberLauncherForActivityResult(ActivityResultContracts.RequestPermission()) { tick++ }
    val camLauncher = rememberLauncherForActivityResult(ActivityResultContracts.RequestPermission()) { tick++ }
    var showSkip by remember { mutableStateOf(false) }

    val mode = Store.current.mode
    val strong = mode == Modes.STRONG
    val monitors = mode != Modes.TUTOR
    val required = camOk && Protect.requiredOk(p, mode)
    var n = 0
    fun num() = "${++n}. "
    Column(
        Modifier
            .fillMaxSize()
            .verticalScroll(rememberScrollState())
            .padding(28.dp),
        horizontalAlignment = Alignment.CenterHorizontally,
    ) {
        Column(Modifier.widthIn(max = 720.dp), verticalArrangement = Arrangement.spacedBy(14.dp)) {
            Text(if (firstTime) "처음 설정" else "권한 설정", fontSize = 30.sp, fontWeight = FontWeight.ExtraBold)
            Section(container = C.PrimarySoft) {
                Text("이 기기 관리 방식: ${Modes.label(mode)}", fontSize = 17.sp, fontWeight = FontWeight.Bold, color = C.Primary)
                Text(Modes.help(mode) + " (${josa(Store.current.settings.managerName, "이", "가")} 매니저 앱에서 바꿀 수 있어요)", fontSize = 15.sp)
            }
            Text(
                "아래 항목을 차례대로 켜 주세요." + if (monitors) " 켜 둔 기능을 나중에 끄면 ${Store.current.settings.managerName}에게 알림이 가요." else "",
                fontSize = 16.sp, color = C.Muted,
            )
            Step(
                num() + "알림 허용", "일정 시작·끝, 인증 재촉 알림을 받아요.", p.notifications,
            ) {
                if (Build.VERSION.SDK_INT >= 33) notifLauncher.launch(Manifest.permission.POST_NOTIFICATIONS)
                else open(ctx, Protect.appDetails(ctx))
            }
            Step(num() + "카메라 허용", "공부 인증 사진과 종이 일과표를 찍어요.", camOk) {
                camLauncher.launch(Manifest.permission.CAMERA)
            }
            if (monitors) Step(
                num() + "다른 앱 위에 표시", (if (strong) "잠겼을 때 잠금 화면을" else "딴짓 경고 화면을") + " 바로 띄우려면 필요해요. 목록에서 「스터디메이트」를 찾아 켜 주세요.", p.overlay,
            ) { open(ctx, Protect.overlaySettings(ctx)) }
            if (monitors) Step(
                num() + "접근성 서비스 켜기",
                "설정 → 접근성 → 설치된 앱(또는 설치된 서비스) → 「스터디메이트 지킴이」 → 켜기.\n" +
                    "켜기가 회색으로 막혀 있으면: 아래 「앱 정보」 → 오른쪽 위 ⋮ → 「제한된 설정 허용」을 누른 뒤 다시 해 보세요.\n" +
                    "이미 켜져 있다고 나오면: 껐다가 다시 켜 주세요.",
                p.accessibility,
                extra = { TextButton({ open(ctx, Protect.appDetails(ctx)) }) { Text("앱 정보 열기") } },
            ) { open(ctx, Protect.accessibilitySettings()) }
            if (strong) Step(
                num() + "기기 관리자 켜기", "켜 두면 스터디메이트를 함부로 지울 수 없어요.", p.deviceAdmin,
            ) { open(ctx, Protect.adminRequest(ctx)) }
            val needN = n
            Step(
                num() + "배터리 최적화 제외", "앱이 꺼지지 않고 제때 알림을 보내요. 「허용」을 눌러 주세요.\n" +
                    "삼성 태블릿이면 설정 → 배터리 → 백그라운드 사용 제한 → 「절전 예외 앱」에도 스터디메이트를 추가해 주세요.",
                p.batteryOptIgnored, optional = true,
            ) { open(ctx, Protect.batterySettings(ctx)) }
            if (Updater.enabled() && !p.deviceOwner) {
                Step(
                    "자동 업데이트 허용", "「이 출처 허용」을 켜 두면 새 버전이 나왔을 때 앱이 알아서 받아요. 설치할 때 「업데이트」만 누르면 돼요.",
                    ctx.packageManager.canRequestPackageInstalls(), optional = true,
                ) { open(ctx, Updater.permissionIntent(ctx)) }
            }
            if (!p.exactAlarm) {
                Step(num() + "알람 및 리마인더 허용", "정확한 시간에 알림을 보내요.", p.exactAlarm, optional = true) {
                    open(ctx, Protect.exactAlarmSettings(ctx))
                }
            }
            if (!p.autoTime) {
                Step("자동 날짜 및 시간 켜기", "시계를 바꿔도 앱은 서버 시간으로 동작해요. 그래도 켜 두는 게 좋아요.", p.autoTime, optional = true) {
                    open(ctx, Protect.dateSettings())
                }
            }
            if (strong) Section(title = if (p.deviceOwner) "강력 잠금 모드 켜짐" else "(선택) 강력 잠금 모드", container = if (p.deviceOwner) C.OkSoft else androidx.compose.ui.graphics.Color.White) {
                Text(
                    if (p.deviceOwner) "잠기면 홈·최근 앱 버튼까지 막히고, 공부 시간엔 딴짓 앱이 아예 실행되지 않아요."
                    else "컴퓨터에 연결해서 한 번 설정하면, 잠겼을 때 홈 버튼까지 막는 더 강한 잠금을 쓸 수 있어요. 방법은 설명서(README)의 「강력 잠금」을 보세요.",
                    fontSize = 15.sp,
                )
            }
            if (required) {
                BigButton(if (firstTime) "시작하기" else "확인", onDone, Modifier.fillMaxWidth(), color = C.Ok)
            } else {
                Alert("필수 항목(1~$needN)을 모두 켜야 시작할 수 있어요.")
                if (showSkip) {
                    Alert(if (monitors) "일부를 건너뛰면 딴짓 경고가 제대로 안 될 수 있고, 선생님 앱에 경고가 떠요." else "알림을 안 켜면 일정 시작·끝을 놓칠 수 있어요.", fg = C.Bad, bg = C.BadSoft)
                    SoftButton("그래도 시작", onDone)
                } else {
                    TextButton({ showSkip = true }) { Text("기기에서 안 되는 항목이 있나요?") }
                }
            }
        }
    }
}

@Composable
private fun Step(
    title: String,
    desc: String,
    ok: Boolean,
    optional: Boolean = false,
    extra: @Composable () -> Unit = {},
    onClick: () -> Unit,
) {
    Section(container = if (ok) C.OkSoft else androidx.compose.ui.graphics.Color.White) {
        Row(verticalAlignment = Alignment.CenterVertically, horizontalArrangement = Arrangement.spacedBy(12.dp)) {
            Box(
                Modifier
                    .size(32.dp)
                    .clip(CircleShape)
                    .background(if (ok) C.Ok else androidx.compose.ui.graphics.Color.White)
                    .border(1.5.dp, if (ok) C.Ok else C.LineStrong, CircleShape),
                contentAlignment = Alignment.Center,
            ) { if (ok) LineIcon(Ic.Check, tint = androidx.compose.ui.graphics.Color.White, size = 20) }
            Column(Modifier.weight(1f)) {
                Text(title + if (optional) " (권장)" else "", fontSize = 18.sp, fontWeight = FontWeight.Bold)
                Text(desc, fontSize = 15.sp, color = C.Muted)
            }
            if (!ok && !narrow()) BigButton("켜기", onClick)
        }
        if (!ok && narrow()) BigButton("켜기", onClick, Modifier.fillMaxWidth())
        if (!ok) extra()
    }
}
