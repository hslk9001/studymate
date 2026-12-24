package com.studymate.student

import android.accessibilityservice.AccessibilityService
import android.app.Application
import android.view.accessibility.AccessibilityEvent
import android.view.accessibility.AccessibilityNodeInfo
import android.view.accessibility.AccessibilityWindowInfo
import com.studymate.core.FirestoreRest
import com.studymate.core.LockReason
import com.studymate.core.ManualLock
import com.studymate.core.Modes
import com.studymate.core.Pairing
import com.studymate.core.Schedule
import com.studymate.core.ScheduleItem
import com.studymate.core.Settings
import com.studymate.core.progressKey
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.delay
import kotlinx.coroutines.launch
import okhttp3.OkHttpClient
import okhttp3.Protocol
import okhttp3.Response
import okhttp3.ResponseBody.Companion.toResponseBody
import org.junit.Assert.assertEquals
import org.junit.Assert.assertNotNull
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Before
import org.junit.BeforeClass
import org.junit.Test
import org.junit.runner.RunWith
import org.robolectric.Robolectric
import org.robolectric.RobolectricTestRunner
import org.robolectric.RuntimeEnvironment
import org.robolectric.Shadows.shadowOf
import org.robolectric.annotation.Config
import org.robolectric.shadows.ShadowLooper
import java.io.IOException
import java.net.InetSocketAddress
import java.net.Proxy
import java.net.ProxySelector
import java.net.SocketAddress
import java.net.URI
import java.util.concurrent.TimeUnit

/** 맨 앞 앱이 아니어도 함께 보이는 딴짓 창(작은 창·분할 화면 옆 칸)을 잡는지. 실행: ./gradlew :app:testDebugUnitTest --tests '*GuardWindowsTest*' */
@RunWith(RobolectricTestRunner::class)
@Config(sdk = [35], application = Application::class)
class GuardWindowsTest {
    companion object {
        @Volatile private var proxyPort = 9

        /** 뒤에서 도는 동기화가 진짜 서버에 닿으면 서버 시각이 시험용 시계를 덮어써서 가끔 실패한다 */
        @BeforeClass @JvmStatic
        fun offline() = ProxySelector.setDefault(object : ProxySelector() {
            override fun select(uri: URI) = listOf(Proxy(Proxy.Type.HTTP, InetSocketAddress("127.0.0.1", proxyPort)))
            override fun connectFailed(uri: URI, sa: SocketAddress, e: IOException) {}
        })
    }

    private val youtube = "com.google.android.youtube"
    private val book = "com.example.book"
    private val whale = "com.naver.whale"
    private lateinit var guard: GuardAccessibilityService
    private lateinit var key: String

    @Before
    fun start() {
        Clock.onServerTime(1_800_000_000_000L) // 2027-01-15 17:00. 이제 시각이 시험용 시계를 따라 흐른다
        Store.init(RuntimeEnvironment.getApplication())
        listOf(youtube, book).forEach { install(it) }
        installBrowser() // 앱이 브라우저 목록을 1분 동안 기억하므로 모든 시험에 깔아 둔다
        val day = Clock.today().toString()
        key = progressKey(day, "a")
        study()
        guard = Robolectric.buildService(GuardAccessibilityService::class.java).create().get()
    }

    /** here = false: 보안 폴더에만 깔린 앱 */
    private fun install(pkg: String, here: Boolean = true) {
        val pm = shadowOf(RuntimeEnvironment.getApplication().packageManager)
        pm.installPackage(android.content.pm.PackageInfo().apply { packageName = pkg })
        if (!here) pm.getInternalMutablePackageInfo(pkg).applicationInfo!!.flags = 0
    }

    private fun installBrowser() {
        val filter = android.content.IntentFilter(android.content.Intent.ACTION_VIEW).apply {
            addCategory(android.content.Intent.CATEGORY_BROWSABLE)
            addCategory(android.content.Intent.CATEGORY_DEFAULT)
            addDataScheme("http")
        }
        val pm = shadowOf(RuntimeEnvironment.getApplication().packageManager)
        val name = android.content.ComponentName(whale, "$whale.Main")
        pm.addActivityIfNotPresent(name)
        pm.addIntentFilterForActivity(name, filter)
    }

