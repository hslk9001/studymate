package com.studymate.student

import android.content.Intent
import android.content.res.Configuration
import android.os.Build
import android.os.Bundle
import android.util.Log
import androidx.activity.ComponentActivity
import androidx.activity.compose.setContent
import androidx.activity.enableEdgeToEdge
import androidx.compose.foundation.background
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.safeDrawingPadding
import androidx.compose.runtime.Composable
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableLongStateOf
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.setValue
import androidx.compose.ui.Modifier
import androidx.lifecycle.compose.collectAsStateWithLifecycle
import com.studymate.core.QuizQuestion
import com.studymate.student.ui.AdminScreen
import com.studymate.student.ui.C
import com.studymate.student.ui.CaptureScreen
import com.studymate.student.ui.HomeScreen
import com.studymate.student.ui.LockScreen
import com.studymate.student.ui.PairScreen
import com.studymate.student.ui.PaperScreen
import com.studymate.student.ui.QnaScreen
import com.studymate.student.ui.QuizScreen
import com.studymate.student.ui.NotebookScreen
import com.studymate.student.ui.ScheduleScreen
import com.studymate.student.ui.SetupScreen
import com.studymate.student.ui.StudyTheme
import com.studymate.student.ui.WarnDialog
import com.studymate.student.ui.rememberNow

sealed interface Screen {
    data object Home : Screen
    data class Capture(val itemId: String) : Screen
    data class Quiz(val itemId: String) : Screen
    data class Paper(val date: String = "", val back: Screen = Home) : Screen
    data class Plan(val date: String = "", val week: Boolean = false) : Screen
    data object Setup : Screen
    data object Admin : Screen
    data object Qna : Screen
    data object Notes : Screen
}

/** 화면 이동 상태 (간단해서 내비게이션 라이브러리 없이) */
class Nav {
    var screen by mutableStateOf<Screen>(Screen.Home)
    var blocked by mutableStateOf("")
    var blockedAt by mutableLongStateOf(0L)
    var focusItem by mutableStateOf("")

    /** 쓰다 만 글: 뒤로 갔다 와도 남아 있게 */
    var qnaDraft by mutableStateOf("")
    var quizDraft: Pair<List<QuizQuestion>, List<String>>? = null

    fun home() {
        screen = Screen.Home
    }
}

class MainActivity : ComponentActivity() {
    companion object {
        const val EXTRA_BLOCKED = "blocked"
        const val EXTRA_OPEN = "open"

        /** 우리 화면이 다른 앱과 나란히(분할 화면·작은 창) 떠 있다 */
        @Volatile var split = false
    }

    val nav = Nav()

    override fun onCreate(savedInstanceState: Bundle?) {
        super.onCreate(savedInstanceState)
        enableEdgeToEdge()
        Protect.applyOwnerPolicies(this)
        handle(intent)
        setContent {
            StudyTheme { AppRoot(this, nav) }
        }
    }

    override fun onNewIntent(intent: Intent) {
        super.onNewIntent(intent)
        handle(intent)
    }

    override fun onStart() {
        super.onStart()
        split = isInMultiWindowMode
    }

    override fun onMultiWindowModeChanged(isInMultiWindowMode: Boolean, newConfig: Configuration) {
        super.onMultiWindowModeChanged(isInMultiWindowMode, newConfig)
        split = isInMultiWindowMode
    }

    override fun onResume() {
        super.onResume()
        if (Store.current.pairing != null) {
            GuardService.start(this)
            Sync.kick(this)
        }
    }

    /** 보호자가 관리자 메뉴를 열어 둔 채 나가도 학생이 이어서 쓰지 못하게 */
    override fun onStop() {
        super.onStop()
        split = false
        if (nav.screen == Screen.Admin) nav.home()
    }

    private fun handle(i: Intent?) {
        i ?: return
        i.getStringExtra(EXTRA_BLOCKED)?.let {
            nav.blocked = it
            nav.blockedAt = Clock.now()
            if (nav.screen == Screen.Admin || nav.screen == Screen.Setup) nav.home()
        }
        i.getStringExtra(EXTRA_OPEN)?.let { if (it.startsWith("item:")) nav.focusItem = it.removePrefix("item:") }
    }

    /** 잠긴 동안 다른 앱의 떠다니는 창을 숨기고, 기기 소유자(강력 잠금) 모드면 화면 고정(lock task) 으로 홈/최근 앱 버튼도 막는다. */
    fun updateLockTask(locked: Boolean) {
        if (Build.VERSION.SDK_INT >= 31) window.setHideOverlayWindows(locked)
        if (!Protect.isDeviceOwner(this)) return
        try {
            val inTask = Protect.inLockTask(this)
            if (locked && !inTask) startLockTask() else if (!locked && inTask) stopLockTask()
        } catch (e: Exception) {
            Log.w("StudyMate", "lock task: ${e.message}")
        }
    }
}

@Composable
private fun AppRoot(act: MainActivity, nav: Nav) {
    val st by Store.state.collectAsStateWithLifecycle()
    val now by rememberNow()
    val locked = Policy.locked(st, now) && st.setupDone
    LaunchedEffect(locked) { act.updateLockTask(locked) }
    Box(
        Modifier
            .fillMaxSize()
            .background(if (locked) C.LockBg else C.Bg)
            .safeDrawingPadding(),
    ) {
        val screen = nav.screen
        when {
            st.pairing == null -> PairScreen()
            !st.setupDone || screen == Screen.Setup -> SetupScreen(
                firstTime = !st.setupDone,
                onDone = {
                    Store.update { it.copy(setupDone = true) }
                    Sync.kick(act)
                    nav.home()
                },
            )
            locked && screen !is Screen.Capture && screen !is Screen.Quiz -> LockScreen(st, now, nav)
            else -> when (screen) {
                is Screen.Capture -> CaptureScreen(screen.itemId, nav)
                is Screen.Quiz -> QuizScreen(screen.itemId, nav)
                is Screen.Paper -> PaperScreen(nav, screen.date, screen.back)
                is Screen.Plan -> ScheduleScreen(nav, screen.date, screen.week)
                Screen.Admin -> AdminScreen(nav)
                Screen.Qna -> QnaScreen(st, nav)
                Screen.Notes -> NotebookScreen(st, nav)
                else -> HomeScreen(st, now, nav)
            }
        }
        // 집중 시간에 오락 앱을 열려다 되돌아왔을 때의 경고 (잠기면 잠금 화면이 대신 뜬다)
        if (st.pairing != null && st.setupDone && !locked) WarnDialog(st, now, nav)
    }
}
