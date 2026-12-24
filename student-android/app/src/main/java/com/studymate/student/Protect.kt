package com.studymate.student

import android.app.ActivityManager
import android.app.AlarmManager
import android.app.admin.DevicePolicyManager
import android.content.ComponentName
import android.content.Context
import android.content.Intent
import android.content.pm.ApplicationInfo
import android.content.pm.PackageManager
import android.net.Uri
import android.os.Build
import android.os.PowerManager
import android.os.SystemClock
import android.os.UserManager
import android.provider.Settings
import android.util.Log
import android.view.inputmethod.InputMethodManager
import androidx.core.app.NotificationManagerCompat
import com.studymate.core.AiFeatures
import com.studymate.core.Engine
import com.studymate.core.Protections
import com.studymate.core.ScheduleItem
import java.util.concurrent.ConcurrentHashMap

/** 보호 기능(권한) 확인과 설정 화면 열기. */
object Protect {
    fun admin(ctx: Context) = ComponentName(ctx, AdminReceiver::class.java)
    private fun dpm(ctx: Context) = ctx.getSystemService(DevicePolicyManager::class.java)

    fun check(ctx: Context): Protections {
        val pm = ctx.getSystemService(PowerManager::class.java)
        val am = ctx.getSystemService(AlarmManager::class.java)
        return Protections(
            accessibility = accessibilityOn(ctx) && !accessibilityStuck(ctx),
            deviceAdmin = dpm(ctx).isAdminActive(admin(ctx)),
            overlay = Settings.canDrawOverlays(ctx),
            notifications = NotificationManagerCompat.from(ctx).areNotificationsEnabled(),
            exactAlarm = Build.VERSION.SDK_INT < 31 || am.canScheduleExactAlarms(),
            batteryOptIgnored = pm.isIgnoringBatteryOptimizations(ctx.packageName),
            deviceOwner = isDeviceOwner(ctx),
            autoTime = Clock.autoTimeOn(ctx),
        )
    }

    /** 관리 강도마다 꼭 필요한 권한. 강하게: 전부 / 약하게: 앱 감시·경고 화면·알림 / 과외용: 알림만 */
    fun requiredOk(p: Protections, mode: String = com.studymate.core.Modes.STRONG) = when (mode) {
        com.studymate.core.Modes.TUTOR -> p.notifications
        com.studymate.core.Modes.WEAK -> p.accessibility && p.overlay && p.notifications
        else -> p.accessibility && p.deviceAdmin && p.overlay && p.notifications
    }

    /** 컴퓨터를 이어서 지킴이를 끄거나 권한을 뺄 수 있는 상태 */
    fun debugging(ctx: Context) = listOf(Settings.Global.ADB_ENABLED, "adb_wifi_enabled").any {
        try {
            Settings.Global.getInt(ctx.contentResolver, it, 0) != 0
        } catch (e: SecurityException) {
            false
        }
    }

    fun accessibilityOn(ctx: Context): Boolean {
        val me = ComponentName(ctx, GuardAccessibilityService::class.java)
        val enabled = Settings.Secure.getString(ctx.contentResolver, Settings.Secure.ENABLED_ACCESSIBILITY_SERVICES) ?: return false
        return enabled.split(':').any { ComponentName.unflattenFromString(it) == me }
    }

    /** 설정에는 켜져 있는데 서비스가 안 도는 상태 (기기 오류나 강제 종료). 앱이 새로 뜨면 1분은 다시 붙기를 기다린다 */
    fun accessibilityStuck(ctx: Context) = accessibilityOn(ctx) && GuardAccessibilityService.instance == null &&
        SystemClock.elapsedRealtime() - GuardAccessibilityService.goneAt > 60_000 &&
        (Build.VERSION.SDK_INT < 31 || ctx.getSystemService(UserManager::class.java).isUserForeground)

    fun screenOff(ctx: Context) = try {
        dpm(ctx).lockNow()
    } catch (e: SecurityException) {
        Log.w("StudyMate", "기기 관리자가 꺼져 있어서 화면을 못 끈다")
    }

    fun isDeviceOwner(ctx: Context) = dpm(ctx).isDeviceOwnerApp(ctx.packageName)

