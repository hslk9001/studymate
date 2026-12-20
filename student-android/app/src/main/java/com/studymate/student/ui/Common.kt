package com.studymate.student.ui

import androidx.compose.foundation.BorderStroke
import androidx.compose.foundation.background
import androidx.compose.foundation.border
import androidx.compose.foundation.clickable
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.ColumnScope
import androidx.compose.foundation.layout.PaddingValues
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.Spacer
import androidx.compose.foundation.layout.fillMaxHeight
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
import androidx.compose.material3.Typography
import androidx.compose.material3.lightColorScheme
import androidx.compose.runtime.Composable
import androidx.compose.runtime.State
import androidx.compose.runtime.produceState
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clip
import androidx.compose.ui.graphics.Brush
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.unit.Dp
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.sp
import com.studymate.student.Clock
import kotlinx.coroutines.delay

/** 색: 학생 웹앱(student.css)과 같은 초록 계열. 매니저 웹앱의 글자·선 색과도 맞춘다 */
object C {
    val Primary = Color(0xFF059669)
    val PrimaryDeep = Color(0xFF047857)
    val PrimarySoft = Color(0xFFE6F7F0)
    val Sky = Color(0xFF0284C7)
    val SkySoft = Color(0xFFE0F2FE)
    val Violet = Color(0xFF7C3AED)
    val VioletSoft = Color(0xFFF1EDFF)
    val Ok = Color(0xFF15803D)
    val OkSoft = Color(0xFFE7F6EC)
    val Warn = Color(0xFFB45309)
    val WarnSoft = Color(0xFFFFF5E1)
    val Bad = Color(0xFFDC2626)
    val BadSoft = Color(0xFFFDECEB)
    val Fire = Color(0xFFC2410C)
    val FireSoft = Color(0xFFFFF1E6)
    val Text = Color(0xFF0F172A)
    val Text2 = Color(0xFF334155)
    val Muted = Color(0xFF64748B)
    val Line = Color(0xFFE5E8EF)
    val Bg = Color(0xFFF3F5F9)
    val Surface2 = Color(0xFFF6F7FB)
    val Surface3 = Color(0xFFEEF1F6)
    val LockBg = Color(0xFF151A2D)
    val LockCard = Color(0xFF222A45)
    val LockLine = Color(0xFF2F3A5E)
    /** 진행 막대·강조에 쓰는 초록→하늘 그라데이션 (웹의 .progress 와 같음) */
    val Brand: Brush get() = Brush.horizontalGradient(listOf(Color(0xFF10B981), Color(0xFF0EA5E9)))
}

private val Type = Typography().let { t ->
    t.copy(
        headlineLarge = t.headlineLarge.copy(fontWeight = FontWeight.ExtraBold, letterSpacing = (-0.5).sp),
        headlineMedium = t.headlineMedium.copy(fontWeight = FontWeight.ExtraBold, letterSpacing = (-0.4).sp),
        headlineSmall = t.headlineSmall.copy(fontWeight = FontWeight.Bold, letterSpacing = (-0.3).sp),
        titleLarge = t.titleLarge.copy(fontWeight = FontWeight.Bold, letterSpacing = (-0.2).sp),
    )
}