    private fun study(kind: String = "study", mode: String = Modes.STRONG, locked: Boolean = false) {
        val day = Clock.today().toString()
        Store.update {
            LocalState(
                pairing = Pairing("demo", "demo", "f".repeat(24), mode = mode), deviceId = "t", setupDone = true,
                settings = Settings(aiAppCheck = false, distractionLockThreshold = 3),
                schedules = mapOf(day to Schedule(day, listOf(ScheduleItem("a", "00:00", "24:00", "수학", "수학", kind = kind)))),
                // 선생님이 잠근 것까지 넣어 둔다: 앞 시험이 부른 동기화가 뒤늦게 돌아도 그대로 잠겨 있게
                command = if (locked) com.studymate.core.Command(manualLock = com.studymate.core.ManualLock(locked = true)) else com.studymate.core.Command(),
                lockReasons = if (locked) listOf(LockReason(type = "manual")) else emptyList(),
            )
        }
    }

    private val closed = mutableListOf<String>()

    private fun window(pkg: String, pip: Boolean = false): AccessibilityWindowInfo {
        val root = AccessibilityNodeInfo().apply { packageName = pkg }
        shadowOf(root).setOnPerformActionListener { action, _ -> (action == AccessibilityNodeInfo.ACTION_DISMISS).also { if (it) closed += pkg } }
        val w = AccessibilityWindowInfo()
        shadowOf(w).apply { setType(AccessibilityWindowInfo.TYPE_APPLICATION); setRoot(root); setPictureInPicture(pip) }
        return w
    }

    private fun show(front: String, vararg all: AccessibilityWindowInfo) {
        shadowOf(guard).setRootInActiveWindow(AccessibilityNodeInfo().apply { packageName = front })
        shadowOf(guard).setWindows(all.toList())
        guard.onAccessibilityEvent(AccessibilityEvent(AccessibilityEvent.TYPE_WINDOWS_CHANGED))
    }

    private fun later(ms: Long) = ShadowLooper.idleMainLooper(ms, TimeUnit.MILLISECONDS)
    private fun count() = Store.current.progress[key]?.distractions ?: 0

    @Test
    fun smallVideoWindowIsClosedAndCountedOnce() {
        val pip = window(youtube, pip = true)
        show(book, window(book), pip)
        assertEquals("앱을 바꾸는 동안 잠깐 겹친 것은 세지 않는다", 0, count())
        later(2_000)
        assertEquals(1, count())
        assertEquals(listOf(youtube), closed)
        assertEquals(youtube, shadowOf(guard).nextStartedActivity?.getStringExtra(MainActivity.EXTRA_BLOCKED))
        repeat(5) { show(book, window(book), pip); later(6_000) }
        assertEquals("안 닫혀도 1분에 한 번만 센다", 1, count())
        later(40_000)
        assertEquals(2, count())
    }

    @Test
    fun appOnlyInSecureFolderIsBlockedUnlessAllowed() {
        val hidden = "com.example.hidden"
        install(hidden, here = false)
        later(1_000)
        show(hidden, window(hidden))
        assertEquals(1, count())
        assertEquals(hidden, shadowOf(guard).nextStartedActivity?.getStringExtra(MainActivity.EXTRA_BLOCKED))
        Store.update { it.copy(progress = emptyMap(), settings = it.settings.copy(allowedApps = listOf(hidden))) }
        later(5_000)
        show(hidden, window(hidden))
        assertEquals(0, count())
        show("com.example.nowhere", window("com.example.nowhere"))
        assertEquals("찾을 수도 없는 앱도 마찬가지", 1, count())
    }

    @Test
    fun windowThatGoesAwayInTimeIsNotCounted() {
        show(book, window(book), window(youtube))
        later(500)
        show(book, window(book))
        later(5_000)
        assertEquals(0, count())
    }