    // ---- 설정 화면 열기 ----
    fun accessibilitySettings() = Intent(Settings.ACTION_ACCESSIBILITY_SETTINGS)
    fun appDetails(ctx: Context) = Intent(Settings.ACTION_APPLICATION_DETAILS_SETTINGS, Uri.parse("package:${ctx.packageName}"))
    fun overlaySettings(ctx: Context) = Intent(Settings.ACTION_MANAGE_OVERLAY_PERMISSION, Uri.parse("package:${ctx.packageName}"))
    fun batterySettings(ctx: Context) =
        Intent(Settings.ACTION_REQUEST_IGNORE_BATTERY_OPTIMIZATIONS, Uri.parse("package:${ctx.packageName}"))
    fun exactAlarmSettings(ctx: Context) =
        if (Build.VERSION.SDK_INT >= 31) Intent(Settings.ACTION_REQUEST_SCHEDULE_EXACT_ALARM, Uri.parse("package:${ctx.packageName}")) else appDetails(ctx)
    fun adminRequest(ctx: Context) = Intent(DevicePolicyManager.ACTION_ADD_DEVICE_ADMIN)
        .putExtra(DevicePolicyManager.EXTRA_DEVICE_ADMIN, admin(ctx))
        .putExtra(
            DevicePolicyManager.EXTRA_ADD_EXPLANATION,
            "켜 두면 스터디메이트를 함부로 지울 수 없어요. 끄면 선생님에게 바로 알림이 가요.",
        )
    fun dateSettings() = Intent(Settings.ACTION_DATE_SETTINGS)
    fun wifiPanel() = if (Build.VERSION.SDK_INT >= 29) Intent(Settings.Panel.ACTION_INTERNET_CONNECTIVITY) else Intent(Settings.ACTION_WIFI_SETTINGS)

    // ---- 기기 소유자(강력 잠금) 모드 ----

    /** 기기 소유자일 때 한 번씩: 잠금 모드 허용, 삭제 막기, 안전 모드 막기, 게스트·다른 사용자 추가 막기 */
    fun applyOwnerPolicies(ctx: Context) {
        if (!isDeviceOwner(ctx)) return
        val d = dpm(ctx)
        val a = admin(ctx)
        try {
            d.setLockTaskPackages(a, arrayOf(ctx.packageName))
            if (Build.VERSION.SDK_INT >= 28) {
                d.setLockTaskFeatures(a, DevicePolicyManager.LOCK_TASK_FEATURE_GLOBAL_ACTIONS or DevicePolicyManager.LOCK_TASK_FEATURE_KEYGUARD)
            }
            d.setUninstallBlocked(a, ctx.packageName, true)
            d.addUserRestriction(a, UserManager.DISALLOW_SAFE_BOOT)
            d.addUserRestriction(a, UserManager.DISALLOW_ADD_USER)
        } catch (e: SecurityException) {
            Log.w("StudyMate", "owner policy", e)
        }
    }

    /** 기기 소유자 해제 (보호자 PIN 확인 후에만 부른다) */
    fun releaseOwner(ctx: Context) {
        if (!isDeviceOwner(ctx)) return
        val d = dpm(ctx)
        val a = admin(ctx)
        try {
            setSuspended(ctx, Store.current.suspended, false)
            d.setUninstallBlocked(a, ctx.packageName, false)
            d.clearUserRestriction(a, UserManager.DISALLOW_SAFE_BOOT)
            d.clearUserRestriction(a, UserManager.DISALLOW_ADD_USER)
            d.setLockTaskPackages(a, arrayOf())
            @Suppress("DEPRECATION")
            d.clearDeviceOwnerApp(ctx.packageName)
        } catch (e: SecurityException) {
            Log.w("StudyMate", "release owner", e)
        }
    }

    /** 기기 소유자일 때 공부 시간에 딴짓 앱을 아예 못 열게 정지한다. 실패한 목록을 돌려준다. */
    fun setSuspended(ctx: Context, pkgs: List<String>, suspended: Boolean): List<String> {
        if (pkgs.isEmpty() || !isDeviceOwner(ctx)) return emptyList()
        return try {
            dpm(ctx).setPackagesSuspended(admin(ctx), pkgs.toTypedArray(), suspended).toList()
        } catch (e: Exception) {
            Log.w("StudyMate", "suspend", e)
            pkgs
        }
    }

