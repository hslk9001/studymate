package com.studymate.student

import android.accessibilityservice.AccessibilityService
import android.content.Context
import android.content.Intent
import android.os.Build
import android.os.Handler
import android.os.Looper
import android.os.PowerManager
import android.os.SystemClock
import android.util.Log
import android.view.accessibility.AccessibilityEvent
import android.view.accessibility.AccessibilityNodeInfo
import android.view.accessibility.AccessibilityWindowInfo

/**
 * 잠금과 딴짓 차단을 실제로 하는 곳.
 * - 잠겨 있으면: 허용된 앱(전화, 키보드, 시스템 화면) 말고는 열리는 즉시 스터디메이트 잠금 화면으로 되돌린다.
 * - 집중 시간(쉬는 시간 계열이 아닌 일정)이면: 오락 앱(유튜브, 인스타, 게임 등)을 열면 되돌리고 경고한다.
 *   경고를 (잠금 기준 - 1)번 받고도 또 열면 엔진이 잠근다. 선생님한테는 잠길 때 알림이 간다.
 * - 목록에 없는 앱은 AI에게 한 번 물어본다 (AppJudge).
 * - 맨 앞 앱만이 아니라 함께 보이는 창(분할 화면의 옆 칸, 유튜브 같은 작은 창, 떠다니는 팝업 플레이어, 이어 놓은 모니터)도 본다.
 * 화면 내용은 읽지 않는다. 지금 화면에 뜬 앱의 이름(패키지)만 본다.
 */
class GuardAccessibilityService : AccessibilityService() {
    companion object {
        @Volatile var instance: GuardAccessibilityService? = null
            private set
        @Volatile var foregroundPkg: String = ""
            private set

        /** 앱을 바꾸는 동안 두 앱이 잠깐 겹쳐 보이는 시간. 이보다 오래 함께 보이면 따진다 */
        const val SETTLE_MS = 1_500L
        /** 다른 앱 위에 떠다니는 창은 알림처럼 스스로 떴다 사라지기도 해서 더 기다린다 */
        private const val OVERLAY_SETTLE_MS = 10_000L
        /** 옆에 띄워 둔 딴짓 창이 안 닫히면 이만큼 뒤에 한 번 더 센다 */
        private const val BESIDE_AGAIN_MS = 60_000L

        /** 새 화면이 뜨지 않아도 (잠금이 막 걸렸거나 공부 시간이 시작됐을 때) 지금 화면을 확인하게 한다 */
        fun enforceNow(delayMs: Long = 0) {
            instance?.let { s -> s.ui.postDelayed({ s.check(s.foreground()) }, delayMs) }
        }
    }

    private var lastBringBack = 0L
    private val ui = Handler(Looper.getMainLooper())
    private val recheck = Runnable { check(foreground()) }
    /** 맨 앞 앱과 함께 보이는 앱 → 따질 시각 */
    private var beside = emptyMap<String, Long>()

    override fun onServiceConnected() {
        super.onServiceConnected()
        instance = this
        GuardService.start(applicationContext)
        Sync.kick(applicationContext)
    }

    override fun onAccessibilityEvent(event: AccessibilityEvent?) {
        val e = event ?: return
        if (e.eventType != AccessibilityEvent.TYPE_WINDOW_STATE_CHANGED && e.eventType != AccessibilityEvent.TYPE_WINDOWS_CHANGED) return
        val pkg = (if (e.eventType == AccessibilityEvent.TYPE_WINDOW_STATE_CHANGED) e.packageName?.toString() else null)
            ?: foreground()
        check(pkg)
    }

    private fun foreground(): String? = try {
        rootInActiveWindow?.packageName?.toString()
    } catch (e: Exception) {
        null
    }

    /** 한 번 실패해도 다음 창에서 이어 본다. 되풀이해 죽으면 안드로이드가 접근성 권한을 꺼 버린다 */
    private fun check(front: String?) {
        try {
            look(front)
        } catch (e: Exception) {
            Log.w("StudyMate.A11y", "창 확인 실패", e)
        }
    }

