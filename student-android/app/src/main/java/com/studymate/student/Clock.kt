package com.studymate.student

import android.content.Context
import android.os.SystemClock
import android.provider.Settings
import java.time.Instant
import java.time.LocalDate
import java.time.ZoneId
import kotlin.math.abs

/**
 * 학생이 태블릿 시계를 바꿔서 일정을 속이지 못하게, 서버 시간을 기준으로 삼는다.
 * 서버 응답의 Date 헤더를 받은 순간과 SystemClock.elapsedRealtime()(부팅 후 흐른 시간, 사용자가 못 바꿈)을
 * 같이 저장해 두고, 지금 시각 = 서버 시각 + 그 뒤로 흐른 시간 으로 계산한다.
 */
object Clock {
    /** 두 사람 다 한국에 있으므로 시간대를 고정한다 (태블릿 시간대를 바꿔도 소용없게). */
    val ZONE: ZoneId = ZoneId.of("Asia/Seoul")

    private const val PREFS = "clock"
    @Volatile private var anchorServer = 0L
    @Volatile private var anchorElapsed = 0L
    @Volatile private var anchorBoot = -1
    private var prefs: android.content.SharedPreferences? = null
    private var bootCount = -2
    /** 껐다 켠 뒤 아직 서버 시간을 못 받았을 때: 끄기 전에 마지막으로 본 서버 시각. 지금은 그보다 뒤일 수밖에 없다 */
    private var floor = 0L

    fun restore(ctx: Context) {
        val p = ctx.getSharedPreferences(PREFS, Context.MODE_PRIVATE)
        prefs = p
        bootCount = try {
            Settings.Global.getInt(ctx.contentResolver, Settings.Global.BOOT_COUNT)
        } catch (e: Settings.SettingNotFoundException) {
            -2
        }
        val boot = p.getInt("boot", -1)
        if (boot == bootCount && bootCount >= 0) {
            anchorServer = p.getLong("server", 0)
            anchorElapsed = p.getLong("elapsed", 0)
            anchorBoot = boot
        } else {
            floor = p.getLong("server", 0)
        }
    }

    fun onServerTime(serverMs: Long) {
        val el = SystemClock.elapsedRealtime()
        // Date 헤더는 초 단위라서 1초 넘게 바뀔 때만 저장. 껐다 켰을 때의 하한(floor)이 오래된 값이 되지 않게 10분마다도 저장한다
        if (anchorServer != 0L && abs(estimate(el) - serverMs) < 1500 && el - anchorElapsed < 10 * 60_000) return
        anchorServer = serverMs
        anchorElapsed = el
        anchorBoot = bootCount
        prefs?.edit()?.putLong("server", serverMs)?.putLong("elapsed", el)?.putInt("boot", bootCount)?.apply()
    }

    private fun estimate(el: Long) = anchorServer + (el - anchorElapsed)

    /** 지금 시각(epoch ms). 기기 시계가 2분 넘게 틀리면 서버 기준 시각을 쓴다. */
    fun now(): Long {
        val sys = System.currentTimeMillis()
        if (anchorServer == 0L) return maxOf(sys, floor + SystemClock.elapsedRealtime())
        val est = estimate(SystemClock.elapsedRealtime())
        return if (abs(est - sys) > 120_000) est else sys
    }

    /** 기기 시계 - 서버 시계 (초). 모르면 0 */
    fun skewSec(): Long {
        if (anchorServer == 0L) return 0
        return (System.currentTimeMillis() - estimate(SystemClock.elapsedRealtime())) / 1000
    }

    fun today(now: Long = now()): LocalDate = Instant.ofEpochMilli(now).atZone(ZONE).toLocalDate()
    fun dayStart(d: LocalDate): Long = d.atStartOfDay(ZONE).toInstant().toEpochMilli()
    fun minuteOfDay(now: Long = now()): Int = ((now - dayStart(today(now))) / 60_000).toInt()

    fun hhmm(ms: Long): String {
        val t = Instant.ofEpochMilli(ms).atZone(ZONE)
        return "%02d:%02d".format(t.hour, t.minute)
    }

    fun autoTimeOn(ctx: Context): Boolean = try {
        Settings.Global.getInt(ctx.contentResolver, Settings.Global.AUTO_TIME) == 1
    } catch (e: Settings.SettingNotFoundException) {
        true
    }
}