    fun inLockTask(ctx: Context): Boolean =
        ctx.getSystemService(ActivityManager::class.java).lockTaskModeState != ActivityManager.LOCK_TASK_MODE_NONE
}

/** 어떤 앱을 허용/차단할지 판단한다. 접근성 서비스와 동기화 루프가 같이 쓴다. */
object Policy {
    private val ALWAYS_ALLOWED = setOf(
        "android",
        "com.android.systemui",
        "com.android.permissioncontroller",
        "com.google.android.permissioncontroller",
        "com.android.packageinstaller",
        "com.google.android.packageinstaller",
        // 전화(긴급 전화 포함)는 언제나 허용
        "com.android.phone",
        "com.android.server.telecom",
        "com.android.dialer",
        "com.google.android.dialer",
        "com.samsung.android.dialer",
        "com.samsung.android.incallui",
        "com.android.emergency",
        "com.google.android.apps.safetyhub",
    )
    private val SETTINGS_PKGS = setOf("com.android.settings", "com.samsung.android.settings")

    /** types.ts 의 DEFAULT_DISTRACTING_APPS 와 같은 목록 (설정이 비어 있을 때) */
    val DEFAULT_DISTRACTING = listOf(
        "com.google.android.youtube", "com.google.android.apps.youtube.music", "com.instagram.android",
        "com.zhiliaoapp.musically", "com.ss.android.ugc.trill", "com.facebook.katana", "com.twitter.android",
        "com.netflix.mediaclient", "com.discord", "tv.twitch.android.app", "com.nhn.android.webtoon",
        "com.kakao.page", "com.kakao.talk", "com.nhn.android.navercafe", "com.android.chrome",
        "com.sec.android.app.sbrowser", "com.nhn.android.search", "com.roblox.client",
    )

    private val gameCache = ConcurrentHashMap<String, Boolean>()
    @Volatile private var imePkgs: Set<String> = emptySet()
    @Volatile private var imeAt = 0L

    fun isAlwaysAllowed(ctx: Context, pkg: String) = pkg == ctx.packageName || pkg in ALWAYS_ALLOWED

    /** 켜 둔 키보드의 앱인지. 글자판만 봐준다: 키보드 기능을 곁들인 브라우저나 게임도 있다 */
    fun isKeyboard(ctx: Context, pkg: String) = pkg in imePackages(ctx)

    fun isSettings(pkg: String) = pkg in SETTINGS_PKGS

    private fun imePackages(ctx: Context): Set<String> {
        val now = Clock.now()
        if (now - imeAt > 60_000) {
            imePkgs = try {
                ctx.getSystemService(InputMethodManager::class.java).enabledInputMethodList.map { it.packageName }.toSet()
            } catch (e: Exception) {
                imePkgs
            }
            imeAt = now
        }
        return imePkgs
    }

    /** 앱 정보. 보안 폴더처럼 다른 공간에만 깔린 앱도 찾는다 */
    private fun info(ctx: Context, pkg: String): ApplicationInfo? = try {
        ctx.packageManager.getApplicationInfo(pkg, PackageManager.MATCH_UNINSTALLED_PACKAGES)
    } catch (e: PackageManager.NameNotFoundException) {
        null
    }

    fun isGame(ctx: Context, pkg: String): Boolean = gameCache[pkg] ?: info(ctx, pkg)?.let { ai ->
        @Suppress("DEPRECATION")
        // com.android.egg: 설정의 「안드로이드 버전」을 여러 번 누르면 나오는 숨은 게임. 아이콘이 없어서 AI 에게도 안 묻는다
        (ai.category == ApplicationInfo.CATEGORY_GAME || (ai.flags and ApplicationInfo.FLAG_IS_GAME) != 0 || pkg == "com.android.egg").also { gameCache[pkg] = it }
    } ?: false

