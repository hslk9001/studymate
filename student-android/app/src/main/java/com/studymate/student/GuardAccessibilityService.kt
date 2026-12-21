package com.studymate.student

import android.accessibilityservice.AccessibilityService
import android.content.Context
import android.content.Intent
import android.os.SystemClock
import android.view.accessibility.AccessibilityEvent

/**
 * 잠금과 딴짓 차단을 실제로 하는 곳.
 * - 잠겨 있으면: 허용된 앱(전화, 키보드, 시스템 화면) 말고는 열리는 즉시 스터디메이트 잠금 화면으로 되돌린다.
 * - 집중 시간(쉬는 시간 계열이 아닌 일정)이면: 오락 앱(유튜브, 인스타, 게임 등)을 열면 되돌리고 경고한다.
 *   경고를 (잠금 기준 - 1)번 받고도 또 열면 엔진이 잠근다. 선생님한테는 잠길 때 알림이 간다.
 * - 목록에 없는 앱은 AI에게 한 번 물어본다 (AppJudge).
 * 화면 내용은 읽지 않는다. 지금 맨 앞에 뜬 앱의 이름(패키지)만 본다.
 */
class GuardAccessibilityService : AccessibilityService() {
    companion object {
        @Volatile var instance: GuardAccessibilityService? = null
            private set
        @Volatile var foregroundPkg: String = ""
            private set

        /** 잠금이 막 걸렸을 때 바로 확인하게 한다 */
        fun enforceNow() {
            instance?.let { s -> s.foreground()?.let { s.handle(it) } }
        }
    }

    private var lastBringBack = 0L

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
            ?: foreground() ?: return
        handle(pkg)
    }

    private fun foreground(): String? = try {
        rootInActiveWindow?.packageName?.toString()
    } catch (e: Exception) {
        null
    }

    fun handle(pkg: String) {
        val ctx: Context = applicationContext
        if (pkg == packageName) {
            foregroundPkg = pkg
            return
        }
        if (Policy.isAlwaysAllowed(ctx, pkg)) return
        foregroundPkg = pkg
        val st = Store.current
        if (st.pairing == null || !st.setupDone) return
        val now = Clock.now()
        if (Policy.locked(st, now)) {
            if (Policy.isSettings(pkg) && now < st.settingsAllowedUntil) return
            bringBack("")
            return
        }
        if (!st.monitors) return // 과외용: 앱을 보지 않는다
        val focus = Policy.activeFocus(st, now) ?: return
        val why = Policy.distractingWhy(ctx, st, pkg)
        if (why != null) {
            Sync.onDistraction(ctx, pkg, focus, why)
            bringBack(pkg)
        } else if (Policy.needsAiCheck(ctx, st, pkg)) {
            AppJudge.request(ctx, pkg)
        }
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
        super.onDestroy()
    }
}