    @Test
    fun splitScreenIsClosedOnlyWhenThereIsOne() {
        val divider = AccessibilityWindowInfo().also { shadowOf(it).setType(AccessibilityWindowInfo.TYPE_SPLIT_SCREEN_DIVIDER) }
        show(book, window(book), window(youtube))
        later(2_000)
        assertEquals(emptyList<Int>(), shadowOf(guard).globalActionsPerformed)
        study()
        show(book, window(book))
        show(book, window(book), window(youtube), divider)
        later(2_000)
        assertEquals(listOf(AccessibilityService.GLOBAL_ACTION_TOGGLE_SPLIT_SCREEN), shadowOf(guard).globalActionsPerformed)
    }

    private fun covers() = org.robolectric.shadow.api.Shadow.extract<org.robolectric.shadows.ShadowWindowManagerImpl>(guard.getSystemService(android.view.WindowManager::class.java)).views.map { it.layoutParams as android.view.WindowManager.LayoutParams }

    /** 앱 고정 중에는 안드로이드가 우리 화면을 안 띄워 준다. 고정을 풀 때까지 덮고, 풀면 되돌린다 */
    @Test
    fun pinnedVideoIsCoveredUntilUnpinned() {
        val am = shadowOf(guard.getSystemService(android.app.ActivityManager::class.java))
        later(1_000)
        am.setLockTaskModeState(android.app.ActivityManager.LOCK_TASK_MODE_PINNED)
        show(book, window(book))
        assertEquals("봐도 되는 앱은 고정해도 그대로 둔다", 0, covers().size)
        show(youtube, window(youtube))
        assertEquals(1, covers().size)
        assertEquals(1, count())
        assertNull(shadowOf(guard).nextStartedActivity)
        study(kind = "rest")
        later(1_100)
        assertEquals("쉬는 시간이 되면 치운다", 0, covers().size)
        study(locked = true)
        show(youtube, window(youtube))
        assertEquals(1, covers().size)
        am.setLockTaskModeState(android.app.ActivityManager.LOCK_TASK_MODE_NONE)
        later(1_100)
        assertEquals(0, covers().size)
        assertNotNull(shadowOf(guard).nextStartedActivity)
    }

    /** 삼성 팝업 화면은 잠금 화면 위에도 남는다. 손잡이만 남기고 덮는다 */
    @Test
    fun popupWindowOverTheLockIsCovered() {
        study(locked = true)
        fun popup(x: Int) = window(youtube).also { shadowOf(it).setBoundsInScreen(android.graphics.Rect(x, 100, x + 400, 700)) }
        show(guard.packageName, window(guard.packageName), popup(50))
        assertEquals(0, covers().size)
        later(2_000)
        covers().single().let { assertEquals(listOf(50, 148, 400, 552), listOf(it.x, it.y, it.width, it.height)) }
        show(guard.packageName, window(guard.packageName), popup(90))
        assertEquals("옮기면 따라간다", 90, covers().single().x)
        show(guard.packageName, window(guard.packageName))
        assertEquals("닫으면 치운다", 0, covers().size)
    }

    @Test
    fun floatingPlayerCountsOnlyWhenItStays() {
        fun floating() = window(youtube).also { shadowOf(it).setType(AccessibilityWindowInfo.TYPE_SYSTEM) }
        show(book, window(book), floating())
        later(5_000)
        show(book, window(book))
        later(20_000)
        assertEquals("알림처럼 떴다 사라진 창은 세지 않는다", 0, count())
        show(book, window(book), floating())
        later(11_000)
        assertEquals(1, count())
        study(locked = true)
        show(book, window(book), floating())
        assertEquals("잠긴 동안에는 세지 않는다", 0, count())
    }

    @Test
    fun videoOnAnotherDisplayIsSeen() {
        shadowOf(guard).setWindowsOnDisplay(2, listOf(window(youtube)))
        show(book, window(book))
        later(2_000)
        assertEquals(1, count())
    }

    @Test
    fun lockedTabletClosesAnySmallWindow() {
        study(locked = true)
        val pip = window(book, pip = true)
        show(guard.packageName, window(guard.packageName), pip)
        later(2_000)
        assertEquals(listOf(book), closed)
        assertNotNull(shadowOf(guard).nextStartedActivity)
        assertEquals(0, count())
    }