    /**
     * 보안 폴더·프라이빗 스페이스 같은 숨긴 공간에만 깔린 앱인지. 창은 보이지만 브라우저인지 무엇인지 물어볼 수 없어서
     * 집중 시간에는 선생님이 허용한 것 말고 모두 딴짓으로 본다. 양쪽에 다 깔린 앱은 여느 앱처럼 따진다.
     */
    fun elsewhere(ctx: Context, pkg: String): Boolean {
        val ai = info(ctx, pkg) ?: return ctx.getSystemService(UserManager::class.java).isSystemUser
        return ai.flags and (ApplicationInfo.FLAG_INSTALLED or ApplicationInfo.FLAG_SYSTEM) == 0
    }

    fun distractingList(st: LocalState) = st.settings.distractingApps.ifEmpty { DEFAULT_DISTRACTING }

    private val MAIN_BROWSERS = setOf("com.android.chrome", "com.sec.android.app.sbrowser")
    @Volatile private var browserPkgs: Set<String> = emptySet()
    @Volatile private var browserAt = 0L

    /** 아무 웹 주소나 여는 앱 = 브라우저 */
    private fun browsers(ctx: Context): Set<String> {
        val now = Clock.now()
        if (now - browserAt > 60_000) {
            browserPkgs = try {
                val i = Intent(Intent.ACTION_VIEW, Uri.fromParts("http", "", null)).addCategory(Intent.CATEGORY_BROWSABLE)
                ctx.packageManager.queryIntentActivities(i, PackageManager.MATCH_ALL).map { it.activityInfo.packageName }.toSet()
            } catch (e: Exception) {
                browserPkgs
            }
            browserAt = now
        }
        return browserPkgs
    }

    /** 막을 목록에 있는지. 크롬이나 삼성 인터넷을 막아 두었으면 다른 브라우저도 막는다 (새로 깔아서 유튜브를 보는 길을 막으려고) */
    private fun listed(ctx: Context, st: LocalState, pkg: String): Boolean {
        val list = distractingList(st)
        return pkg in list || (list.any { it in MAIN_BROWSERS } && pkg in browsers(ctx))
    }

    /** 왜 딴짓으로 보는지. null 이면 딴짓 아님. 선생님이 허용한 앱 > 선생님이 막은 앱 > 게임 분류 > 숨긴 공간의 앱 > AI 판단 순서 */
    enum class Why { LIST, GAME, HIDDEN, AI }

    fun distractingWhy(ctx: Context, st: LocalState, pkg: String): Why? {
        val s = st.settings
        if (!s.blockDistractions || pkg in s.allowedApps) return null
        if (listed(ctx, st, pkg)) return Why.LIST
        if (s.blockGames && isGame(ctx, pkg)) return Why.GAME
        if (elsewhere(ctx, pkg)) return Why.HIDDEN
        if (s.aiAppCheck && st.aiApps[pkg]?.entertainment == true) return Why.AI
        return null
    }

    fun isDistracting(ctx: Context, st: LocalState, pkg: String): Boolean = distractingWhy(ctx, st, pkg) != null

    /** 목록에 없는 앱이라 AI에게 물어봐야 하는지 */
    fun needsAiCheck(ctx: Context, st: LocalState, pkg: String): Boolean {
        val s = st.settings
        if (!s.blockDistractions || !s.aiAppCheck || !Remote.hasAi(st, AiFeatures.APPS)) return false
        if (pkg in st.aiApps || pkg in s.allowedApps || listed(ctx, st, pkg)) return false
        if (isAlwaysAllowed(ctx, pkg) || isSettings(pkg) || pkg in homePackages(ctx)) return false
        // 처음부터 깔려 있던 앱은 아이콘이 있는(직접 여는) 것만: 시스템 창·위젯 같은 건 묻지 않는다.
        // 따로 깐 앱은 아이콘이 없어도 묻는다: 아이콘을 숨기고 링크나 바로가기로 여는 앱이 있다
        return try {
            ctx.packageManager.getLaunchIntentForPackage(pkg) != null || info(ctx, pkg)?.let { it.flags and ApplicationInfo.FLAG_SYSTEM == 0 } == true
        } catch (e: Exception) {
            false
        }
    }

