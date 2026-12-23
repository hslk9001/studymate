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
import androidx.compose.ui.graphics.SolidColor
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.unit.Dp
import com.studymate.core.Subjects
import com.studymate.core.ScheduleItem
import androidx.compose.foundation.layout.width
import androidx.compose.ui.graphics.vector.ImageVector
import androidx.compose.ui.geometry.Size
import androidx.compose.ui.draw.drawBehind
import androidx.compose.ui.platform.LocalConfiguration
import androidx.compose.ui.platform.LocalDensity
import androidx.compose.ui.text.style.LineBreak
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.sp
import com.studymate.student.Clock
import kotlinx.coroutines.delay

/**
 * 색: 매니저·학생 웹과 같은 디자인. 흰 바탕 + 거의 검은 글자·알약 버튼 + 차분한 보라 한 가지 강조색.
 * 과목은 웹의 .sub-* 와 같은 색 막대로 구분한다.
 */
object C {
    val Primary = Color(0xFF6863B8)
    val PrimaryDeep = Color(0xFF57529F)
    val PrimarySoft = Color(0xFFEEEEFB)
    /** 검은 알약 버튼·선택된 칸 */
    val Ink = Color(0xFF18181B)
    /** 어두운 공지 카드 (오늘 메모) */
    val Notice = Color(0xFF323236)
    val OnNotice = Color(0xFFF4F4F6)
    val Sky = Color(0xFF4F7FD0)
    val SkySoft = Color(0xFFEDF2FB)
    val Violet = Primary
    val VioletSoft = PrimarySoft
    val Ok = Color(0xFF277A4A)
    val OkSoft = Color(0xFFEAF6EF)
    val Warn = Color(0xFFA35A12)
    val WarnSoft = Color(0xFFFDF3E6)
    val Bad = Color(0xFFCD2F34)
    val BadInk = Color(0xFFB42318)
    val BadSoft = Color(0xFFFDEEEE)
    /** 연속 기록 (예전 주황) → 이제는 차분한 회색 바탕 + 검은 글자 */
    val Fire = Color(0xFF111114)
    val FireSoft = Color(0xFFF6F6F9)
    val Text = Color(0xFF111114)
    val Text2 = Color(0xFF3A3A42)
    val Muted = Color(0xFF686872)
    val Line = Color(0xFFEBEBF0)
    val LineStrong = Color(0xFFD9D9E0)
    val Bg = Color.White
    val Surface2 = Color(0xFFF6F6F9)
    val Surface3 = Color(0xFFECECF1)
    val LockBg = Color(0xFF111114)
    val LockCard = Color(0xFF1F1F24)
    val LockLine = Color(0xFF2E2E36)
    val LockMuted = Color(0xFFA1A1AA)
    val LockOk = Color(0xFF8FD3A8)
    /** 과목 색 막대 (웹 --sub-*) */
    val SubKor = Color(0xFFF0C24B)
    val SubMath = Color(0xFF6CC795)
    val SubEng = Color(0xFF7BA7E8)
    val SubSci = Color(0xFF9B8AE6)
    val SubHis = Color(0xFFF0A06B)
    val SubEtc = Color(0xFF8B8B95)
    /** 진행 막대 (그라데이션 없이 보라 한 색) */
    val Brand: Brush get() = SolidColor(Primary)
}

// 한국어를 낱말 중간에서 줄바꿈하지 않게 (「있 / 어요」). 예전 안드로이드에서는 그냥 무시된다
private val Phrase = LineBreak.Paragraph.copy(wordBreak = LineBreak.WordBreak.Phrase)

private val Type = Typography().let { t ->
    t.copy(
        bodyLarge = t.bodyLarge.copy(lineBreak = Phrase),
        bodyMedium = t.bodyMedium.copy(lineBreak = Phrase),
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
            secondaryContainer = C.Ink,
            onSecondaryContainer = Color.White,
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
            outline = C.LineStrong,
            outlineVariant = C.Line,
            error = C.Bad,
        ),
        typography = Type,
        content = content,
    )
}

/** 시각처럼 줄이 바뀌면 안 되는 글의 칸 너비. 태블릿 글자 크기를 키우면 같이 넓어진다 */
@Composable
fun textWidth(width: Dp): Dp = width * LocalDensity.current.fontScale