    @Test
    fun restTimeAndTutorModeDoNotLook() {
        for ((kind, mode) in listOf("rest" to Modes.STRONG, "study" to Modes.TUTOR)) {
            study(kind, mode)
            show(youtube, window(youtube), window(youtube, pip = true))
            later(5_000)
            assertEquals(0, count())
            assertNull(shadowOf(guard).nextStartedActivity)
        }
    }

    @Test
    fun anotherBrowserIsBlockedLikeChrome() {
        show(whale, window(whale))
        assertEquals(1, count())
        study()
        Store.update { it.copy(settings = it.settings.copy(allowedApps = listOf(whale))) }
        show(whale, window(whale))
        assertEquals("선생님이 허용하면 그대로 둔다", 0, count())
        study()
        Store.update { it.copy(settings = it.settings.copy(distractingApps = listOf(youtube))) }
        show(whale, window(whale))
        assertEquals("크롬을 안 막았으면 다른 브라우저도 안 막는다", 0, count())
    }

    @Test
    fun frontAppIsCountedAtOnce() {
        show(youtube, window(youtube))
        assertEquals(1, count())
    }

    /** 영상으로 저장 공간을 꽉 채워도: 기록을 못 남긴 것 때문에 잠금 화면을 띄우는 일까지 건너뛰면 안 된다 */
    @Test
    fun fullStorageDoesNotStopTheLock() {
        val app = RuntimeEnvironment.getApplication()
        val box = java.io.File(Store.filesDir, "outbox")
        box.deleteRecursively()
        box.writeText("") // 폴더를 못 만드니 파일로 남기는 것은 모두 실패한다
        try {
            Store.update { it.copy(command = it.command.copy(manualLock = ManualLock(locked = true))) }
            kotlinx.coroutines.runBlocking { Sync.tick(app) }
            assertEquals("manual", Store.current.lockReasons.single().type)
            assertEquals("틱이 중간에 멈추면 여기에 파일 오류가 남는다", "인터넷 연결이 안 돼요", Store.current.lastError)
            assertTrue("못 남긴 기록은 메모리에 두었다가 보낸다", Outbox.size() > 0)
        } finally {
            box.delete()
            Outbox.clear()
        }
    }

    /** 서버가 거절한 기록 하나가 뒤에 쌓인 것까지 막지 않는다. 공간이 통째로 막혔을 때는 아무것도 버리지 않는다 */
    @Test
    fun oneRefusedRecordDoesNotBlockTheQueue() {
        val pairing = Store.current.pairing!!
        var closed = true
        val sent = ArrayList<String>()
        val http = OkHttpClient.Builder().addInterceptor { c ->
            val path = c.request().url.encodedPath.substringAfterLast('/')
            val ok = !closed && path != "bad"
            if (ok) sent += path
            Response.Builder().request(c.request()).protocol(Protocol.HTTP_1_1).code(if (ok) 200 else 403).message("").body("{}".toResponseBody()).build()
        }.build()
        // 앞 시험의 틱이 남기는 기록이 섞일 수 있어서 우리가 넣은 것만 센다
        val mine = listOf("bad", "a", "b")
        fun left() = java.io.File(Store.filesDir, "outbox").listFiles { f -> f.name.endsWith(".json") }!!.count { "\"submissions/" in it.readText() }
        Outbox.clear()
        try {
            for (id in mine) Outbox.add(OutboxOp(kind = "fs", path = "submissions/$id", strings = mapOf("data" to "{}"), createdAt = Clock.now()))
            Outbox.flush(pairing, FirestoreRest(pairing, http))
            assertEquals(3, left())
            closed = false
            Outbox.flush(pairing, FirestoreRest(pairing, http))
            assertEquals(listOf("a", "b"), sent.filter { it in mine })
            assertEquals(0, left())
        } finally {
            Outbox.clear()
        }
    }

