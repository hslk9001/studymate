package com.studymate.student.ui

import android.graphics.Bitmap
import android.view.accessibility.AccessibilityManager
import androidx.compose.ui.graphics.asAndroidBitmap
import androidx.compose.ui.test.assertCountEquals
import androidx.compose.ui.test.captureToImage
import androidx.compose.ui.test.isDialog
import androidx.compose.ui.test.junit4.createComposeRule
import androidx.compose.ui.test.onAllNodesWithText
import androidx.compose.ui.test.onNodeWithText
import androidx.compose.ui.test.performClick
import androidx.test.core.app.ApplicationProvider
import com.studymate.student.Flows
import org.junit.Assert.assertEquals
import org.junit.Rule
import org.junit.Test
import org.junit.runner.RunWith
import org.robolectric.RobolectricTestRunner
import org.robolectric.Shadows.shadowOf
import org.robolectric.annotation.Config
import org.robolectric.annotation.GraphicsMode
import java.io.File

/** 보안 키패드: 누른 순서대로 들어가고, 화면을 엿보는 접근성 앱에는 숫자 자리가 안 보인다 */
@RunWith(RobolectricTestRunner::class)
@GraphicsMode(GraphicsMode.Mode.NATIVE)
@Config(sdk = [35], qualifiers = "ko-rKR-w1280dp-h800dp-land-mdpi")
class PinDialogTest {
    @get:Rule val rule = createComposeRule()

    private fun open(talkBack: Boolean, check: suspend (String) -> Flows.PinResult = { Flows.PinResult.Wrong(4) }) {
        val ctx = ApplicationProvider.getApplicationContext<android.app.Application>()
        shadowOf(ctx.getSystemService(AccessibilityManager::class.java)).setTouchExplorationEnabled(talkBack)
        rule.setContent { StudyTheme { PinDialog("보호자 PIN으로 풀기", "30분 동안 잠금과 딴짓 차단이 꺼지고, 지금까지 밀린 인증은 넘어가요.", {}, check, {}) } }
    }

    @Test
    fun typesInOrder() {
        var got = ""
        open(talkBack = true) { got = it; Flows.PinResult.Wrong(4) }
        for (k in "92054") rule.onNodeWithText("$k").performClick()
        rule.onNodeWithText("지우기").performClick()
        for (k in "31") rule.onNodeWithText("$k").performClick()
        rule.onNodeWithText("확인").performClick()
        rule.waitForIdle()
        assertEquals("920531", got)
        rule.onNodeWithText("PIN이 틀렸어요 (4번 남음)").assertExists()
        rule.onNodeWithText("번호를 눌러 주세요").assertExists()
    }

    @Test
    fun digitsHiddenFromOtherAccessibilityApps() {
        open(talkBack = false)
        for (k in 0..9) rule.onAllNodesWithText("$k").assertCountEquals(0)
        shot("pin")
    }

    @Test
    @Config(qualifiers = "ko-rKR-w800dp-h360dp-land-mdpi")
    fun shortScreen() {
        open(talkBack = false)
        rule.onNodeWithText("확인").assertExists()
        shot("pin-short")
    }

    private fun shot(name: String) {
        val dir = File(System.getenv("SHOTS_DIR") ?: "build/shots").apply { mkdirs() }
        val bmp = rule.onNode(isDialog()).captureToImage().asAndroidBitmap()
        File(dir, "$name.png").outputStream().use { bmp.compress(Bitmap.CompressFormat.PNG, 100, it) }
    }
}
