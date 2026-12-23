package com.studymate.student.ui

import android.graphics.Bitmap
import androidx.compose.foundation.background
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.widthIn
import androidx.compose.ui.unit.dp
import androidx.compose.runtime.Composable
import androidx.compose.ui.Modifier
import androidx.compose.ui.graphics.asAndroidBitmap
import androidx.compose.ui.test.captureToImage
import androidx.compose.ui.test.junit4.createComposeRule
import androidx.compose.ui.test.onRoot
import androidx.test.core.app.ApplicationProvider
import com.studymate.core.Exam
import com.studymate.core.LockReason
import com.studymate.core.QuizQuestion
import com.studymate.core.ItemProgress
import com.studymate.core.Modes
import com.studymate.core.Pairing
import com.studymate.core.Protections
import com.studymate.core.QnaAnswer
import com.studymate.core.Question
import com.studymate.core.Schedule
import com.studymate.core.ScheduleItem
import com.studymate.core.Settings
import com.studymate.core.progressKey
import com.studymate.student.Clock
import com.studymate.student.LocalState
import com.studymate.student.Nav
import com.studymate.student.Store
import org.junit.Rule
import org.junit.Test
import org.junit.runner.RunWith
import org.robolectric.RobolectricTestRunner
import org.robolectric.annotation.Config
import org.robolectric.annotation.GraphicsMode
import java.io.File
import java.time.LocalDate
import java.time.LocalTime

/**
 * 화면 그림 테스트: 기기 없이 화면을 PNG 로 그려 본다 (눈으로 확인용, 값 비교는 안 함).
 * 실행: ./gradlew :app:testDebugUnitTest --tests '*ShotTest*'  (그림은 app/build/shots 폴더에)
 * SHOTS_DIR 환경 변수로 저장 위치를 바꿀 수 있다.
 */
@RunWith(RobolectricTestRunner::class)
@GraphicsMode(GraphicsMode.Mode.NATIVE)
@Config(sdk = [35], qualifiers = "ko-rKR-w1280dp-h800dp-land-mdpi")
class ShotTest {
    @get:Rule val rule = createComposeRule()

    // 화면 중 몇 개는 Store 와 「오늘」을 직접 읽어서, 실제 오늘 날짜로 만든다
    private val day: LocalDate = Clock.today()
    private val dk = day.toString()
    private fun at(h: Int, m: Int): Long = day.atTime(LocalTime.of(h, m)).atZone(Clock.ZONE).toInstant().toEpochMilli()

    private fun items() = listOf(
        ScheduleItem("a", "13:00", "13:50", "수학 문제집", "수학", "쎈 B단계 120~140번", requirePhoto = true),
        ScheduleItem("b", "13:50", "14:00", "쉬는 시간", kind = "rest"),
        ScheduleItem("c", "14:00", "15:00", "영어 단어", "영어", "Day 12 외우기", requirePhoto = true),
        ScheduleItem("d", "15:00", "16:00", "점심", kind = "meal"),
        ScheduleItem("e", "16:00", "17:30", "국어 비문학", "국어", "지문 3개", requirePhoto = true, criteria = "푼 지문 3개가 다 보이게"),
        ScheduleItem("f", "17:30", "18:00", "한국사 퀴즈", "한국사", kind = "quiz"),
        ScheduleItem("g", "18:00", "19:00", "저녁", kind = "meal"),
        ScheduleItem("h", "19:00", "21:00", "과학 탐구", "통합과학", "개념 정리 4단원", requirePhoto = true),
    )

    private fun state(now: Long, mode: String = Modes.STRONG, locked: Boolean = false) = LocalState(
        pairing = Pairing("demo", "demo", "f".repeat(24), mode = mode),
        deviceId = "tab1",
        setupDone = true,
        settings = Settings(
            studentName = "민준",
            exams = listOf(Exam("x1", "기말고사", day.plusDays(9).toString()), Exam("x2", "영어 듣기 평가", day.plusDays(24).toString())),
            reward = com.studymate.core.RewardGoal(7, "주말에 게임 1시간"),
        ),
        schedules = mapOf(dk to Schedule(dk, items(), note = "오늘은 수학 오답 꼭 다시 보기! 저녁 먹고 영어 단어 시험 볼 거야")),
        states = mapOf("a" to "done", "c" to "awaiting", "e" to "active", "f" to "upcoming", "h" to "upcoming"),
        stateDate = dk,
        progress = mapOf(
            progressKey(dk, "a") to ItemProgress(dk, "a", attempts = 1, photoState = "accepted", lastFeedback = "120~140번까지 다 풀었어요. 잘했어요!"),
            progressKey(dk, "e") to ItemProgress(dk, "e", distractions = 1),
            progressKey(dk, "f") to ItemProgress(
                dk, "f",
                quizState = "pending",
                quizQuestions = listOf(
                    QuizQuestion("q1", "mc", "조선을 세운 사람은 누구인가요?", listOf("왕건", "이성계", "세종", "정도전"), "이성계"),
                    QuizQuestion("q2", "short", "훈민정음을 만든 왕은?", answer = "세종"),
                ),
            ),
        ),
        currentItemId = "e",
        lastSyncOk = now - 60_000,
        protections = Protections(accessibility = true, deviceAdmin = true, overlay = true, notifications = true),
        protectionsKnown = true,
        questions = listOf(
            Question("q1", "이차함수 꼭짓점 구하는 법을 모르겠어요", subject = "수학", createdAt = now - 3_600_000, answers = listOf(QnaAnswer(text = "완전제곱식으로 바꿔 봐요. y=(x-p)²+q 꼴이면 꼭짓점은 (p, q)예요.", at = now - 600_000)), status = "answered"),
            Question("q2", "관계대명사 what 은 언제 써요?", subject = "영어", createdAt = now - 7_200_000),
        ),
        lockReasons = if (locked) listOf(LockReason("missing_photo", "c", "영어 단어", since = now - 900_000)) else emptyList(),
        streakPast = 4,
        streakDate = dk,
    )