    @Volatile private var homePkgs: Set<String> = emptySet()
    @Volatile private var homeAt = 0L

    private fun homePackages(ctx: Context): Set<String> {
        val now = Clock.now()
        if (now - homeAt > 60_000) {
            homePkgs = try {
                val i = Intent(Intent.ACTION_MAIN).addCategory(Intent.CATEGORY_HOME)
                // 새로 깐 홈 화면 앱은 여느 앱처럼 따진다 (홈 기능을 곁들인 게임이나 브라우저도 있다)
                ctx.packageManager.queryIntentActivities(i, 0).map { it.activityInfo }
                    .filter { it.applicationInfo.flags and ApplicationInfo.FLAG_SYSTEM != 0 }.map { it.packageName }.toSet()
            } catch (e: Exception) {
                homePkgs
            }
            homeAt = now
        }
        return homePkgs
    }

    /** 플레이 스토어 분류 (AI에게 힌트로 준다) */
    fun categoryName(ctx: Context, pkg: String): String = when (info(ctx, pkg)?.category) {
        ApplicationInfo.CATEGORY_GAME -> "game"
        ApplicationInfo.CATEGORY_AUDIO -> "audio"
        ApplicationInfo.CATEGORY_VIDEO -> "video"
        ApplicationInfo.CATEGORY_IMAGE -> "image"
        ApplicationInfo.CATEGORY_SOCIAL -> "social"
        ApplicationInfo.CATEGORY_NEWS -> "news"
        ApplicationInfo.CATEGORY_MAPS -> "maps"
        ApplicationInfo.CATEGORY_PRODUCTIVITY -> "productivity"
        else -> ""
    }

    fun locked(st: LocalState, now: Long = Clock.now()) = st.pairing != null && st.lockReasons.isNotEmpty() && now >= st.pinOverrideUntil

    /**
     * 지금 진행 중인 집중 시간 일정: 쉬는 시간 계열(휴식·식사·취침·아픔)이 아닌 모든 일정.
     * 일정이 없는 빈 시간, 면제된 일정, 보호자 PIN 으로 푼 동안은 null. 틱을 기다리지 않고 시계로 바로 계산한다.
     * 시간이 겹치면 공부·퀴즈 일정을 먼저 고른다.
     */
    fun activeFocus(st: LocalState, now: Long = Clock.now()): ScheduleItem? {
        if (now < st.pinOverrideUntil) return null
        val date = Clock.today(now).toString()
        val min = Clock.minuteOfDay(now)
        val sch = st.schedules[date] ?: return null
        val inBlock = sch.items.filter { min >= it.startMin && min < it.endMin && it.endMin > it.startMin }
        // 쉬는 일정과 겹치면 (예: 「점심」 안에 짧은 「단어 암기」) 집중 일정이 이긴다
        return inBlock.filter { it.isFocus }.sortedBy { if (it.kind == "other") 1 else 0 }
            .firstOrNull { Engine.review(st.command, date, it.id)?.status != "exempt" }
    }

    fun appLabel(ctx: Context, pkg: String): String = info(ctx, pkg)?.let { ctx.packageManager.getApplicationLabel(it).toString() } ?: pkg

    /** 기기 소유자 모드에서 정지할 앱: 설정된 딴짓 앱 + (게임 차단이면) 설치된 게임 */
    fun suspendTargets(ctx: Context, st: LocalState): List<String> {
        val pm = ctx.packageManager
        val installed = try {
            pm.getInstalledApplications(0)
        } catch (e: Exception) {
            emptyList()
        }
        val allowed = st.settings.allowedApps.toSet()
        val byAi = if (st.settings.aiAppCheck) st.aiApps.values.filter { it.entertainment }.map { it.app }.toSet() else emptySet()
        return installed.filter { ai ->
            val p = ai.packageName
            p != ctx.packageName && p !in allowed && !isAlwaysAllowed(ctx, p) && !isKeyboard(ctx, p) && (listed(ctx, st, p) || p in byAi ||
                (st.settings.blockGames && (ai.category == ApplicationInfo.CATEGORY_GAME)))
        }.map { it.packageName }.sorted()
    }
}