@Composable
fun StudyTheme(content: @Composable () -> Unit) {
    MaterialTheme(
        colorScheme = lightColorScheme(
            primary = C.Primary,
            onPrimary = Color.White,
            primaryContainer = C.PrimarySoft,
            onPrimaryContainer = C.PrimaryDeep,
            secondary = C.Sky,
            // FilterChip 의 선택 색 (하루·일주일 같은 고르기 칩)
            secondaryContainer = C.PrimarySoft,
            onSecondaryContainer = C.PrimaryDeep,
            background = C.Bg,
            onBackground = C.Text,
            surface = Color.White,
            onSurface = C.Text,
            surfaceVariant = C.Surface2,
            onSurfaceVariant = C.Muted,
            surfaceContainer = Color.White,
            surfaceContainerHigh = Color.White,
            surfaceContainerHighest = C.Surface3,
            // 입력칸 테두리는 조금 진하게 (흰 바탕에서도 칸이 보이게), 구분선은 옅게
            outline = Color(0xFFCBD2DC),
            outlineVariant = C.Line,
            error = C.Bad,
        ),
        typography = Type,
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

/** 카드: 그림자 대신 옅은 테두리 (웹 카드와 같은 모양). brush 를 주면 배경을 그라데이션으로 */
@Composable
fun Section(
    modifier: Modifier = Modifier,
    title: String? = null,
    container: Color = Color.White,
    border: Color = C.Line,
    brush: Brush? = null,
    content: @Composable ColumnScope.() -> Unit,
) {
    Card(
        modifier = modifier.fillMaxWidth(),
        shape = RoundedCornerShape(22.dp),
        colors = CardDefaults.cardColors(containerColor = container, contentColor = C.Text),
        elevation = CardDefaults.cardElevation(defaultElevation = 0.dp),
        border = BorderStroke(1.dp, border),
    ) {
        Column(
            (if (brush != null) Modifier.background(brush) else Modifier).fillMaxWidth().padding(20.dp),
            verticalArrangement = Arrangement.spacedBy(10.dp),
        ) {
            if (title != null) Text(title, fontSize = 18.sp, fontWeight = FontWeight.Bold, letterSpacing = (-0.2).sp)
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
    "upcoming" -> Triple("예정", C.Muted, C.Surface3)
    "active" -> Triple("● 진행 중", Color.White, C.Primary)
    "awaiting" -> Triple("인증 필요", C.Warn, C.WarnSoft)
    "quiz" -> Triple("퀴즈 남음", C.Warn, C.WarnSoft)
    "done" -> Triple("✓ 완료", C.Ok, C.OkSoft)
    "missed" -> Triple("놓침", C.Bad, C.BadSoft)
    "rejected" -> Triple("반려됨", C.Bad, C.BadSoft)
    "escalated" -> Triple("형 확인 중", C.Warn, C.WarnSoft)
    "exempt" -> Triple("면제", C.Muted, C.Surface3)
    "free" -> Triple("끝", C.Muted, C.Surface3)
    else -> Triple(state.ifBlank { "-" }, C.Muted, C.Surface3)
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

/** 일정 종류마다 아이콘 뒤 동그라미 색 */
fun kindTint(kind: String): Color = when (kind) {
    "study" -> C.PrimarySoft
    "quiz" -> C.VioletSoft
    "rest" -> C.SkySoft
    "meal" -> C.WarnSoft
    "sleep" -> Color(0xFFEEF0FF)
    "sick" -> C.BadSoft
    else -> C.Surface3
}

@Composable
fun BigButton(text: String, onClick: () -> Unit, modifier: Modifier = Modifier, enabled: Boolean = true, color: Color = C.Primary) {
    Button(
        onClick = onClick,
        enabled = enabled,
        modifier = modifier.height(56.dp),
        shape = RoundedCornerShape(16.dp),
        colors = ButtonDefaults.buttonColors(containerColor = color, disabledContainerColor = C.Surface3, disabledContentColor = C.Muted),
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
        border = BorderStroke(1.dp, if (enabled) Color(0xFFD5DAE3) else C.Line),
        colors = ButtonDefaults.outlinedButtonColors(containerColor = Color.White, contentColor = C.Text, disabledContentColor = C.Muted),
        contentPadding = PaddingValues(horizontal = 20.dp),
    ) { Text(text, fontSize = 16.sp, fontWeight = FontWeight.SemiBold) }
}

/** 둥근 진행 막대 (0~1). 기본은 초록→하늘 그라데이션 */
@Composable
fun ProgressBar(fraction: Float, modifier: Modifier = Modifier, height: Dp = 10.dp, fill: Brush = C.Brand, track: Color = C.Surface3) {
    val f = fraction.coerceIn(0f, 1f)
    Box(
        modifier
            .fillMaxWidth()
            .height(height)
            .clip(RoundedCornerShape(50))
            .background(track),
    ) {
        if (f > 0f) {
            Box(
                Modifier
                    .fillMaxWidth(f)
                    .fillMaxHeight()
                    .clip(RoundedCornerShape(50))
                    .background(fill),
            )
        }
    }
}

/** 첫 화면의 큰 바로가기 칸 */
@Composable
fun Tile(
    emoji: String,
    title: String,
    onClick: () -> Unit,
    modifier: Modifier = Modifier,
    sub: String = "",
    badge: String = "",
) {
    val shape = RoundedCornerShape(20.dp)
    val hot = badge.isNotBlank()
    Column(
        modifier
            .clip(shape)
            .background(if (hot) C.OkSoft else Color.White)
            .border(1.dp, if (hot) C.Ok.copy(alpha = 0.35f) else C.Line, shape)
            .clickable(onClick = onClick)
            .padding(horizontal = 18.dp, vertical = 16.dp),
        verticalArrangement = Arrangement.spacedBy(2.dp),
    ) {
        Row(verticalAlignment = Alignment.CenterVertically) {
            Text(emoji, fontSize = 28.sp)
            Spacer(Modifier.weight(1f))
            if (hot) Pill(badge, Color.White, C.Ok)
        }
        Spacer(Modifier.height(6.dp))
        Text(title, fontSize = 17.sp, fontWeight = FontWeight.Bold, color = C.Text, maxLines = 1)
        if (sub.isNotBlank()) Text(sub, fontSize = 13.sp, color = C.Muted, maxLines = 1)
    }
}

/** 남은 시간을 "48분" / "1시간 12분" 으로 */
fun minutesLabel(min: Int): String {
    val m = min.coerceAtLeast(0)
    return when {
        m < 60 -> "${m}분"
        m % 60 == 0 -> "${m / 60}시간"
        else -> "${m / 60}시간 ${m % 60}분"
    }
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
            .clip(RoundedCornerShape(16.dp))
            .background(bg)
            .padding(horizontal = 16.dp, vertical = 14.dp),
    ) { Text(text, color = fg, fontSize = 15.sp) }
}

@Composable
fun Gap(h: Int = 12) = Spacer(Modifier.height(h.dp))
