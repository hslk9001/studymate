package com.studymate.student.ui

import android.view.accessibility.AccessibilityManager
import androidx.compose.foundation.background
import androidx.compose.foundation.clickable
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.height
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.shape.RoundedCornerShape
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
import androidx.compose.ui.draw.clip
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.platform.LocalConfiguration
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.semantics.Role
import androidx.compose.ui.semantics.clearAndSetSemantics
import androidx.compose.ui.semantics.contentDescription
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.style.TextAlign
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.sp
import androidx.compose.ui.window.DialogProperties
import androidx.compose.ui.window.SecureFlagPolicy
import com.studymate.student.Clock
import com.studymate.student.Flows
import kotlinx.coroutines.launch

@Composable
fun PinDialog(
    title: String,
    desc: String,
    onDismiss: () -> Unit,
    check: suspend (String) -> Flows.PinResult,
    onOk: () -> Unit,
) {
    var pin by remember { mutableStateOf("") }
    var msg by remember { mutableStateOf("") }
    var busy by remember { mutableStateOf(false) }
    val scope = rememberCoroutineScope()
    AlertDialog(
        onDismissRequest = onDismiss,
        properties = DialogProperties(securePolicy = SecureFlagPolicy.SecureOn), // 화면 녹화로 PIN 을 알아내지 못하게
        title = { Text(title) },
        text = {
            Column(Modifier.verticalScroll(rememberScrollState())) {
                Text(desc, fontSize = 15.sp)
                Gap()
                Text(
                    if (pin.isEmpty()) "번호를 눌러 주세요" else "● ".repeat(pin.length).trim(),
                    Modifier.fillMaxWidth().semantics { contentDescription = "보호자 PIN ${pin.length}자리 넣음" },
                    fontSize = if (pin.isEmpty()) 15.sp else 20.sp,
                    color = if (pin.isEmpty()) C.Muted else C.Ink,
                    textAlign = TextAlign.Center,
                )
                Gap()
                PinPad(enabled = !busy) { k -> pin = if (k == null) pin.dropLast(1) else (pin + k).take(8) }
                if (msg.isNotBlank()) {
                    Gap(8)
                    Text(msg, color = C.Bad, fontSize = 14.sp)
                }
            }
        },
        confirmButton = {
            TextButton(
                onClick = {
                    busy = true
                    msg = ""
                    scope.launch {
                        when (val r = check(pin)) {
                            Flows.PinResult.Ok -> onOk()
                            is Flows.PinResult.Wrong -> {
                                msg = "PIN이 틀렸어요 (${r.left}번 남음)"
                                pin = ""
                            }
                            is Flows.PinResult.Blocked -> msg = "너무 많이 틀렸어요. ${Clock.hhmm(r.untilMs)} 이후에 다시 해 주세요."
                            is Flows.PinResult.Error -> msg = r.message
                        }
                        busy = false
                    }
                },
                enabled = pin.length >= 4 && !busy,
            ) { Text(if (busy) "확인 중…" else "확인") }
        },
        dismissButton = { TextButton(onDismiss) { Text("취소") } },
    )
}

/**
 * 은행 앱의 보안 키패드처럼 앱이 직접 그린 숫자판. 시스템 키보드로 받으면 입력을 적어 두는 키보드 앱이나
 * 「터치 위치 표시」를 켠 화면 녹화로 PIN 이 샌다. 자리도 열 때마다 섞는다.
 * 지우기는 null 로 알린다.
 */
@Composable
private fun PinPad(enabled: Boolean, onKey: (Int?) -> Unit) {
    val digits = remember { (0..9).shuffled(java.security.SecureRandom()) }
    // 화면을 읽어 주는 기능(TalkBack)을 쓸 때만 숫자를 접근성 정보에 싣는다. 다른 접근성 앱이 엿볼 수 있다
    val ctx = LocalContext.current
    val spoken = remember { ctx.getSystemService(AccessibilityManager::class.java)?.isTouchExplorationEnabled == true }
    val columns = if (LocalConfiguration.current.screenHeightDp < 480) 6 else 3 // 폰을 눕히면 두 줄로
    Column(verticalArrangement = Arrangement.spacedBy(8.dp)) {
        for (row in (digits.take(9) + listOf(null, digits[9], -1)).chunked(columns)) {
            Row(Modifier.fillMaxWidth(), horizontalArrangement = Arrangement.spacedBy(8.dp)) {
                for (k in row) {
                    if (k == null) {
                        Box(Modifier.weight(1f))
                        continue
                    }
                    Box(
                        (if (spoken) Modifier else Modifier.clearAndSetSemantics { })
                            .weight(1f)
                            .height(52.dp)
                            .clip(RoundedCornerShape(14.dp))
                            .background(if (k < 0) Color.Transparent else C.Surface3)
                            .clickable(enabled, role = Role.Button) { onKey(k.takeIf { it >= 0 }) },
                        contentAlignment = Alignment.Center,
                    ) {
                        Text(if (k < 0) "지우기" else "$k", color = C.Ink, fontSize = if (k < 0) 16.sp else 22.sp, fontWeight = FontWeight.SemiBold)
                    }
                }
            }
        }
    }
}
