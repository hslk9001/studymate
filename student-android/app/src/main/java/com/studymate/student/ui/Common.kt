package com.studymate.student.ui

import androidx.compose.foundation.background
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.ColumnScope
import androidx.compose.foundation.layout.PaddingValues
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.Spacer
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.height
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.material3.Button
import androidx.compose.material3.ButtonDefaults
import androidx.compose.material3.Card
import androidx.compose.material3.CardDefaults
import androidx.compose.material3.CircularProgressIndicator
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.OutlinedButton
import androidx.compose.material3.Text
import androidx.compose.material3.lightColorScheme
import androidx.compose.runtime.Composable
import androidx.compose.runtime.State
import androidx.compose.runtime.produceState
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clip
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.sp
import com.studymate.student.Clock
import kotlinx.coroutines.delay

object C {
    val Primary = Color(0xFF4F46E5)
    val PrimarySoft = Color(0xFFEEF0FF)
    val Ok = Color(0xFF16A34A)
    val OkSoft = Color(0xFFE7F7EC)
    val Warn = Color(0xFFD97706)
    val WarnSoft = Color(0xFFFFF4E0)
    val Bad = Color(0xFFDC2626)
    val BadSoft = Color(0xFFFDECEC)
    val Muted = Color(0xFF6B7280)
    val Bg = Color(0xFFF6F7FB)
    val LockBg = Color(0xFF151A2D)
    val LockCard = Color(0xFF222A45)
}

@Composable
fun StudyTheme(content: @Composable () -> Unit) {
    MaterialTheme(
        colorScheme = lightColorScheme(
            primary = C.Primary,
            onPrimary = Color.White,
            primaryContainer = C.PrimarySoft,
            secondary = Color(0xFF0EA5E9),
            background = C.Bg,
            surface = Color.White,
            error = C.Bad,
        ),
        content = content,
    )
}

@Composable
fun rememberNow(periodMs: Long = 1000): State<Long> = produceState(Clock.now()) {
    while (true) {
        delay(periodMs)
        value = Clock.now()
    }
}

@Composable
fun Section(
    modifier: Modifier = Modifier,
    title: String? = null,
    container: Color = Color.White,
    content: @Composable ColumnScope.() -> Unit,
) {
    Card(
        modifier = modifier.fillMaxWidth(),
        shape = RoundedCornerShape(20.dp),
        colors = CardDefaults.cardColors(containerColor = container),
        elevation = CardDefaults.cardElevation(defaultElevation = 1.dp),
    ) {
        Column(Modifier.padding(20.dp), verticalArrangement = Arrangement.spacedBy(10.dp)) {
            if (title != null) Text(title, fontSize = 18.sp, fontWeight = FontWeight.Bold)
            content()
        }
    }
}

@Composable
fun Pill(text: String, fg: Color, bg: Color, modifier: Modifier = Modifier) {
    Box(
        modifier
            .clip(RoundedCornerShape(50))
            .background(bg)
            .padding(horizontal = 10.dp, vertical = 4.dp),
    ) {
        Text(text, color = fg, fontSize = 13.sp, fontWeight = FontWeight.SemiBold)
    }
}

/** 일정 상태 → 라벨/색 (types.ts 의 ItemState 와 같은 값) */
fun stateLabel(state: String): Triple<String, Color, Color> = when (state) {
    "upcoming" -> Triple("예정", C.Muted, Color(0xFFF1F2F6))
    "active" -> Triple("진행 중", C.Primary, C.PrimarySoft)
    "awaiting" -> Triple("인증 필요", C.Warn, C.WarnSoft)
    "quiz" -> Triple("퀴즈 남음", C.Warn, C.WarnSoft)
    "done" -> Triple("완료", C.Ok, C.OkSoft)
    "missed" -> Triple("놓침", C.Bad, C.BadSoft)
    "rejected" -> Triple("반려됨", C.Bad, C.BadSoft)
    "escalated" -> Triple("형 확인 중", C.Warn, C.WarnSoft)
    "exempt" -> Triple("면제", C.Muted, Color(0xFFF1F2F6))
    "free" -> Triple("끝", C.Muted, Color(0xFFF1F2F6))
    else -> Triple(state.ifBlank { "-" }, C.Muted, Color(0xFFF1F2F6))
}

@Composable
fun StatePill(state: String) {
    val (t, fg, bg) = stateLabel(state)
    Pill(t, fg, bg)
}

fun kindEmoji(kind: String) = when (kind) {
    "study" -> "📘"
    "rest" -> "☕"
    "meal" -> "🍚"
    "sleep" -> "😴"
    "sick" -> "🤒"
    "quiz" -> "🧠"
    else -> "📌"
}

@Composable
fun BigButton(text: String, onClick: () -> Unit, modifier: Modifier = Modifier, enabled: Boolean = true, color: Color = C.Primary) {
    Button(
        onClick = onClick,
        enabled = enabled,
        modifier = modifier.height(56.dp),
        shape = RoundedCornerShape(16.dp),
        colors = ButtonDefaults.buttonColors(containerColor = color),
        contentPadding = PaddingValues(horizontal = 24.dp),
    ) { Text(text, fontSize = 18.sp, fontWeight = FontWeight.Bold) }
}

@Composable
fun SoftButton(text: String, onClick: () -> Unit, modifier: Modifier = Modifier, enabled: Boolean = true) {
    OutlinedButton(
        onClick = onClick,
        enabled = enabled,
        modifier = modifier.height(52.dp),
        shape = RoundedCornerShape(16.dp),
        contentPadding = PaddingValues(horizontal = 20.dp),
    ) { Text(text, fontSize = 16.sp) }
}

@Composable
fun Busy(text: String) {
    Row(verticalAlignment = Alignment.CenterVertically) {
        CircularProgressIndicator(Modifier.size(28.dp), strokeWidth = 3.dp)
        Spacer(Modifier.size(14.dp))
        Text(text, fontSize = 17.sp)
    }
}

@Composable
fun Alert(text: String, modifier: Modifier = Modifier, fg: Color = C.Warn, bg: Color = C.WarnSoft) {
    Box(
        modifier
            .fillMaxWidth()
            .clip(RoundedCornerShape(14.dp))
            .background(bg)
            .padding(14.dp),
    ) { Text(text, color = fg, fontSize = 15.sp) }
}

@Composable
fun Gap(h: Int = 12) = Spacer(Modifier.height(h.dp))
