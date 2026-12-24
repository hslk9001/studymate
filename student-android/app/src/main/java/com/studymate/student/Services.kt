package com.studymate.student

import android.app.AlarmManager
import android.app.PendingIntent
import android.app.Service
import android.app.admin.DeviceAdminReceiver
import android.content.BroadcastReceiver
import android.content.Context
import android.content.Intent
import android.content.IntentFilter
import android.content.pm.ServiceInfo
import android.os.Build
import android.os.IBinder
import android.os.PowerManager
import android.os.SystemClock
import android.util.Log
import androidx.core.app.ServiceCompat
import androidx.core.content.ContextCompat
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.Job
import kotlinx.coroutines.SupervisorJob
import kotlinx.coroutines.cancel
import kotlinx.coroutines.delay
import kotlinx.coroutines.isActive
import kotlinx.coroutines.launch
import kotlinx.coroutines.withTimeoutOrNull

/** 항상 떠 있는 서비스. 20초마다(화면이 꺼져 있으면 1분마다) 동기화하고 엔진을 돌린다. */
class GuardService : Service() {
    companion object {
        private const val TAG = "StudyMate.Guard"
        const val ACTION_TICK = "com.studymate.student.TICK"

        fun start(ctx: Context, tick: Boolean = false) {
            val i = Intent(ctx, GuardService::class.java)
            if (tick) i.action = ACTION_TICK
            try {
                ContextCompat.startForegroundService(ctx, i)
            } catch (e: Exception) {
                // 안드로이드 12+ 에서 백그라운드 시작이 막힐 수 있다 (알람·부팅·배터리 예외면 허용됨)
                Log.w(TAG, "서비스 시작 실패: ${e.message}")
            }
        }
    }

    private val scope = CoroutineScope(SupervisorJob() + Dispatchers.IO)
    private var loop: Job? = null

    private val screenReceiver = object : BroadcastReceiver() {
        override fun onReceive(c: Context, intent: Intent) {
            Sync.kick(c.applicationContext)
        }
    }

    override fun onCreate() {
        super.onCreate()
        goForeground()
        val f = IntentFilter().apply {
            addAction(Intent.ACTION_SCREEN_ON)
            addAction(Intent.ACTION_USER_PRESENT)
            addAction(Intent.ACTION_TIME_CHANGED)
            addAction(Intent.ACTION_TIMEZONE_CHANGED)
            addAction(Intent.ACTION_DATE_CHANGED)
        }
        ContextCompat.registerReceiver(this, screenReceiver, f, ContextCompat.RECEIVER_NOT_EXPORTED)
        loop = scope.launch {
            while (isActive) {
                Sync.tick(applicationContext)
                val interactive = getSystemService(PowerManager::class.java).isInteractive
                delay(if (interactive && Sync.holdLock(applicationContext)) 10_000 else if (interactive) 20_000 else 60_000)
            }
        }
    }

    override fun onStartCommand(intent: Intent?, flags: Int, startId: Int): Int {
        goForeground()
        if (intent?.action == ACTION_TICK) Sync.kick(applicationContext)
        return START_STICKY
    }

    private fun goForeground() {
        val type = if (Build.VERSION.SDK_INT >= 34) ServiceInfo.FOREGROUND_SERVICE_TYPE_SPECIAL_USE else 0
        try {
            ServiceCompat.startForeground(this, Notifier.ONGOING_ID, Notifier.ongoing(this), type)
        } catch (e: Exception) {
            Log.w(TAG, "startForeground 실패: ${e.message}")
        }
    }

    override fun onDestroy() {
        try {
            unregisterReceiver(screenReceiver)
        } catch (_: Exception) {
        }
        scope.cancel()
        super.onDestroy()
    }

    override fun onBind(intent: Intent?): IBinder? = null
}

/** 다음 일정 시각에 깨우는 알람. 기기 시계를 바꿔도 영향 없게 부팅 후 경과 시간 기준으로 맞춘다. */
object Alarms {
    fun schedule(ctx: Context, atMs: Long) {
        val am = ctx.getSystemService(AlarmManager::class.java)
        val pi = PendingIntent.getBroadcast(
            ctx, 0, Intent(ctx, AlarmReceiver::class.java),
            PendingIntent.FLAG_UPDATE_CURRENT or PendingIntent.FLAG_IMMUTABLE,
        )
        val delayMs = (atMs - Clock.now()).coerceIn(5_000, 6 * 3600_000L)
        val trigger = SystemClock.elapsedRealtime() + delayMs
        try {
            if (Build.VERSION.SDK_INT < 31 || am.canScheduleExactAlarms()) {
                am.setExactAndAllowWhileIdle(AlarmManager.ELAPSED_REALTIME_WAKEUP, trigger, pi)
            } else {
                am.setAndAllowWhileIdle(AlarmManager.ELAPSED_REALTIME_WAKEUP, trigger, pi)
            }
        } catch (e: SecurityException) {
            am.setAndAllowWhileIdle(AlarmManager.ELAPSED_REALTIME_WAKEUP, trigger, pi)
        }
    }
}

class AlarmReceiver : BroadcastReceiver() {
    override fun onReceive(ctx: Context, intent: Intent) {
        val app = ctx.applicationContext
        val pending = goAsync()
        GuardService.start(app) // 정확한 알람에서는 포그라운드 서비스 시작이 허용된다
        CoroutineScope(Dispatchers.IO).launch {
            try {
                withTimeoutOrNull(25_000) { Sync.tick(app) }
            } finally {
                pending.finish()
            }
        }
    }
}

class BootReceiver : BroadcastReceiver() {
    override fun onReceive(ctx: Context, intent: Intent) {
        val ok = intent.action in setOf(Intent.ACTION_BOOT_COMPLETED, Intent.ACTION_MY_PACKAGE_REPLACED, "android.intent.action.QUICKBOOT_POWERON")
        if (!ok || Store.current.pairing == null) return
        GuardService.start(ctx.applicationContext, tick = true)
        Sync.kick(ctx.applicationContext, reason = "boot")
    }
}

class AdminReceiver : DeviceAdminReceiver() {
    override fun onEnabled(context: Context, intent: Intent) {
        Sync.kick(context.applicationContext)
    }

    override fun onDisableRequested(context: Context, intent: Intent): CharSequence =
        "기기 관리자를 끄면 스터디메이트를 지울 수 있게 돼요. 끄면 선생님에게 바로 알림이 가요."

    override fun onDisabled(context: Context, intent: Intent) {
        if (Store.current.strong) Sync.reportTamper(context.applicationContext, "기기 관리자 권한을 껐어요 (앱 삭제 가능 상태)")
    }
}