    /** 붙기만 하고 답이 없는 인터넷(방화벽 앱으로도 만들 수 있다)을 기다리는 동안에도 잠금은 걸려야 한다 */
    @Test
    fun deadNetworkDoesNotDelayTheLock() = kotlinx.coroutines.runBlocking {
        val app = RuntimeEnvironment.getApplication()
        java.net.ServerSocket(0).use { dead ->
            proxyPort = dead.localPort
            val stuck = launch(Dispatchers.IO) { Sync.tick(app) }
            delay(1_000)
            Store.update { it.copy(command = it.command.copy(manualLock = ManualLock(locked = true))) }
            val waiting = launch(Dispatchers.IO) { Sync.tick(app) }
            delay(7_000)
            assertTrue("앞 틱은 아직 기다리는 중", stuck.isActive)
            assertEquals("manual", Store.current.lockReasons.single().type)
            waiting.cancel()
            proxyPort = 9
        }
    }

    /** 설정에는 켜져 있는데 안드로이드가 서비스를 안 돌리면 아무것도 막지 못한다. 켜져 있다고 믿지 않고 알린다 */
    @Test
    fun stoppedAccessibilityServiceIsReported() {
        val app = RuntimeEnvironment.getApplication()
        android.provider.Settings.Secure.putString(app.contentResolver, android.provider.Settings.Secure.ENABLED_ACCESSIBILITY_SERVICES, "${app.packageName}/com.studymate.student.GuardAccessibilityService")
        org.robolectric.util.ReflectionHelpers.callInstanceMethod<Any?>(guard, "onServiceConnected")
        later(120_000)
        assertTrue(Protect.check(app).accessibility)
        guard.onUnbind(null)
        assertTrue("다시 붙기를 잠깐 기다린다", Protect.check(app).accessibility)
        later(61_000)
        assertTrue(Protect.accessibilityStuck(app))
        assertEquals(false, Protect.check(app).accessibility)
        kotlinx.coroutines.runBlocking { Sync.tick(app) } // 앞에서 부른 동기화가 뒤에서 돌다가 아래에서 바꾼 것을 덮어쓰지 않게 먼저 자리를 잡는다
        Outbox.clear()
        Store.update { it.copy(protections = it.protections.copy(accessibility = true), protectionsKnown = true) }
        kotlinx.coroutines.runBlocking { Sync.tick(app) }
        assertEquals(1, java.io.File(Store.filesDir, "outbox").listFiles().orEmpty().count { "멈췄어요" in it.readText() && "tamper" in it.readText() })
    }

    /** 잠겨 있을 때 알림창을 내리면 닫힐 때까지 닫는다. 잠기지 않았으면 두고, 안드로이드가 닫기 동작을 내놓지 않으면(접혀 있으면) 부르지 않는다 */
    @Test
    fun notificationShadeIsClosedOnlyWhileLocked() {
        val close = AccessibilityService.GLOBAL_ACTION_DISMISS_NOTIFICATION_SHADE
        fun closes() = shadowOf(guard).globalActionsPerformed.count { it == close }
        fun open(yes: Boolean) = shadowOf(guard).setSystemActions(if (yes) listOf(AccessibilityNodeInfo.AccessibilityAction(close, "닫기")) else emptyList())
        open(true)
        guard.onSystemActionsChanged()
        assertEquals(0, closes())
        study(locked = true)
        guard.onSystemActionsChanged()
        assertEquals(1, closes())
        later(1_100) // 아직 붙들고 있다
        assertEquals(2, closes())
        open(false)
        later(5_000)
        assertEquals(2, closes())
    }

    /** 서클 투 서치 같은 비서 화면은 잠금 화면 위에 남는다. 안드로이드는 그 창의 종류를 -1(모름)로 알려 준다 */
    @Test
    fun assistantOverTheLockIsClosed() {
        fun backs() = shadowOf(guard).globalActionsPerformed.count { it == AccessibilityService.GLOBAL_ACTION_BACK }
        val google = "com.google.android.googlequicksearchbox"
        val helper = window(google).also { shadowOf(it).apply { setType(-1); setFocused(true) } }
        show(google, window(book), helper)
        assertEquals("공부하면서 물어보는 것은 둔다", 0, backs())
        study(locked = true)
        show(google, window(guard.packageName), helper)
        assertEquals(1, backs())
        later(1_100)
        assertEquals("한 번에 안 닫히면 또 누른다", 2, backs())
        val keyguard = shadowOf(guard.getSystemService(android.app.KeyguardManager::class.java))
        keyguard.setKeyguardLocked(true)
        later(3_000)
        assertEquals("태블릿 비밀번호를 넣는 화면은 닫지 않는다", 2, backs())
        keyguard.setKeyguardLocked(false)
        show(guard.packageName, window(guard.packageName).also { shadowOf(it).setFocused(true) })
        later(5_000)
        assertEquals("우리 화면은 뒤로 보내지 않는다", 2, backs())
    }