    private fun shot(name: String, st: LocalState? = null, dark: Boolean = false, content: @Composable () -> Unit) {
        Store.init(ApplicationProvider.getApplicationContext())
        if (st != null) Store.update { st }
        rule.setContent { StudyTheme { Box(Modifier.fillMaxSize().background(if (dark) C.LockBg else C.Bg)) { content() } } }
        repeat(6) {
            Thread.sleep(150)
            rule.waitForIdle()
        }
        val dir = File(System.getenv("SHOTS_DIR") ?: "build/shots").apply { mkdirs() }
        val bmp = rule.onRoot().captureToImage().asAndroidBitmap()
        File(dir, "$name.png").outputStream().use { bmp.compress(Bitmap.CompressFormat.PNG, 100, it) }
    }

    @Test fun home() {
        val now = at(16, 42)
        shot("home") { HomeScreen(state(now), now, Nav()) }
    }

    @Test @Config(qualifiers = "ko-rKR-w1280dp-h1900dp-mdpi")
    fun homeFull() {
        val now = at(16, 42)
        shot("home-full") { HomeScreen(state(now), now, Nav()) }
    }

    @Test @Config(qualifiers = "w800dp-h1280dp-port-mdpi")
    fun homePortrait() {
        val now = at(16, 42)
        shot("home-portrait") { HomeScreen(state(now, Modes.WEAK), now, Nav()) }
    }

    @Test fun lock() {
        val now = at(16, 42)
        shot("lock", dark = true) { LockScreen(state(now, locked = true), now, Nav()) }
    }

    @Test @Config(qualifiers = "ko-rKR-w360dp-h740dp-port-mdpi")
    fun lockPhone() {
        val now = at(16, 42)
        shot("lock-phone", dark = true) { LockScreen(state(now, locked = true), now, Nav()) }
    }

    @Test fun quiz() {
        val now = at(17, 40)
        shot("quiz", state(now)) { QuizScreen("f", Nav()) }
    }

    @Test fun qna() {
        val now = at(16, 42)
        shot("qna", state(now)) { QnaScreen(state(now), Nav()) }
    }

    @Test fun plan() {
        val now = at(16, 42)
        shot("plan", state(now, Modes.WEAK)) { ScheduleScreen(Nav()) }
    }

    @Test fun notes() {
        val w1 = com.studymate.core.Notebook.Wrong(
            "s1_0", dk, "한국사 퀴즈", "한국사",
            QuizQuestion("q1", "mc", "조선을 세운 사람은 누구인가요?", listOf("왕건", "이성계", "세종", "정도전"), "이성계", "1392년 이성계가 조선을 세웠어요."),
            "왕건", "왕건은 고려를 세웠어요.", 0,
        )
        val w2 = com.studymate.core.Notebook.Wrong(
            "s1_1", dk, "영어 단어", "영어",
            QuizQuestion("q2", "short", "'abandon' 의 뜻은?", answer = "버리다"),
            "포기", "", 0,
        )
        shot("notes") {
            androidx.compose.foundation.layout.Column(
                Modifier.padding(24.dp).widthIn(max = 820.dp),
                verticalArrangement = androidx.compose.foundation.layout.Arrangement.spacedBy(14.dp),
            ) {
                NoteCard(w1, known = false) {}
                NoteCard(w2, known = true) {}
            }
        }
    }

    @Test fun warn() {
        val now = at(16, 42)
        val nav = Nav().apply {
            blocked = "com.google.android.youtube"
            blockedAt = now
        }
        shot("warn") { WarnDialog(state(now), now, nav) }
    }

    @Test fun planWeek() {
        val now = at(16, 42)
        shot("plan-week", state(now, Modes.WEAK)) { ScheduleScreen(Nav(), startWeek = true) }
    }

    /** 좁은 화면에서 글자 칸이 든 창이 끝없이 다시 그려지면 여기서 시간이 다 된다 */
    @Test @Config(qualifiers = "w380dp-h760dp-port-mdpi")
    fun planEditPhone() {
        shot("plan-edit-phone") { ItemEditor(items()[0], {}, {}, {}) }
    }

    @Test fun admin() {
        val now = at(15, 0)
        shot("admin", state(now)) { AdminScreen(Nav()) }
    }

    @Test fun setup() {
        shot("setup") { SetupScreen(firstTime = true, onDone = {}) }
    }

    @Test fun pair() {
        shot("pair") { PairScreen() }
    }
}
