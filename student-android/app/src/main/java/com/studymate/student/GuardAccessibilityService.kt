package com.studymate.student

import android.accessibilityservice.AccessibilityService
import android.app.ActivityManager
import android.app.KeyguardManager
import android.content.Context
import android.content.Intent
import android.graphics.Color
import android.graphics.Rect
import android.os.Build
import android.os.Handler
import android.os.Looper
import android.os.PowerManager
import android.os.SystemClock
import android.util.Log
import android.view.Gravity
import android.view.View
import android.view.WindowManager
import android.view.WindowManager.LayoutParams
import android.view.accessibility.AccessibilityEvent
import android.view.accessibility.AccessibilityNodeInfo
import android.view.accessibility.AccessibilityWindowInfo
import android.widget.TextView

/**
 * 잠금과 딴짓 차단을 실제로 하는 곳.
 * - 잠겨 있으면: 허용된 앱(전화, 키보드, 시스템 화면) 말고는 열리는 즉시 스터디메이트 잠금 화면으로 되돌린다.
 * - 집중 시간(쉬는 시간 계열이 아닌 일정)이면: 오락 앱(유튜브, 인스타, 게임 등)을 열면 되돌리고 경고한다.
 *   경고를 (잠금 기준 - 1)번 받고도 또 열면 엔진이 잠근다. 선생님한테는 잠길 때 알림이 간다.
 * - 목록에 없는 앱은 AI에게 한 번 물어본다 (AppJudge).
 * - 맨 앞 앱만이 아니라 함께 보이는 창(분할 화면의 옆 칸, 유튜브 같은 작은 창, 떠다니는 팝업 플레이어, 이어 놓은 모니터)도 본다.
 * - 되돌릴 수 없는 창(「앱 고정」을 켜 둔 앱, 삼성 팝업 화면)은 가림판으로 덮는다.
 * 화면 내용은 읽지 않는다. 지금 화면에 뜬 앱의 이름(패키지)만 본다. (예외: 잠긴 동안 열어 준 설정 앱에 우리 이름이 보이는지, showsUs)
 */