    /** 「와이파이 연결」로 연 설정 앱에서 지킴이를 끄는 화면으로 가면 되돌린다 */
    @Test
    fun wifiButtonDoesNotOpenTheWayToTurnUsOff() {
        val settings = "com.android.settings"
        val page = AccessibilityNodeInfo().apply { packageName = settings }
        fun row(name: String) = shadowOf(page).addChild(AccessibilityNodeInfo().apply { text = name })
        val win = AccessibilityWindowInfo().also { shadowOf(it).apply { setType(AccessibilityWindowInfo.TYPE_APPLICATION); setRoot(page) } }
        study(locked = true)
        Flows.allowWifiSettings()
        row("Wi-Fi")
        show(settings, win)
        later(3_000)
        assertNull("와이파이 화면은 둔다", shadowOf(guard).nextStartedActivity)
        row("스터디메이트 지킴이")
        later(2_000)
        assertNotNull(shadowOf(guard).nextStartedActivity)
    }

    /** 잠긴 채로 접근성 서비스를 꺼도 잠금 화면이 돌아온다. 통화 중이거나 방금 「와이파이 연결」을 눌렀으면 기다리고, 그 단추를 이어서 눌러도 늘어나지 않는다 */
    @Test
    fun lockComesBackWithoutTheAccessibilityService() {
        val app = RuntimeEnvironment.getApplication()
        val sound = app.getSystemService(android.media.AudioManager::class.java)
        org.robolectric.shadows.ShadowSettings.setCanDrawOverlays(true)
        val behind = android.app.ActivityManager.RunningAppProcessInfo().apply {
            pid = android.os.Process.myPid()
            importance = android.app.ActivityManager.RunningAppProcessInfo.IMPORTANCE_FOREGROUND_SERVICE
        }
        shadowOf(app.getSystemService(android.app.ActivityManager::class.java)).setProcesses(listOf(behind))
        fun back(): Boolean {
            while (shadowOf(app).nextStartedActivity != null) Unit
            Sync.holdLock(app)
            return shadowOf(app).nextStartedActivity?.component?.className == MainActivity::class.java.name
        }
        assertTrue(!Sync.holdLock(app)) // 안 잠겼다
        study(locked = true)
        assertTrue(Sync.holdLock(app) && back())
        sound.mode = android.media.AudioManager.MODE_IN_CALL
        assertTrue(!back())
        sound.mode = android.media.AudioManager.MODE_NORMAL
        Flows.allowWifiSettings()
        assertTrue(!back())
        later(91_000)
        assertTrue(back())
        Flows.allowWifiSettings()
        assertTrue(back())
        // 화면을 나눠 쓰거나 「다른 앱 위에 표시」까지 껐으면 화면을 끈다
        val lock = app.getSystemService(android.app.KeyguardManager::class.java)
        fun off(): Boolean {
            shadowOf(lock).setKeyguardLocked(false)
            return !back() && lock.isKeyguardLocked
        }
        val main = Robolectric.buildActivity(MainActivity::class.java)
        shadowOf(main.get()).setInMultiWindowMode(true)
        main.create().start()
        assertTrue(MainActivity.split && off())
        main.stop()
        assertTrue(!MainActivity.split)
        assertTrue(!off())
        org.robolectric.shadows.ShadowSettings.setCanDrawOverlays(false)
        assertTrue(off())
        shadowOf(app.getSystemService(android.os.PowerManager::class.java)).setIsInteractive(false)
        assertTrue("이미 꺼져 있으면 둔다", !off())
        shadowOf(app.getSystemService(android.os.PowerManager::class.java)).setIsInteractive(true)
    }

