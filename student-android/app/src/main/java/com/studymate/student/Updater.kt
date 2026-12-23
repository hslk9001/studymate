package com.studymate.student

import android.app.PendingIntent
import android.content.BroadcastReceiver
import android.content.Context
import android.content.Intent
import android.content.pm.PackageInstaller
import android.net.Uri
import android.os.Build
import android.provider.Settings
import android.util.Log
import androidx.core.app.NotificationCompat
import androidx.core.app.NotificationManagerCompat
import com.studymate.core.AppJson
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.SupervisorJob
import kotlinx.coroutines.launch
import kotlinx.serialization.Serializable
import java.io.ByteArrayOutputStream
import java.io.File
import java.io.OutputStream
import java.net.HttpURLConnection
import java.net.URL
import java.security.MessageDigest

/**
 * 자동 업데이트. GitHub 릴리스(student-app)의 version.json 을 몇 시간마다 보고,
 * 새 버전이면 APK 를 받아 SHA-256 을 확인한 뒤 설치한다.
 * - 강력 잠금(기기 소유자) 모드: 묻지 않고 바로 설치
 * - 그 밖: 안드로이드가 「업데이트할까요?」 창을 띄운다 (학생이 「업데이트」를 눌러야 함)
 * 서명 키가 같아야만 설치되므로, 다른 사람이 만든 APK 로는 바뀌지 않는다.
 */
object Updater {
    private const val TAG = "StudyMate.Update"
    private const val CHECK_EVERY = 3 * 60 * 60_000L
    private const val NOTIFY_ID = 7101
    const val ACTION_STATUS = "com.studymate.student.UPDATE_STATUS"
    private val scope = CoroutineScope(SupervisorJob() + Dispatchers.IO)
    @Volatile private var running = false

    @Serializable
    data class Info(val versionCode: Int = 0, val versionName: String = "", val sha256: String = "", val size: Long = 0)

    fun enabled() = BuildConfig.UPDATE_BASE.isNotBlank()

    /** 설치 권한이 있는지 (기기 소유자면 필요 없음) */
    fun canInstall(ctx: Context) = Protect.isDeviceOwner(ctx) || ctx.packageManager.canRequestPackageInstalls()

    fun permissionIntent(ctx: Context) =
        Intent(Settings.ACTION_MANAGE_UNKNOWN_APP_SOURCES, Uri.parse("package:${ctx.packageName}"))

    fun maybeCheck(ctx: Context, force: Boolean = false) {
        if (!enabled() || running) return
        val now = Clock.now()
        if (!force && now - Store.current.updateCheckedAt in 0 until CHECK_EVERY) return
        running = true
        val app = ctx.applicationContext
        scope.launch {
            try {
                check(app)
            } catch (e: Exception) {
                Log.w(TAG, "업데이트 확인 실패", e)
                // 틱(20초)마다 다시 묻지 않게 15분 뒤에
                Store.update { it.copy(updateError = Flows.friendly(e), updateCheckedAt = maxOf(it.updateCheckedAt, now - CHECK_EVERY + 15 * 60_000)) }
            } finally {
                running = false
            }
        }
    }

    private fun check(ctx: Context) {
        val info = AppJson.decodeFromString<Info>(String(get(BuildConfig.UPDATE_BASE + "version.json", 64 * 1024), Charsets.UTF_8))
        val newer = info.versionCode > BuildConfig.VERSION_CODE && info.sha256.length == 64 && info.size > 0
        Store.update {
            it.copy(
                updateCheckedAt = Clock.now(),
                updateAvailable = if (newer) info.versionName else "",
                updateError = "",
            )
        }
        val dir = File(ctx.filesDir, "update").apply { mkdirs() }
        if (!newer) {
            dir.listFiles()?.forEach { it.delete() }
            return
        }
        val apk = File(dir, "studymate-${info.versionCode}.apk")
        if (!apk.exists() || sha256(apk) != info.sha256.lowercase()) {
            dir.listFiles()?.forEach { it.delete() }
            val part = File(dir, "download.part")
            download(BuildConfig.UPDATE_BASE + "studymate-student.apk", part, info.size)
            if (part.length() != info.size || sha256(part) != info.sha256.lowercase()) {
                part.delete()
                throw IllegalStateException("받은 파일이 손상됐어요")
            }
            part.renameTo(apk)
        }
        if (!canInstall(ctx)) {
            Log.i(TAG, "설치 권한이 없어서 기다려요")
            notify(ctx, "📲 스터디메이트 새 버전 ${info.versionName}", "앱을 열고 「업데이트 허용」을 눌러 주세요.", Notifier.openAppIntent(ctx, NOTIFY_ID))
            return
        }
        install(ctx, apk)
    }

    /** 받아 둔 새 버전을 설치한다 (홈 화면 버튼에서도 부른다) */
    fun installPending(ctx: Context) {
        val app = ctx.applicationContext
        scope.launch {
            val apk = File(app.filesDir, "update").listFiles()?.firstOrNull { it.name.endsWith(".apk") }
            if (apk == null) {
                maybeCheck(app, force = true)
                return@launch
            }
            try {
                install(app, apk)
            } catch (e: Exception) {
                Log.w(TAG, "설치 실패", e)
                Store.update { it.copy(updateError = Flows.friendly(e)) }
            }
        }
    }

