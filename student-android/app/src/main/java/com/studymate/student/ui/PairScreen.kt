package com.studymate.student.ui

import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.height
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.widthIn
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.verticalScroll
import androidx.compose.material3.OutlinedTextField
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
import com.studymate.core.E2ee
import com.studymate.core.Invite
import com.studymate.student.Flows
import kotlinx.coroutines.CompletableDeferred
import kotlinx.coroutines.launch

@Composable
fun PairScreen() {
    val ctx = LocalContext.current
    val scope = rememberCoroutineScope()
    var code by remember { mutableStateOf("") }
    var scanning by remember { mutableStateOf(false) }
    var busy by remember { mutableStateOf(false) }
    var error by remember { mutableStateOf("") }
    var invite by remember { mutableStateOf<Pair<Invite, CompletableDeferred<Boolean?>>?>(null) }

    invite?.let { (inv, answer) ->
        val reply = { ok: Boolean? -> invite = null; answer.complete(ok); Unit }
        AlertDialog(
            onDismissRequest = { reply(null) },
            title = { Text("아는 선생님이 맞나요?") },
            text = { Text("「${inv.managerName}」${if (inv.from.isBlank()) "" else " (${inv.from})"} 의 초대예요.\n\n연결하면 이 선생님이 내 일정, 인증 사진, 질문, 앱 사용을 볼 수 있어요.") },
            confirmButton = { TextButton({ reply(true) }) { Text("맞아요, 연결") } },
            dismissButton = { TextButton({ reply(false) }) { Text("모르는 사람이에요") } },
        )
    }

    var askNumber by remember { mutableStateOf<Pair<Boolean, CompletableDeferred<String?>>?>(null) }
    var number by remember { mutableStateOf("") }
    askNumber?.let { (wrong, answer) ->
        val reply = { n: String? -> askNumber = null; answer.complete(n); Unit }
        AlertDialog(
            onDismissRequest = {}, // 번호를 보러 다녀오다 밖을 눌러도 닫히지 않게
            title = { Text("초대 번호를 넣어 주세요") },
            text = {
                Column(verticalArrangement = Arrangement.spacedBy(10.dp)) {
                    Text("선생님에게 받은 10글자예요. 이 번호가 있어야 암호로 잠근 기록이 열려요.")
                    OutlinedTextField(value = number, onValueChange = { number = it }, label = { Text("초대 번호") }, singleLine = true, modifier = Modifier.fillMaxWidth())
                    if (wrong) Text("번호가 맞지 않아요. 가장 최근에 받은 번호인지 확인해 주세요.", color = C.Bad)
                }
            },
            confirmButton = { TextButton({ reply(number) }, enabled = E2ee.cleanCode(number).length == 10) { Text("연결하기") } },
            dismissButton = { TextButton({ reply(null) }) { Text("취소") } },
        )
    }

    fun google() {
        if (busy) return
        busy = true
        error = ""
        scope.launch {
            val err = Flows.googleSignIn(
                ctx,
                confirm = { inv -> CompletableDeferred<Boolean?>().also { invite = inv to it }.await() },
                askNumber = { wrong -> CompletableDeferred<String?>().also { askNumber = wrong to it }.await() },
            )
            busy = false
            if (err != null) error = err
        }
    }

    fun connect(c: String) {
        if (busy) return
        busy = true
        error = ""
        scope.launch {
            val err = Flows.pair(ctx, c)
            busy = false
            if (err != null) error = err
        }
    }

    Column(
        Modifier
            .fillMaxSize()
            .verticalScroll(rememberScrollState())
            .padding(28.dp),
        horizontalAlignment = Alignment.CenterHorizontally,
    ) {
        Column(Modifier.widthIn(max = 640.dp), verticalArrangement = Arrangement.spacedBy(14.dp)) {
            Text("스터디메이트", fontSize = 34.sp, fontWeight = FontWeight.ExtraBold)
            val hasGoogle = Flows.googleReady()
            Text("관리 앱(선생님)과 연결해요. " + (if (hasGoogle) "셋" else "둘") + " 중 편한 방법으로 하면 돼요.", fontSize = 18.sp, color = C.Muted)
            if (hasGoogle) {
                Section(title = "구글로 로그인") {
                    Text("선생님이 매니저 앱 → 사람 관리에서 내 구글 메일을 등록해 뒀다면, 로그인만 하면 바로 연결돼요.", fontSize = 16.sp)
                    BigButton("구글로 로그인", { google() }, Modifier.fillMaxWidth(), enabled = !busy)
                }
            }
            Section(title = "QR 코드로 연결") {
                Text("매니저 앱 → 설정 → 기기 → 「안드로이드」에 나오는 연결 QR 코드를 찍어 주세요.", fontSize = 16.sp)
                if (scanning) {
                    CameraPermissionGate {
                        CameraView(
                            Modifier
                                .fillMaxWidth()
                                .height(360.dp),
                            analyzer = remember {
                                QrAnalyzer { text ->
                                    scanning = false
                                    code = text
                                    connect(text)
                                }
                            },
                            hint = "QR 코드를 화면 가운데에 맞춰 주세요",
                        )
                    }
                    SoftButton("취소", { scanning = false })
                } else {
                    BigButton("QR 코드 찍기", { scanning = true }, Modifier.fillMaxWidth(), enabled = !busy)
                }
            }
            Section(title = "코드 붙여넣기") {
                OutlinedTextField(
                    value = code,
                    onValueChange = { code = it.trim() },
                    label = { Text("SM1. 으로 시작하는 연결 코드") },
                    modifier = Modifier.fillMaxWidth(),
                    singleLine = true,
                )
                Row(horizontalArrangement = Arrangement.spacedBy(12.dp)) {
                    BigButton("연결하기", { connect(code) }, enabled = code.startsWith("SM1.") && !busy)
                }
            }
            if (busy) Busy("연결하는 중…")
            if (error.isNotBlank()) Alert(error, fg = C.Bad, bg = C.BadSoft)
        }
    }
}