    /** 키보드로 켜 둔 앱이라도 글자판이 아니라 앱 화면을 열면 여느 앱처럼 막는다 */
    @Test
    fun keyboardAppIsAllowedOnlyAsAKeyboard() {
        val imm = shadowOf(guard.getSystemService(android.view.inputmethod.InputMethodManager::class.java))
        imm.setEnabledInputMethodInfoList(listOf(android.view.inputmethod.InputMethodInfo(youtube, "Ime", "", null)))
        later(61_000)
        val keys = window(youtube).also { shadowOf(it).setType(AccessibilityWindowInfo.TYPE_INPUT_METHOD) }
        show(youtube, window(book), keys)
        later(2_000)
        assertEquals("글자판은 놔둔다", 0, count())
        study(locked = true)
        show(youtube, window(guard.packageName), keys)
        assertNull("잠금 화면에서 글을 쓸 수 있다", shadowOf(guard).nextStartedActivity)
        study()
        show(youtube, window(youtube), keys)
        assertEquals(1, count())
        imm.setEnabledInputMethodInfoList(emptyList())
        later(61_000)
        assertEquals("1분 동안 기억한 것도 비운다 (다른 시험에 남지 않게)", false, Policy.isKeyboard(guard, youtube))
    }

    @Test
    fun usbDebuggingIsReportedOnceUntilItIsTurnedOff() {
        val app = RuntimeEnvironment.getApplication()
        fun told(on: Int): Int {
            android.provider.Settings.Global.putInt(app.contentResolver, android.provider.Settings.Global.ADB_ENABLED, on)
            kotlinx.coroutines.runBlocking { Sync.tick(app) }
            return java.io.File(Store.filesDir, "outbox").listFiles().orEmpty().count { "USB 디버깅" in it.readText() && "tamper" in it.readText() }
        }
        assertEquals(listOf(0, 1, 1, 1, 2), listOf(told(0), told(1), told(1), told(0), told(1)))
    }

    @Test
    fun oldPhotosAreRemoved() {
        val old = java.io.File(Store.photosDir, "old.jpg").apply { writeText("x"); setLastModified(Clock.now() - 49 * 3600_000L) }
        val new = java.io.File(Store.photosDir, "new.jpg").apply { writeText("x"); setLastModified(Clock.now()) }
        Sync.cleanedDay = ""
        kotlinx.coroutines.runBlocking { Sync.tick(RuntimeEnvironment.getApplication()) }
        assertEquals(listOf(false, true), listOf(old.exists(), new.exists()))
    }

    @Test
    fun guestUserIsReportedOnceDuringStudyTime() {
        val app = RuntimeEnvironment.getApplication()
        val users = shadowOf(app.getSystemService(android.os.UserManager::class.java))
        fun told(): Int {
            Sync.otherUser(app, Store.current, Clock.now())
            return java.io.File(Store.filesDir, "outbox").listFiles().orEmpty().count { "다른 사용자" in it.readText() && "tamper" in it.readText() }
        }
        assertEquals(0, told())
        users.setUserForeground(false)
        study(kind = "rest")
        assertEquals("쉬는 시간에는 알리지 않는다", 0, told())
        study()
        assertEquals(1, told())
        assertEquals("바꿔 둔 동안 한 번만", 1, told())
        users.setUserForeground(true)
        told()
        users.setUserForeground(false)
        assertEquals("돌아왔다가 또 바꾸면 다시", 2, told())
    }

    /** 아이콘을 숨긴 앱도 AI에게 묻는다. 처음부터 있던 부품은 아이콘이 없으면 묻지 않는다 */
    @Test
    fun appsWithoutAnIconAreJudgedToo() {
        val part = "com.example.part"
        install(part)
        shadowOf(RuntimeEnvironment.getApplication().packageManager).getInternalMutablePackageInfo(part).applicationInfo!!.flags =
            android.content.pm.ApplicationInfo.FLAG_SYSTEM or android.content.pm.ApplicationInfo.FLAG_INSTALLED
        val st = Store.current.copy(settings = Settings(), secrets = com.studymate.core.Secrets(claudeApiKey = "k"))
        assertTrue(Policy.needsAiCheck(guard, st, book))
        assertEquals(false, Policy.needsAiCheck(guard, st, part))
    }
}