/** 폰처럼 좁은 화면: 글 옆의 단추를 글 아래로 내린다 (옆에 두면 글이 한 글자씩 꺾인다) */
@Composable
fun narrow(): Boolean = LocalConfiguration.current.screenWidthDp < 480

@Composable
fun rememberNow(periodMs: Long = 1000): State<Long> = produceState(Clock.now()) {
    while (true) {
        delay(periodMs)
        value = Clock.now()
    }
}

/**
 * 카드: 그림자 없이 1dp 옅은 테두리 (웹 .card).
 * topBar 를 주면 위쪽에 4dp 색 줄 (웹의 「Today」 카드·확인할 것 카드처럼).
 */
@Composable
fun Section(
    modifier: Modifier = Modifier,
    title: String? = null,
    container: Color = Color.White,
    border: Color = C.Line,
    brush: Brush? = null,
    topBar: Color? = null,
    content: @Composable ColumnScope.() -> Unit,
) {
    Card(
        modifier = modifier.fillMaxWidth(),
        shape = RoundedCornerShape(16.dp),
        colors = CardDefaults.cardColors(containerColor = container, contentColor = C.Text),
        elevation = CardDefaults.cardElevation(defaultElevation = 0.dp),
        border = BorderStroke(1.dp, border),
    ) {
        Column(
            (if (brush != null) Modifier.background(brush) else Modifier)
                .then(if (topBar != null) Modifier.drawBehind { drawRect(topBar, size = Size(size.width, 4.dp.toPx())) } else Modifier)
                .fillMaxWidth()
                .padding(start = 22.dp, end = 22.dp, top = if (topBar != null) 24.dp else 20.dp, bottom = 20.dp),
            verticalArrangement = Arrangement.spacedBy(10.dp),
        ) {
            if (title != null) Text(title, fontSize = 18.sp, fontWeight = FontWeight.ExtraBold, letterSpacing = (-0.3).sp)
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

/** 회색 알약 + 앞에 작은 색 점 (웹 .chip.ok/.warn/.bad) */
@Composable
fun DotPill(text: String, dot: Color?, modifier: Modifier = Modifier, fg: Color = C.Text2) {
    Row(
        modifier
            .clip(RoundedCornerShape(50))
            .background(C.Surface2)
            .border(1.dp, C.Line, RoundedCornerShape(50))
            .padding(horizontal = 10.dp, vertical = 4.dp),
        verticalAlignment = Alignment.CenterVertically,
    ) {
        if (dot != null) {
            Box(Modifier.size(6.dp).clip(RoundedCornerShape(50)).background(dot))
            Spacer(Modifier.width(6.dp))
        }
        Text(text, color = fg, fontSize = 13.sp, fontWeight = FontWeight.Bold)
    }
}

/** 일정 상태 → 라벨 + 점 색 (types.ts 의 ItemState 와 같은 값). null 이면 점 없음 */
fun stateLabel(state: String): Pair<String, Color?> = when (state) {
    "upcoming" -> "예정" to null
    "active" -> "진행 중" to C.Primary
    "awaiting" -> "인증 필요" to C.Warn
    "quiz" -> "퀴즈 남음" to C.Warn
    "done" -> "완료" to C.Ok
    "missed" -> "놓침" to C.Bad
    "rejected" -> "반려됨" to C.Bad
    "escalated" -> "선생님 확인 중" to C.Warn
    "exempt" -> "면제" to null
    "free" -> "끝" to null
    else -> state.ifBlank { "-" } to null
}

/** 진행 중은 보라로 채운 알약, 나머지는 회색 알약 + 점 */
@Composable
fun StatePill(state: String) {
    val (t, dot) = stateLabel(state)
    if (state == "active") Pill(t, Color.White, C.Primary) else DotPill(t, dot, fg = if (dot == null) C.Muted else C.Text2)
}

/** 일정 옆 작은 글자 표시 (「인증」「퀴즈」「사진」, 웹 .mini-tag) */
@Composable
fun MiniTag(text: String, fg: Color = C.Text2, bg: Color = C.Surface2) {
    Box(
        Modifier
            .clip(RoundedCornerShape(6.dp))
            .background(bg)
            .padding(horizontal = 7.dp, vertical = 1.dp),
    ) { Text(text, color = fg, fontSize = 12.sp, fontWeight = FontWeight.ExtraBold) }
}

/** 과목 색 (웹 subClass): 공부·퀴즈는 과목마다, 쉬는 일정은 옅은 회색 */
fun subjectColor(item: ScheduleItem): Color =
    if (item.kind != "study" && item.kind != "quiz") C.LineStrong
    else when (Subjects.group(item)) {
        Subjects.Group.MATH -> C.SubMath
        Subjects.Group.KOREAN -> C.SubKor
        Subjects.Group.ENGLISH -> C.SubEng
        Subjects.Group.INQUIRY -> C.SubSci
        Subjects.Group.HISTORY -> C.SubHis
        Subjects.Group.OTHER -> C.SubEtc
    }

/** 일정 줄 왼쪽의 가는 과목 색 막대 */
@Composable
fun SubjectBar(item: ScheduleItem, modifier: Modifier = Modifier) {
    Box(
        modifier
            .width(3.dp)
            .fillMaxHeight()
            .padding(vertical = 3.dp)
            .clip(RoundedCornerShape(3.dp))
            .background(subjectColor(item)),
    )
}

/** 큰 알약 버튼: 기본은 검정, 지금 할 일(사진 찍기 등)은 color = C.Primary */
@Composable
fun BigButton(text: String, onClick: () -> Unit, modifier: Modifier = Modifier, enabled: Boolean = true, color: Color = C.Ink, content: Color = Color.White) {
    Button(
        onClick = onClick,
        enabled = enabled,
        modifier = modifier.height(56.dp),
        shape = RoundedCornerShape(50),
        colors = ButtonDefaults.buttonColors(containerColor = color, contentColor = content, disabledContainerColor = C.Surface3, disabledContentColor = C.Muted),
        contentPadding = PaddingValues(horizontal = 26.dp),
    ) { Text(text, fontSize = 18.sp, fontWeight = FontWeight.Bold) }
}

/** 테두리만 있는 알약 버튼 */
@Composable
fun SoftButton(text: String, onClick: () -> Unit, modifier: Modifier = Modifier, enabled: Boolean = true) {
    OutlinedButton(
        onClick = onClick,
        enabled = enabled,
        modifier = modifier.height(50.dp),
        shape = RoundedCornerShape(50),
        border = BorderStroke(1.dp, if (enabled) C.LineStrong else C.Line),
        colors = ButtonDefaults.outlinedButtonColors(containerColor = Color.White, contentColor = C.Text, disabledContentColor = C.Muted),
        contentPadding = PaddingValues(horizontal = 20.dp),
    ) { Text(text, fontSize = 16.sp, fontWeight = FontWeight.Bold) }
}

/** 가는 진행 막대 (0~1), 보라 한 색 */
@Composable
fun ProgressBar(fraction: Float, modifier: Modifier = Modifier, height: Dp = 6.dp, fill: Brush = C.Brand, track: Color = C.Surface3) {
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

/** 첫 화면의 큰 바로가기 칸 (선 아이콘 + 이름) */
@Composable
fun Tile(
    icon: ImageVector,
    title: String,
    onClick: () -> Unit,
    modifier: Modifier = Modifier,
    sub: String = "",
    badge: String = "",
) {
    val shape = RoundedCornerShape(16.dp)
    val hot = badge.isNotBlank()
    Column(
        modifier
            .clip(shape)
            .background(Color.White)
            .border(1.dp, if (hot) C.Primary.copy(alpha = 0.45f) else C.Line, shape)
            .drawBehind { if (hot) drawRect(C.Primary, size = Size(size.width, 4.dp.toPx())) }
            .clickable(onClick = onClick)
            .padding(horizontal = 18.dp, vertical = 16.dp),
        verticalArrangement = Arrangement.spacedBy(2.dp),
    ) {
        Row(verticalAlignment = Alignment.CenterVertically) {
            LineIcon(icon, tint = C.Text, size = 26)
            Spacer(Modifier.weight(1f))
            if (hot) Pill(badge, Color.White, C.Primary)
        }
        Spacer(Modifier.height(8.dp))
        Text(title, fontSize = 17.sp, fontWeight = FontWeight.ExtraBold, color = C.Text, maxLines = 1)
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
            .clip(RoundedCornerShape(12.dp))
            .background(bg)
            .padding(horizontal = 16.dp, vertical = 14.dp),
    ) { Text(text, color = fg, fontSize = 15.sp, fontWeight = FontWeight.SemiBold) }
}

@Composable
fun Gap(h: Int = 12) = Spacer(Modifier.height(h.dp))
