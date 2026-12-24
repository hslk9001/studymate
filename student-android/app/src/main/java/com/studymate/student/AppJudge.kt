package com.studymate.student

import android.content.Context
import android.util.Log
import com.studymate.core.AiFeatures
import com.studymate.core.AiException
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.SupervisorJob
import kotlinx.coroutines.launch
import java.util.concurrent.ConcurrentHashMap

/**
 * 선생님이 정한 목록에 없는 앱을 집중 시간에 열었을 때, 오락 앱인지 AI에게 한 번 묻는다.
 * 묻는 동안은 앱을 막지 않는다 (몇 초). 답이 「오락」이고 아직 그 앱이 앞에 있으면 바로 경고한다.
 * 결과는 기기에 저장해 두고 다시 묻지 않는다. 선생님은 매니저에서 결과를 보고 허용/막기로 바꿀 수 있다.
 */
object AppJudge {
    private const val TAG = "StudyMate.AppJudge"
    /** 하루에 AI에게 묻는 최대 횟수 (앱을 마구 설치해서 비용을 늘리는 걸 막는다) */
    const val DAILY_LIMIT = 40
    private const val RETRY_AFTER_MS = 10 * 60_000L

    private val scope = CoroutineScope(SupervisorJob() + Dispatchers.IO)
    private val inFlight = ConcurrentHashMap.newKeySet<String>()
    private val failedAt = ConcurrentHashMap<String, Long>()

    fun request(ctx: Context, pkg: String) {
        val now = Clock.now()
        if (now - (failedAt[pkg] ?: 0L) < RETRY_AFTER_MS) return
        if (!inFlight.add(pkg)) return
        val app = ctx.applicationContext
        scope.launch {
            try {
                judge(app, pkg)
            } finally {
                inFlight.remove(pkg)
            }
        }
    }

    private fun judge(ctx: Context, pkg: String) {
        val claude = Remote.ai(AiFeatures.APPS) ?: return
        val now = Clock.now()
        val day = Clock.today(now).toString()
        var allowed = false
        var used = 0
        Store.update { s ->
            used = if (s.aiCallsDate == day) s.aiCalls else 0
            if (used >= DAILY_LIMIT) return@update s
            allowed = true
            s.copy(aiCallsDate = day, aiCalls = used + 1)
        }
        if (!allowed) {
            Log.i(TAG, "오늘 AI 판단 횟수를 다 썼어요: $pkg")
            failedAt[pkg] = Clock.now()
            return
        }
        // 학생이 앱을 여럿 깔아 일부러 다 써 버리면 그 뒤로는 아무것도 안 걸린다
        if (used + 1 == DAILY_LIMIT) Remote.event("protection", "오늘 AI가 새 앱을 판단하는 횟수(${DAILY_LIMIT}번)를 다 썼어요. 내일까지는 막을 목록에 있는 앱과 게임만 막아요")
        val label = Policy.appLabel(ctx, pkg)
        val verdict = try {
            claude.classifyApp(pkg, label, Policy.categoryName(ctx, pkg), now)
        } catch (e: AiException) {
            Log.w(TAG, "AI 판단 실패 $pkg: ${e.message}")
            failedAt[pkg] = Clock.now()
            return
        }
        Log.i(TAG, "$pkg → ${if (verdict.entertainment) "오락" else "괜찮음"} (${verdict.category}) ${verdict.reason}")
        Store.update { s -> s.copy(aiApps = s.aiApps + (pkg to verdict)) }
        // 그 앱이 아직 앞에 있으면 바로 판단을 적용한다
        GuardAccessibilityService.enforceNow()
        Sync.kick(ctx)
    }
}