    private fun install(ctx: Context, apk: File) {
        val pi = ctx.packageManager.packageInstaller
        val params = PackageInstaller.SessionParams(PackageInstaller.SessionParams.MODE_FULL_INSTALL).apply {
            setAppPackageName(ctx.packageName)
            if (Build.VERSION.SDK_INT >= 31) setRequireUserAction(PackageInstaller.SessionParams.USER_ACTION_NOT_REQUIRED)
        }
        val id = pi.createSession(params)
        pi.openSession(id).use { s ->
            s.openWrite("base.apk", 0, apk.length()).use { out ->
                apk.inputStream().use { it.copyTo(out) }
                s.fsync(out)
            }
            val i = Intent(ctx, UpdateReceiver::class.java).setAction(ACTION_STATUS)
            val flags = PendingIntent.FLAG_UPDATE_CURRENT or (if (Build.VERSION.SDK_INT >= 31) PendingIntent.FLAG_MUTABLE else 0)
            s.commit(PendingIntent.getBroadcast(ctx, id, i, flags).intentSender)
        }
        Log.i(TAG, "설치 요청: ${apk.name}")
    }

    fun notify(ctx: Context, title: String, text: String, open: PendingIntent) {
        val n = NotificationCompat.Builder(ctx, Notifier.CH_SCHEDULE)
            .setSmallIcon(R.drawable.ic_stat)
            .setContentTitle(title)
            .setContentText(text)
            .setStyle(NotificationCompat.BigTextStyle().bigText(text))
            .setPriority(NotificationCompat.PRIORITY_HIGH)
            .setAutoCancel(true)
            .setContentIntent(open)
            .build()
        try {
            NotificationManagerCompat.from(ctx).notify(NOTIFY_ID, n)
        } catch (_: SecurityException) {
        }
    }

    private fun open(url: String): HttpURLConnection {
        val c = URL(url).openConnection() as HttpURLConnection
        c.connectTimeout = 20_000
        c.readTimeout = 60_000
        c.instanceFollowRedirects = true
        c.setRequestProperty("Cache-Control", "no-cache")
        if (c.responseCode != 200) {
            c.disconnect()
            throw IllegalStateException("HTTP ${c.responseCode}")
        }
        return c
    }

    private fun get(url: String, limit: Int): ByteArray =
        ByteArrayOutputStream().also { fetch(url, it, limit.toLong()) }.toByteArray()

    private fun download(url: String, dst: File, size: Long) = dst.outputStream().use { fetch(url, it, size) }

    private fun fetch(url: String, out: OutputStream, size: Long) {
        val c = open(url)
        try {
            c.inputStream.use { inp ->
                val buf = ByteArray(64 * 1024)
                var total = 0L
                while (true) {
                    val n = inp.read(buf)
                    if (n < 0) break
                    total += n
                    if (total > size) throw IllegalStateException("파일이 너무 커요")
                    out.write(buf, 0, n)
                }
            }
        } finally {
            c.disconnect()
        }
    }

    private fun sha256(f: File): String {
        val md = MessageDigest.getInstance("SHA-256")
        f.inputStream().use { s ->
            val buf = ByteArray(64 * 1024)
            while (true) {
                val n = s.read(buf)
                if (n < 0) break
                md.update(buf, 0, n)
            }
        }
        return md.digest().joinToString("") { "%02x".format(it) }
    }
}

/** 설치 결과. 안드로이드가 확인 창이 필요하다고 하면 그 창을 띄운다 */
class UpdateReceiver : BroadcastReceiver() {
    override fun onReceive(ctx: Context, intent: Intent) {
        when (val status = intent.getIntExtra(PackageInstaller.EXTRA_STATUS, PackageInstaller.STATUS_FAILURE)) {
            PackageInstaller.STATUS_PENDING_USER_ACTION -> {
                @Suppress("DEPRECATION")
                val confirm = (if (Build.VERSION.SDK_INT >= 33) intent.getParcelableExtra(Intent.EXTRA_INTENT, Intent::class.java)
                else intent.getParcelableExtra(Intent.EXTRA_INTENT)) ?: return
                confirm.addFlags(Intent.FLAG_ACTIVITY_NEW_TASK)
                try {
                    ctx.startActivity(confirm)
                } catch (_: Exception) {
                }
                // 화면에 못 띄웠을 때를 위해 알림도 남긴다
                val pi = PendingIntent.getActivity(ctx, 7102, confirm, PendingIntent.FLAG_UPDATE_CURRENT or PendingIntent.FLAG_IMMUTABLE)
                Updater.notify(ctx, "📲 스터디메이트 업데이트", "「업데이트」를 눌러 새 버전을 설치해 주세요.", pi)
            }
            PackageInstaller.STATUS_SUCCESS -> Log.i("StudyMate.Update", "업데이트 설치됨")
            else -> {
                val msg = intent.getStringExtra(PackageInstaller.EXTRA_STATUS_MESSAGE) ?: "설치 실패 ($status)"
                Log.w("StudyMate.Update", msg)
                Store.update { it.copy(updateError = msg) }
            }
        }
    }
}