    /** 맨 앞 앱(front)과, 함께 보이는 창들을 살핀다 */
    private fun look(front: String?) {
        val st = Store.current
        val clock = Clock.now()
        val locked = Policy.locked(st, clock)
        // 화면을 꺼 둔 동안은 켜 두고 나온 앱이 있어도 보고 있는 게 아니다
        if (!locked && !getSystemService(PowerManager::class.java).isInteractive) return
        if (front != null) {
            if (front == packageName || !Policy.isAlwaysAllowed(applicationContext, front)) foregroundPkg = front
            judge(front)
        }
        ui.removeCallbacks(recheck)
        if (!locked && (!st.monitors || Policy.activeFocus(st, clock) == null)) {
            beside = emptyMap()
            return
        }
        val wins = try {
            if (Build.VERSION.SDK_INT >= 30) windowsOnAllDisplays.let { d -> (0 until d.size()).flatMap { d.valueAt(it) } } else windows
        } catch (e: Exception) {
            return
        }
        val now = SystemClock.elapsedRealtime()
        // 떠다니는 창(TYPE_SYSTEM)은 잠금 화면이 스스로 숨긴다 (MainActivity.updateLockTask)
        val side = wins.filter { it.type == AccessibilityWindowInfo.TYPE_APPLICATION || (!locked && it.type == AccessibilityWindowInfo.TYPE_SYSTEM) }
            .mapNotNull { w -> w.root?.packageName?.toString()?.let { it to w } }
            .filter { (pkg, _) -> pkg != front }
            .toMap()
        beside = side.mapValues { (pkg, w) -> beside[pkg] ?: (now + if (w.type == AccessibilityWindowInfo.TYPE_SYSTEM) OVERLAY_SETTLE_MS else SETTLE_MS) }
        for ((pkg, w) in side) {
            if (now < beside.getValue(pkg) || !judge(pkg)) continue
            beside = beside + (pkg to now + BESIDE_AGAIN_MS)
            // 우리 앱을 앞으로 가져와도 옆 칸과 작은 창은 남아 있어서 따로 닫는다
            if (w.isInPictureInPictureMode) w.root?.performAction(AccessibilityNodeInfo.ACTION_DISMISS)
            else if (wins.any { it.type == AccessibilityWindowInfo.TYPE_SPLIT_SCREEN_DIVIDER }) performGlobalAction(GLOBAL_ACTION_TOGGLE_SPLIT_SCREEN)
        }
        beside.values.filter { it > now }.minOrNull()?.let { ui.postDelayed(recheck, it - now) }
    }

    /** 지금 보면 안 되는 앱이면 되돌리고 true */
    private fun judge(pkg: String): Boolean {
        val ctx: Context = applicationContext
        if (Policy.isAlwaysAllowed(ctx, pkg)) return false
        val st = Store.current
        if (st.pairing == null || !st.setupDone) return false
        val now = Clock.now()
        if (Policy.locked(st, now)) {
            if (Policy.isSettings(pkg) && now < st.settingsAllowedUntil) return false
            bringBack("")
            return true
        }
        if (!st.monitors) return false // 과외용: 앱을 보지 않는다
        val focus = Policy.activeFocus(st, now) ?: return false
        val why = Policy.distractingWhy(ctx, st, pkg)
        if (why != null) {
            Sync.onDistraction(ctx, pkg, focus, why)
            bringBack(pkg)
            return true
        }
        if (Policy.needsAiCheck(ctx, st, pkg)) AppJudge.request(ctx, pkg)
        return false
    }

    private fun bringBack(blockedPkg: String) {
        val t = SystemClock.elapsedRealtime()
        if (t - lastBringBack < 700) return
        lastBringBack = t
        // 홈 버튼 동작은 쓰지 않는다: 홈을 누른 직후 5초 동안은 다른 앱 화면 띄우기가 막힐 수 있다.
        // "다른 앱 위에 표시" 권한이 있으면 바로 앞으로 가져올 수 있다.
        val i = Intent(this, MainActivity::class.java)
            .addFlags(Intent.FLAG_ACTIVITY_NEW_TASK or Intent.FLAG_ACTIVITY_SINGLE_TOP or Intent.FLAG_ACTIVITY_REORDER_TO_FRONT)
        if (blockedPkg.isNotBlank()) i.putExtra(MainActivity.EXTRA_BLOCKED, blockedPkg)
        try {
            startActivity(i)
        } catch (_: Exception) {
        }
    }

    override fun onInterrupt() {}

    override fun onUnbind(intent: Intent?): Boolean {
        instance = null
        Sync.kick(applicationContext) // 보호 기능이 꺼진 걸 바로 알린다
        return super.onUnbind(intent)
    }

    override fun onDestroy() {
        instance = null
        ui.removeCallbacksAndMessages(null)
        super.onDestroy()
    }
}
