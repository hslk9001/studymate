package com.studymate.student.ui

import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.text.KeyboardOptions
import androidx.compose.material3.AlertDialog
import androidx.compose.material3.OutlinedTextField
import androidx.compose.material3.Text
import androidx.compose.material3.TextButton
import androidx.compose.runtime.Composable
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.setValue
import androidx.compose.ui.Modifier
import androidx.compose.ui.text.input.KeyboardType
import androidx.compose.ui.text.input.PasswordVisualTransformation
import androidx.compose.ui.unit.sp
import com.studymate.student.Clock
import com.studymate.student.Flows

@Composable
fun PinDialog(
    title: String,
    desc: String,
    onDismiss: () -> Unit,
    check: (String) -> Flows.PinResult,
    onOk: () -> Unit,
) {
    var pin by remember { mutableStateOf("") }
    var msg by remember { mutableStateOf("") }
    AlertDialog(
        onDismissRequest = onDismiss,
        title = { Text(title) },
        text = {
            Column {
                Text(desc, fontSize = 15.sp)
                Gap()
                OutlinedTextField(
                    value = pin,
                    onValueChange = { v -> pin = v.filter { it.isDigit() }.take(8) },
                    label = { Text("보호자 PIN") },
                    singleLine = true,
                    visualTransformation = PasswordVisualTransformation(),
                    keyboardOptions = KeyboardOptions(keyboardType = KeyboardType.NumberPassword),
                    modifier = Modifier.fillMaxWidth(),
                )
                if (msg.isNotBlank()) {
                    Gap(8)
                    Text(msg, color = C.Bad, fontSize = 14.sp)
                }
            }
        },
        confirmButton = {
            TextButton(
                onClick = {
                    when (val r = check(pin)) {
                        Flows.PinResult.Ok -> onOk()
                        is Flows.PinResult.Wrong -> {
                            msg = "PIN이 틀렸어요 (${r.left}번 남음)"
                            pin = ""
                        }
                        is Flows.PinResult.Blocked -> msg = "너무 많이 틀렸어요. ${Clock.hhmm(r.untilMs)} 이후에 다시 해 주세요."
                        is Flows.PinResult.Error -> msg = r.message
                    }
                },
                enabled = pin.length >= 4,
            ) { Text("확인") }
        },
        dismissButton = { TextButton(onDismiss) { Text("취소") } },
    )
}
