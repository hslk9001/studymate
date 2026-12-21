package com.studymate.student

import android.app.Notification
import android.app.NotificationChannel
import android.app.NotificationManager
import android.app.PendingIntent
import android.content.Context
import android.content.Intent
import androidx.core.app.NotificationCompat
import androidx.core.app.NotificationManagerCompat
import com.studymate.core.Engine

object Notifier {
    const val CH_ONGOING = "ongoing"
    const val CH_SCHEDULE = "schedule"
    const val CH_URGENT = "urgent"
    const val ONGOING_ID = 1

    fun createChannels(ctx: Context) {
        val nm = ctx.getSystemService(NotificationManager::class.java)
        nm.createNotificationChannel(
            NotificationChannel(CH_ONGOING, "작동 중 표시", NotificationManager.IMPORTANCE_LOW).apply {
                description = "스터디메이트가 일정을 지켜보고 있다는 표시"
                setShowBadge(false)
            },
        )
        nm.createNotificationChannel(
            NotificationChannel(CH_SCHEDULE, "일정 알림", NotificationManager.IMPORTANCE_HIGH).apply {
                description = "일정 시작·끝 알림"
                enableVibration(true)
            },
        )
        nm.createNotificationChannel(
            NotificationChannel(CH_URGENT, "인증 재촉·잠금", NotificationManager.IMPORTANCE_HIGH).apply {
                description = "인증 사진을 안 냈거나 잠길 때"
                enableVibration(true)
                vibrationPattern = longArrayOf(0, 400, 200, 400, 200, 400)
            },
        )
    }

    fun openAppIntent(ctx: Context, req: Int = 0, extra: String = ""): PendingIntent {
        val i = Intent(ctx, MainActivity::class.java)
            .addFlags(Intent.FLAG_ACTIVITY_NEW_TASK or Intent.FLAG_ACTIVITY_SINGLE_TOP)
        if (extra.isNotBlank()) i.putExtra(MainActivity.EXTRA_OPEN, extra)
        return PendingIntent.getActivity(ctx, req, i, PendingIntent.FLAG_UPDATE_CURRENT or PendingIntent.FLAG_IMMUTABLE)
    }

    fun ongoing(ctx: Context): Notification {
        val st = Store.current
        val now = Clock.now()
        val today = Clock.today(now).toString()
        val cur = st.schedules[today]?.items?.firstOrNull { it.id == st.currentItemId }
        val (title, text) = when {
            st.pairing == null -> "스터디메이트" to "아직 선생님 앱과 연결되지 않았어요"
            Policy.locked(st, now) -> "🔒 태블릿이 잠겨 있어요" to "앱을 열어서 해야 할 일을 확인해요"
            cur != null -> "지금: ${cur.title}" to "${cur.start}~${cur.end}" + if (cur.needsPhoto) " · 끝나면 인증 사진" else ""
            else -> "스터디메이트 작동 중" to "다음 일정을 기다리는 중"
        }
        return NotificationCompat.Builder(ctx, CH_ONGOING)
            .setSmallIcon(R.drawable.ic_stat)
            .setContentTitle(title)
            .setContentText(text)
            .setOngoing(true)
            .setOnlyAlertOnce(true)
            .setSilent(true)
            .setCategory(NotificationCompat.CATEGORY_SERVICE)
            .setForegroundServiceBehavior(NotificationCompat.FOREGROUND_SERVICE_IMMEDIATE)
            .setContentIntent(openAppIntent(ctx))
            .build()
    }

    fun refreshOngoing(ctx: Context) = post(ctx, ONGOING_ID, ongoing(ctx))

    fun action(ctx: Context, a: Engine.NotifyAction) {
        val urgent = a.kind == Engine.NotifyKind.END_REQUIRED || a.kind == Engine.NotifyKind.NAG || a.kind == Engine.NotifyKind.LOCK_WARNING
        val id = 1000 + ((a.itemId + if (urgent) "u" else a.kind.name).hashCode() and 0xffff)
        val open = openAppIntent(ctx, id, if (a.openApp) "item:${a.itemId}" else "")
        val b = NotificationCompat.Builder(ctx, if (urgent) CH_URGENT else CH_SCHEDULE)
            .setSmallIcon(R.drawable.ic_stat)
            .setContentTitle(a.title)
            .setContentText(a.text)
            .setStyle(NotificationCompat.BigTextStyle().bigText(a.text))
            .setPriority(NotificationCompat.PRIORITY_HIGH)
            .setCategory(if (urgent) NotificationCompat.CATEGORY_ALARM else NotificationCompat.CATEGORY_REMINDER)
            .setAutoCancel(true)
            .setContentIntent(open)
        if (a.openApp) b.setFullScreenIntent(open, true)
        post(ctx, id, b.build())
    }

    fun simple(ctx: Context, id: Int, title: String, text: String, urgent: Boolean = false) {
        val n = NotificationCompat.Builder(ctx, if (urgent) CH_URGENT else CH_SCHEDULE)
            .setSmallIcon(R.drawable.ic_stat)
            .setContentTitle(title)
            .setContentText(text)
            .setStyle(NotificationCompat.BigTextStyle().bigText(text))
            .setPriority(NotificationCompat.PRIORITY_HIGH)
            .setAutoCancel(true)
            .setContentIntent(openAppIntent(ctx, id))
            .build()
        post(ctx, id, n)
    }

    private fun post(ctx: Context, id: Int, n: Notification) {
        val nm = NotificationManagerCompat.from(ctx)
        if (!nm.areNotificationsEnabled()) return
        try {
            nm.notify(id, n)
        } catch (e: SecurityException) {
            // 알림 권한이 없으면 조용히 넘어간다 (설정 화면에서 경고)
        }
    }
}