class GuardAccessibilityService : AccessibilityService() {
    companion object {
        @Volatile var instance: GuardAccessibilityService? = null
            private set
        /** 서비스가 안 돌기 시작한 때 (앱이 새로 떴으면 그때) */
        @Volatile var goneAt = SystemClock.elapsedRealtime()
            private set
        @Volatile var foregroundPkg: String = ""
            private set

        /** 앱을 바꾸는 동안 두 앱이 잠깐 겹쳐 보이는 시간. 이보다 오래 함께 보이면 따진다 */
        const val SETTLE_MS = 1_500L
        /** 다른 앱 위에 떠다니는 창은 알림처럼 스스로 떴다 사라지기도 해서 더 기다린다 */
        private const val OVERLAY_SETTLE_MS = 10_000L
        /** 옆에 띄워 둔 딴짓 창이 안 닫히면 이만큼 뒤에 한 번 더 센다 */
        private const val BESIDE_AGAIN_MS = 60_000L
        /** 가림판이 떠 있는 동안 치울 때가 됐는지 보는 간격 */
        private const val COVER_CHECK_MS = 1_000L
        /** 삼성 팝업 화면의 위쪽 손잡이. 여기로 닫아야 하므로 덮지 않는다 */
        private const val HANDLE_DP = 48
        private const val PINNED_TEXT = "「앱 고정」이 켜져 있어요.\n고정을 풀면 이 화면이 사라져요.\n\n화면 아래에서 위로 쓸어 올린 채 기다리거나, 뒤로 단추와 최근 앱 단추를 함께 길게 눌러요."
        private const val POPUP_TEXT = "지금은 볼 수 없는 앱이에요.\n위쪽 손잡이를 눌러 닫아 주세요."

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
    /** 닫을 방법이 없어서 가려 둔 옆 창의 앱 */
    private var covered = emptySet<String>()
    /** 지금 떠 있는 가림판: 덮은 자리 (null = 화면 전체) → 창 */
    private var covers = emptyMap<Rect?, View>()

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

    /** 알림창이 펼쳐지거나 접힐 때도 불린다 */
    override fun onSystemActionsChanged() = check(foreground())

    /** 알림창에서는 잠긴 채로 메신저에 답장하고 음악을 틀 수 있어서 닫는다. 안드로이드는 알림창이 펼쳐져 있을 때만 이 동작을 내놓는다. 닫았으면 true */
    private fun closeShade() = Build.VERSION.SDK_INT >= 31 && systemActions.orEmpty().any { it.id == GLOBAL_ACTION_DISMISS_NOTIFICATION_SHADE } &&
        performGlobalAction(GLOBAL_ACTION_DISMISS_NOTIFICATION_SHADE)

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

    /** 학생이 「앱 고정」을 켜 두었는지. 그동안은 안드로이드가 우리 화면을 띄워 주지 않는다 */
    private fun pinned() = getSystemService(ActivityManager::class.java).lockTaskModeState == ActivityManager.LOCK_TASK_MODE_PINNED

    /** 접근성 창은 앱 고정이나 팝업 화면보다도 위에 뜬다 */
    private fun cover(spots: Set<Rect?>) {
        if (spots == covers.keys) return
        val wm = getSystemService(WindowManager::class.java)
        covers.values.forEach { wm.removeView(it) }
        covers = emptyMap()
        val dp = resources.displayMetrics.density
        for (r in spots) {
            val v = TextView(this).apply {
                text = if (r == null) PINNED_TEXT else POPUP_TEXT
                textSize = 18f
                gravity = Gravity.CENTER
                setTextColor(Color.WHITE)
                setBackgroundColor(Color.rgb(24, 24, 27))
                (16 * dp).toInt().let { setPadding(it, it, it, it) }
            }
            // 전체를 덮을 때는 고정을 풀 단추가 있는 내비게이션 막대를 남긴다
            val lp = LayoutParams(r?.width() ?: LayoutParams.MATCH_PARENT, r?.height() ?: LayoutParams.MATCH_PARENT, LayoutParams.TYPE_ACCESSIBILITY_OVERLAY, LayoutParams.FLAG_NOT_FOCUSABLE or if (r == null) 0 else LayoutParams.FLAG_LAYOUT_IN_SCREEN, android.graphics.PixelFormat.OPAQUE)
            lp.gravity = Gravity.TOP or Gravity.LEFT
            if (r != null) { lp.x = r.left; lp.y = r.top }
            wm.addView(v, lp)
            covers = covers + (r to v)
        }
    }

    /** 맨 앞 앱(event)과, 함께 보이는 창들을 살핀다 */
    private fun look(event: String?) {
        ui.removeCallbacks(recheck)
        val st = Store.current
        val clock = Clock.now()
        val locked = Policy.locked(st, clock)
        // 화면을 꺼 둔 동안은 켜 두고 나온 앱이 있어도 보고 있는 게 아니다
        if (!locked && !getSystemService(PowerManager::class.java).isInteractive) {
            if (covers.isNotEmpty()) ui.postDelayed(recheck, COVER_CHECK_MS)
            return
        }
        val shade = locked && closeShade()
        val pinned = pinned()
        val front = (if (pinned) foreground() else null) ?: event
        var stuck = false
        if (front != null) {
            if (front == packageName || !aside(front)) foregroundPkg = front
            stuck = judge(front) && pinned
        }
        if (!locked && (!st.monitors || Policy.activeFocus(st, clock) == null)) {
            beside = emptyMap()
            covered = emptySet()
            cover(emptySet())
            return
        }
        val wins = try {
            if (Build.VERSION.SDK_INT >= 30) windowsOnAllDisplays.let { d -> (0 until d.size()).flatMap { d.valueAt(it) } } else windows
        } catch (e: Exception) {
            return
        }
        // 비서 화면(서클 투 서치, 전원 버튼 길게 누르기)은 우리 화면을 띄워도 그 위에 남아 검색이 된다. 뒤로 가기를 받으면 닫힌다.
        // 태블릿 자체의 잠금 화면에서는 보내지 않는다 (지문·비밀번호 창이 닫힌다)
        val helper = locked && !getSystemService(KeyguardManager::class.java).isKeyguardLocked && wins.any { w ->
            w.isFocused && w.type != AccessibilityWindowInfo.TYPE_APPLICATION && w.type != AccessibilityWindowInfo.TYPE_INPUT_METHOD &&
                w.root?.packageName?.let { !aside(it.toString()) } == true
        } && performGlobalAction(GLOBAL_ACTION_BACK)
        val now = SystemClock.elapsedRealtime()
        // 떠다니는 창(TYPE_SYSTEM)은 잠금 화면이 스스로 숨긴다 (MainActivity.updateLockTask)
        val side = wins.filter { it.type == AccessibilityWindowInfo.TYPE_APPLICATION || (!locked && it.type == AccessibilityWindowInfo.TYPE_SYSTEM) }
            .mapNotNull { w -> w.root?.packageName?.toString()?.let { it to w } }
            .filter { (pkg, _) -> pkg != front }
            .toMap()
        beside = side.mapValues { (pkg, w) -> beside[pkg] ?: (now + if (w.type == AccessibilityWindowInfo.TYPE_SYSTEM) OVERLAY_SETTLE_MS else SETTLE_MS) }
        for ((pkg, w) in side) {
            if (now < beside.getValue(pkg)) continue
            covered = covered - pkg
            if (!judge(pkg)) continue
            beside = beside + (pkg to now + BESIDE_AGAIN_MS)
            // 우리 앱을 앞으로 가져와도 옆 칸과 작은 창은 남아 있어서 따로 닫는다
            if (w.isInPictureInPictureMode) w.root?.performAction(AccessibilityNodeInfo.ACTION_DISMISS)
            else if (wins.any { it.type == AccessibilityWindowInfo.TYPE_SPLIT_SCREEN_DIVIDER }) performGlobalAction(GLOBAL_ACTION_TOGGLE_SPLIT_SCREEN)
            else if (w.type == AccessibilityWindowInfo.TYPE_APPLICATION) covered = covered + pkg
        }
        covered = covered intersect wins.mapNotNull { it.root?.packageName?.toString() }.toSet()
        val handle = (HANDLE_DP * resources.displayMetrics.density).toInt()
        cover(
            if (stuck) setOf(null)
            // windows: 이 화면의 창만. 이어 놓은 모니터의 창은 여기서 덮을 수 없다
            else windows.filter { it.type == AccessibilityWindowInfo.TYPE_APPLICATION && it.root?.packageName?.toString() in covered }
                .map { w -> Rect().also { w.getBoundsInScreen(it); it.top += handle } }.filter { !it.isEmpty }.toSet(),
        )
        val next = beside.values.filter { it > now }.minOrNull()?.let { it - now }
        // 손가락으로 붙들고 있는 알림창은 한 번에 안 닫히고, 설정 앱은 화면이 바뀌어도 알려 주지 않을 때가 있다
        val soon = if (pinned || shade || helper || covers.isNotEmpty() || (locked && clock < st.settingsAllowedUntil)) COVER_CHECK_MS else null
        listOfNotNull(next, soon).minOrNull()?.let { ui.postDelayed(recheck, it) }
    }

    /** 따지지 않는 앱: 전화·시스템 화면, 그리고 앱 화면은 없이 글자판만 떠 있는 키보드 */
    private fun aside(pkg: String) = Policy.isAlwaysAllowed(applicationContext, pkg) || (Policy.isKeyboard(applicationContext, pkg) &&
        windows.none { it.type == AccessibilityWindowInfo.TYPE_APPLICATION && it.root?.packageName?.toString() == pkg })

    /** 와이파이를 고치라고 열어 준 설정 앱에서 우리 이름이 보이면 지킴이를 끄러 간 것이다 (접근성 목록, 앱 정보, 권한 화면) */
    private fun showsUs(pkg: String) = windows.any { w ->
        w.root?.let { it.packageName?.toString() == pkg && mentions(it, getString(R.string.app_name)) } == true
    }

    /** findAccessibilityNodeInfosByText 는 새 안드로이드의 설정 화면(Compose)에서 아무것도 못 찾는다 */
    private fun mentions(n: AccessibilityNodeInfo, word: String): Boolean =
        n.text?.contains(word) == true || (0 until n.childCount).any { i -> n.getChild(i)?.let { mentions(it, word) } == true }

    /** 지금 보면 안 되는 앱이면 되돌리고 true */
    private fun judge(pkg: String): Boolean {
        val ctx: Context = applicationContext
        if (aside(pkg)) return false
        val st = Store.current
        if (st.pairing == null || !st.setupDone) return false
        val now = Clock.now()
        if (Policy.locked(st, now)) {
            if (Policy.isSettings(pkg) && now < st.settingsAllowedUntil && !showsUs(pkg)) return false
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
        if (pinned()) return // 어차피 안 뜨고 안내 글만 되풀이된다. 고정을 풀면 다음 확인 때 띄운다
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
        goneAt = SystemClock.elapsedRealtime()
        ui.removeCallbacksAndMessages(null)
        runCatching { cover(emptySet()) }
        Sync.kick(applicationContext) // 보호 기능이 꺼진 걸 바로 알린다
        return super.onUnbind(intent)
    }

    override fun onDestroy() {
        instance = null
        ui.removeCallbacksAndMessages(null)
        super.onDestroy()
    }
}
