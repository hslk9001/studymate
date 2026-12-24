package com.studymate.student

import android.app.ActivityManager
import android.content.Context
import android.content.Intent
import android.content.IntentFilter
import android.media.AudioManager
import android.os.Build
import android.os.BatteryManager
import android.os.PowerManager
import android.os.UserManager
import android.util.Log
import com.studymate.core.AppJson
import com.studymate.core.Command
import com.studymate.core.DeviceStatus
import com.studymate.core.Digest
import com.studymate.core.Engine
import com.studymate.core.Exams
import com.studymate.core.FirestoreException
import com.studymate.core.FirestoreRest
import com.studymate.core.ItemProgress
import com.studymate.core.ItemProgressSummary
import com.studymate.core.LockReason
import com.studymate.core.Modes
import com.studymate.core.Pairing
import com.studymate.core.Schedule
import com.studymate.core.ScheduleItem
import com.studymate.core.Secrets
import com.studymate.core.Settings
import com.studymate.core.Streak
import com.studymate.core.TodaySummary
import com.studymate.core.progressKey
import com.studymate.core.josa
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.SupervisorJob
import kotlinx.coroutines.delay
import kotlinx.coroutines.launch
import kotlinx.coroutines.sync.Mutex
import java.io.File
import java.io.IOException
import java.time.LocalDate

/**
 * 한 번의 "틱": 서버에서 받아오기 → 엔진 돌리기 → 알림/잠금 → 상태 올리기 → 다음 알람 예약.
 * 서비스 루프(20초), 정확한 알람, 화면 켜짐, 앱 화면에서 부른다. 동시에 두 번 돌지 않는다.
 */
object Sync {
    private const val TAG = "StudyMate.Sync"
    private const val MIN = 60_000L
    private val mutex = Mutex()
    private val scope = CoroutineScope(SupervisorJob() + Dispatchers.IO)

    fun kick(ctx: Context, force: Boolean = false, reason: String = "") {
        val app = ctx.applicationContext
        scope.launch { tick(app, force) }
        if (reason.isNotBlank()) Log.d(TAG, "kick: $reason")
    }

    suspend fun tick(ctx: Context, forceFetch: Boolean = false) {
        // 와이파이는 잡히는데 인터넷이 먹통이면 앞 틱이 답을 몇 분씩 기다린다. 그동안 잠그고 푸는 일이 밀리지 않게 5초 뒤에는 아는 것만으로 먼저 판단한다
        var waited = 0
        while (!mutex.tryLock()) {
            if (++waited == 50) guarded { judge(ctx) }
            delay(100)
        }
        try {
            guarded { doTick(ctx, forceFetch) }
        } finally {
            mutex.unlock()
        }
    }

    private fun guarded(f: () -> Unit) {
        try {
            f()
        } catch (e: Exception) {
            Log.w(TAG, "tick 실패", e)
            Store.update { it.copy(lastError = e.message ?: e.javaClass.simpleName) }
        }
    }

    fun input(s: LocalState, now: Long, date: String, dayStart: Long) = Engine.Input(
        now = now,
        dayStart = dayStart,
        date = date,
        settings = s.settings,
        command = s.command,
        schedule = s.schedules[date],
        progress = s.progress,
        pinOverrideUntil = s.pinOverrideUntil,
        previousReasons = s.lockReasons,
        deviceId = s.deviceId,
        mode = s.mode,
    )

    fun inputNow(s: LocalState, now: Long = Clock.now()): Engine.Input {
        val d = Clock.today(now)
        return input(s, now, d.toString(), Clock.dayStart(d))
    }

    private fun doTick(ctx: Context, forceFetch: Boolean) {
        val pairing = Store.current.pairing ?: return
        Outbox.flush(pairing) // 먼저 보내야 방금 바꾼 일과표를 서버 것으로 덮어쓰지 않는다
        val fs = Remote.fs(pairing)
        fetch(fs, forceFetch)
        if (Store.current.deviceId.isNotBlank() && Store.current.deviceId in Store.current.command.revoked) {
            revoked(ctx, pairing)
            return
        }
        judge(ctx)

        // 여기부터는 늦어지거나 실패해도 잠금에는 영향이 없다
        val now = Clock.now()
        val date = Clock.today(now)
        val dk = date.toString()
        uploadStatus(ctx, fs, Store.current, now, dk)
        refreshStreak(fs, Store.current, now, dk)
        dailyDigest(fs, Store.current, now, dk, Clock.dayStart(date))
        Outbox.flush(pairing)
        if (cleanedDay != dk) {
            cleanedDay = dk
            cleanupFiles(date)
        }
        Qna.maybeRefresh(ctx, fs, now)
        Updater.maybeCheck(ctx)
    }

    /** 오래된 파일을 마지막으로 치운 날 (앱을 켤 때마다, 날이 바뀔 때마다 한 번) */
    internal var cleanedDay = ""

    /** 지금 아는 것(일정·명령·기록)으로 잠글지 풀지 정하고 알린다. 인터넷을 쓰지 않는다 */
    @Synchronized
    private fun judge(ctx: Context) {
        if (Store.current.pairing == null) return
        val now = Clock.now()
        val date = Clock.today(now)
        val dk = date.toString()
        val dayStart = Clock.dayStart(date)
        val before = Store.current

        modeChange(ctx, before)
        markSeen(now, dk, dayStart)
        handleForgive(ctx, now, dk, dayStart)

        var out: Engine.Output? = null
        Store.update { s ->
            val o = Engine.run(input(s, now, dk, dayStart))
            out = o
            s.copy(
                progress = prune(o.progress, date),
                seen = s.seen.filterKeys { it.substringBefore('_') >= date.minusDays(8).toString() },
                lockReasons = o.lockReasons,
                softReasons = o.softReasons,
                states = o.states,
                stateDate = dk,
                currentItemId = o.currentItem?.id ?: "",
                activeStudyItemId = o.activeStudyItem?.id ?: "",
                nextWakeAt = o.nextWakeAt,
            )
        }
        val o = out ?: return
        val st = Store.current

        for (a in o.actions) Notifier.action(ctx, a)
        if (o.actions.any { it.openApp }) bringToFront(ctx, "")

        lockTransitions(ctx, before, st, now)
        softTransitions(ctx, before, st, now)
        protections(ctx, st)
        otherUser(ctx, st, now)
        ownerSuspend(ctx, Store.current, now)

        Alarms.schedule(ctx, o.nextWakeAt)
        Notifier.refreshOngoing(ctx)
        // 공부 시간이 되기 전부터 켜 둔 영상도 걸리게 늘 본다. 방금 우리 앱을 앞으로 가져왔으면 화면이 바뀔 틈을 준다
        GuardAccessibilityService.enforceNow(if (Policy.locked(Store.current, now)) 0 else GuardAccessibilityService.SETTLE_MS)
    }

    /**
     * 그날 마지막 일정이 끝나고 30분 뒤 선생님에게 「오늘 정리」를 한 번 보낸다.
     * 같은 사람의 태블릿이 여러 대면 digests/{날짜} 표시를 먼저 남긴 한 대만 보낸다.
     */
    private fun dailyDigest(fs: FirestoreRest, st: LocalState, now: Long, dk: String, dayStart: Long) {
        if (!st.settings.dailyDigest || st.digestSentDate == dk || st.stateDate != dk) return
        val sch = st.schedules[dk] ?: return
        val due = Digest.dueMin(sch) ?: return
        if (now < dayStart + due * MIN) return
        try {
            if (fs.get("digests/$dk") == null) {
                fs.set("digests/$dk", mapOf("by" to st.deviceId), mapOf("at" to now))
                val exams = Exams.upcoming(st.settings.exams, LocalDate.parse(dk))
                val streak = if (st.streakDate == dk) Streak.digestLine(st.streakPast, todayStreakStatus(st, dk)) else null
                val reward = if (st.streakDate == dk) Streak.rewardDigestLine(st.settings.reward, st.streakPast, todayStreakStatus(st, dk)) else null
                // 내일 일과표: 선생님이 방금 넣었을 수도 있으니 서버에서 바로 읽는다 (못 읽으면 이 줄만 뺀다)
                val tomorrow = LocalDate.parse(dk).plusDays(1).toString()
                val tomorrowLine = try {
                    Digest.tomorrowLine(fs.schedule(tomorrow))
                } catch (e: Exception) {
                    null
                }
                val msg = Digest.build(dk, st.settings.studentName, sch, st.states, st.progress, watchApps = st.mode != Modes.TUTOR, exams = exams, extra = listOfNotNull(streak, reward, tomorrowLine))
                if (msg != null) Remote.push(msg.title, msg.body, msg.priority)
            }
            Store.update { it.copy(digestSentDate = dk) }
        } catch (e: IOException) {
            // 인터넷이 없으면 다음 틱에 다시
        }
    }

    /** 오늘 할 일들의 상태로 본 🔥 오늘 (complete | progress | broken | none) */
    fun todayStreakStatus(st: LocalState, dk: String): String {
        val items = st.schedules[dk]?.items.orEmpty().filter { it.isRequired }
        return Streak.todayStatus(items.map { st.states[it.id] ?: "" })
    }

    /** 어제부터 30일을 서버에서 읽어 🔥 연속 기록을 센다 (하루 처음, 선생님이 면제·승인을 바꿨을 때, 3시간마다) */
    private fun refreshStreak(fs: FirestoreRest, st: LocalState, now: Long, dk: String) {
        if (st.streakDate == dk && st.streakRev == st.command.rev && now - st.streakAt < 3 * 3600_000L) return
        val today = LocalDate.parse(dk)
        val dates = (1..Streak.DAYS).map { today.minusDays(it.toLong()).toString() }
        try {
            val schedules = fs.queryIn("schedules", "date", dates, select = listOf("date", "data")).mapNotNull { (id, d) ->
                d.data?.let { runCatching { AppJson.decodeFromString<Schedule>(it) }.getOrNull() }?.let { id to it.bounded() }
            }.toMap()
            val subs = fs.queryIn("submissions", "date", dates, select = listOf("date", "itemId", "status")).map { (_, d) ->
                Streak.SubLite(d.strings["date"] ?: "", d.strings["itemId"] ?: "", d.strings["status"] ?: "")
            }
            val past = Streak.past(dates.map { Streak.dayResult(it, schedules[it], subs, st.command.reviews, dk, 0) })
            Store.update { it.copy(streakPast = past, streakDate = dk, streakAt = now, streakRev = st.command.rev) }
        } catch (e: IOException) {
            // 다음 틱에 다시. 기록이 너무 많아 못 읽은 것이면 틱마다 되풀이하지 않는다
            if ((e as? FirestoreException)?.code == 413) Store.update { it.copy(streakPast = 0, streakDate = dk, streakAt = now, streakRev = st.command.rev) }
        }
    }

    // ---------------------------------------------------------------- 받아오기

    private fun fetch(fs: FirestoreRest, force: Boolean) {
        val st = Store.current
        val now = Clock.now()
        val today = Clock.today(now)
        val dk = today.toString()
        val tk = today.plusDays(1).toString()
        try {
            // 명령이 망가졌거나 사라졌으면 마지막 것을 지킨다. 빈 명령으로 보면 선생님이 건 잠금이 풀린다
            val cmd = fs.getJson<Command>("config/command") ?: st.command
            reportOddEdit(st, cmd, now)
            val full = force || cmd.rev != st.command.rev || now - st.lastFetchAt > 10 * MIN || st.fetchedDate != dk
            if (!full) {
                Store.update { it.copy(command = cmd, lastSyncOk = now, lastError = "") }
                return
            }
            // 운영자가 막은 공간이면(서비스 모드) 연결이 끊긴 것과 똑같이 멈춘다
            if (fs.get("config/meta")?.strings?.containsKey("blocked") == true) {
                Store.update { it.copy(command = cmd.copy(revoked = cmd.revoked + st.deviceId)) }
                return
            }
            val settings = fs.getJson<Settings>("config/settings")
            val secrets = fs.getJson<Secrets>("config/secrets")
            val todaySch = fs.schedule(dk)
            val tomorrowSch = fs.schedule(tk)
            // 선생님이 저장하면 명령 번호가 꼭 오른다. 번호는 그대로인데 일정만 느슨해졌으면 다른 곳에서 바꾼 것이다
            val odd = if (st.strong && cmd.rev == st.command.rev) Engine.weakened(st.schedules[dk], todaySch) + Engine.weakened(st.schedules[tk], tomorrowSch) else emptyList()
            Store.update { s ->
                s.copy(
                    oddEdit = if (odd.isEmpty()) s.oddEdit else odd.take(5).joinToString("\n") + if (odd.size > 5) "\n외 ${odd.size - 5}개" else "",
                    oddEditAt = if (odd.isEmpty()) s.oddEditAt else now,
                    command = cmd,
                    settings = settings ?: s.settings,
                    secrets = secrets ?: s.secrets,
                    schedules = buildMap {
                        todaySch?.let { put(dk, it) }
                        tomorrowSch?.let { put(tk, it) }
                    },
                    fetchedDate = dk,
                    lastFetchAt = now,
                    lastSyncOk = now,
                    lastError = "",
                )
            }
        } catch (e: Exception) { // 받은 것이 망가져 있어도 여기서 끝낸다. 밖으로 나가면 잠금 판단까지 건너뛴다
            Log.w(TAG, "받아오기 실패", e)
            Store.update { it.copy(lastError = Flows.friendly(e)) }
        }
    }

    /** 연결 코드를 뜯어내서 일정을 몰래 비우는 것을 알린다. 선생님 앱은 일정을 쓰고 나서 번호를 올리니, 그 사이에 읽었을 수 있어 2분 기다려 본다 */
    private fun reportOddEdit(st: LocalState, cmd: Command, now: Long) {
        if (st.oddEdit.isBlank()) return
        val byTeacher = cmd.rev != st.command.rev
        if (!byTeacher && now - st.oddEditAt < 2 * MIN) return
        Store.update { it.copy(oddEdit = "") }
        if (byTeacher) return
        Remote.event("tamper", "선생님 앱이 아닌 곳에서 일정이 바뀌었어요: ${st.oddEdit.replace("\n", ", ")}", now = now)
        Remote.push("⚠️ ${st.settings.studentName}: 다른 곳에서 일정이 바뀌었어요", "없어졌거나 느슨해진 일정\n${st.oddEdit}\n학생이 앱에서 고친 게 아니면 설정 → 기기 → 「연결 코드 새로 만들기」를 눌러 주세요.", 4)
    }

    /** 이 기기가 일정이 끝난 뒤에야 알게 된 경우(늦게 연결, 선생님이 나중에 추가)는 그 일정으로 잠그지 않는다. */
    private fun markSeen(now: Long, dk: String, dayStart: Long) {
        Store.update { s ->
            val items = s.schedules[dk]?.items ?: return@update s
            var seen = s.seen
            var progress = s.progress
            var changed = false
            for (item in items) {
                val key = progressKey(dk, item.id)
                if (key in seen) continue
                seen = seen + (key to now)
                changed = true
                if (item.isRequired && item.endMin > 0 && now >= dayStart + item.endMin * MIN) {
                    val p = progress[key] ?: ItemProgress(date = dk, itemId = item.id)
                    progress = progress + (key to p.copy(forgiven = true, notifiedStart = true, notifiedBeforeEnd = true, notifiedEnd = true))
                }
            }
            if (changed) s.copy(seen = seen, progress = progress) else s
        }
    }

    private fun handleForgive(ctx: Context, now: Long, dk: String, dayStart: Long) {
        val st = Store.current
        if (st.lastForgiveRev < 0) {
            Store.update { it.copy(lastForgiveRev = it.command.forgiveRev) }
            return
        }
        if (st.command.forgiveRev > st.lastForgiveRev) {
            Store.update { s -> s.copy(progress = Engine.forgive(input(s, now, dk, dayStart)), lastForgiveRev = s.command.forgiveRev) }
            Notifier.simple(ctx, 3, "🔓 ${josa(st.settings.managerName, "이", "가")} 잠금을 풀어줬어요", "남은 일정도 잘 해 보자!")
        }
    }

    private fun prune(p: Map<String, ItemProgress>, today: LocalDate): Map<String, ItemProgress> {
        val min = today.minusDays(8).toString()
        return p.filterValues { it.date.isBlank() || it.date >= min }
    }

    private fun cleanupFiles(today: LocalDate) {
        val cutoff = Clock.dayStart(today.minusDays(1)) // 그날 퀴즈를 만들 때만 쓴다
        Store.photosDir.listFiles()?.forEach { if (it.lastModified() < cutoff) it.delete() }
        Store.update { s -> s.copy(hashes = s.hashes.filter { it.at >= Clock.dayStart(today.minusDays(30)) }.takeLast(300)) }
    }

    // ---------------------------------------------------------------- 잠금

    fun describe(r: LockReason, s: Settings): String = when (r.type) {
        "manual" -> "${josa(s.managerName, "이", "가")} 잠갔어요" + if (r.message.isNotBlank()) ": ${r.message}" else ""
        "missing_photo" -> "「${r.title}」 인증 사진을 안 냈어요"
        "quiz" -> "「${r.title}」 복습 퀴즈를 안 풀었어요"
        "rejected" -> "${josa(s.managerName, "이", "가")} 「${r.title}」 사진을 반려했어요" + if (r.message.isNotBlank()) ": ${r.message}" else ""
        "escalated" -> "「${r.title}」 사진이 AI 확인을 ${s.maxRetakes + 1}번 통과 못 해서 ${josa(s.managerName, "이", "가")} 확인해야 해요"
        "distraction" -> r.message.ifBlank { "「${r.title}」 시간에 딴짓 앱을 너무 많이 열었어요" }
        else -> r.title.ifBlank { r.type }
    }

    private fun lockTransitions(ctx: Context, before: LocalState, after: LocalState, now: Long) {
        val s = after.settings
        val prevKeys = before.lockReasons.map { it.type + ":" + it.itemId }.toSet()
        val added = after.lockReasons.filter { (it.type + ":" + it.itemId) !in prevKeys }
        if (added.isNotEmpty()) {
            val text = added.joinToString("\n") { describe(it, s) }
            Remote.event("lock", text, mapOf("reasons" to AppJson.encodeToString(added)), now)
            val onlyManual = added.all { it.type == "manual" }
            Remote.push(
                if (onlyManual) "🔒 ${s.studentName} 태블릿을 잠갔어요" else "🔒 ${s.studentName} 태블릿이 잠겼어요",
                text,
                priority = if (onlyManual) 2 else 4,
            )
            if (before.lockReasons.isEmpty()) Notifier.simple(ctx, 2, "🔒 태블릿이 잠겼어요", text, urgent = true)
            bringToFront(ctx, "")
        }
        if (before.lockReasons.isNotEmpty() && after.lockReasons.isEmpty()) {
            val byPin = now < after.pinOverrideUntil
            val why = if (byPin) "보호자 PIN" else "할 일을 끝냈거나 ${josa(s.managerName, "이", "가")} 풀어줌"
            Remote.event("unlock", "잠금이 풀렸어요 ($why)", now = now)
            if (!byPin) Remote.push("🔓 ${s.studentName} 태블릿 잠금 풀림", why, priority = 2)
        }
    }

    /** 약하게·과외용: 잠그지 않고, 강하게였다면 잠갔을 일을 선생님한테 알려 주기만 한다 */
    private fun softTransitions(ctx: Context, before: LocalState, after: LocalState, now: Long) {
        val s = after.settings
        val prevKeys = before.softReasons.map { it.type + ":" + it.itemId }.toSet()
        val added = after.softReasons.filter { (it.type + ":" + it.itemId) !in prevKeys }
        if (added.isEmpty()) return
        val text = added.joinToString("\n") { describe(it, s) }
        Remote.event("report", text, mapOf("reasons" to AppJson.encodeToString(added), "mode" to after.mode), now)
        Remote.push("📣 ${s.studentName} 알림 (${Modes.label(after.mode)})", text, priority = 3)
        Notifier.simple(ctx, 2, "📣 ${s.managerName}에게 알렸어요", text)
    }

    /** 선생님이 관리 강도를 바꿨을 때: 정지해 둔 앱을 풀고, 학생에게 알려 준다 */
    private fun modeChange(ctx: Context, before: LocalState) {
        val mode = before.mode
        if (before.appliedMode == mode) return
        if (before.appliedMode.isNotBlank()) {
            if (mode != Modes.STRONG && before.suspended.isNotEmpty()) Protect.setSuspended(ctx, before.suspended, false)
            Notifier.simple(ctx, 3, "관리 방식이 「${Modes.label(mode)}」(으)로 바뀌었어요", Modes.help(mode))
            Remote.event("mode", "관리 방식: ${Modes.label(before.appliedMode)} → ${Modes.label(mode)}")
        }
        Store.update {
            if (mode != Modes.STRONG) it.copy(appliedMode = mode, suspended = emptyList(), suspendedFor = "") else it.copy(appliedMode = mode)
        }
        if (mode != Modes.STRONG) GuardAccessibilityService.enforceNow()
    }

    fun bringToFront(ctx: Context, blockedPkg: String) {
        val i = Intent(ctx, MainActivity::class.java)
            .addFlags(Intent.FLAG_ACTIVITY_NEW_TASK or Intent.FLAG_ACTIVITY_SINGLE_TOP or Intent.FLAG_ACTIVITY_REORDER_TO_FRONT)
        if (blockedPkg.isNotBlank()) i.putExtra(MainActivity.EXTRA_BLOCKED, blockedPkg)
        try {
            ctx.startActivity(i)
        } catch (e: Exception) {
            Log.w(TAG, "화면 띄우기 실패: ${e.message}")
        }
    }

    /**
     * 잠긴 채로 접근성 서비스가 꺼지면(「와이파이 연결」로 설정에 들어가 끌 수 있다) 잠금 화면을 자꾸 도로 띄운다. 그러고 있으면 true.
     * 띄울 수 없거나(「다른 앱 위에 표시」까지 껐다) 화면을 나눠 쓰면 화면을 꺼 버린다.
     * 무엇이 떠 있는지는 알 수 없어서, 급한 전화는 걸 수 있게 틈을 두고 통화 중에는 내버려 둔다
     */
    internal fun holdLock(ctx: Context): Boolean {
        val st = Store.current
        val now = Clock.now()
        if (!st.setupDone || !Policy.locked(st, now) || GuardAccessibilityService.instance != null) return false
        val me = ActivityManager.RunningAppProcessInfo().also { ActivityManager.getMyMemoryState(it) }
        val calling = ctx.getSystemService(AudioManager::class.java).mode != AudioManager.MODE_NORMAL
        val alone = me.importance <= ActivityManager.RunningAppProcessInfo.IMPORTANCE_FOREGROUND && !MainActivity.split
        if (alone || calling || now < st.settingsAllowedUntil || !ctx.getSystemService(PowerManager::class.java).isInteractive) return true
        if (MainActivity.split || !android.provider.Settings.canDrawOverlays(ctx)) Protect.screenOff(ctx) else bringToFront(ctx, "")
        return true
    }

    // ---------------------------------------------------------------- 딴짓 / 보호 기능

    /**
     * 집중 시간에 오락 앱을 열려고 했을 때. 기기가 먼저 경고하고(선생님한테 알림 없음, 기록만),
     * 잠금 기준에 닿으면 엔진이 잠그고 lockTransitions 가 선생님한테 알린다.
     */
    fun onDistraction(ctx: Context, pkg: String, item: ScheduleItem, why: Policy.Why = Policy.Why.LIST) {
        if (!Store.current.monitors) return
        val now = Clock.now()
        val dk = Clock.today(now).toString()
        val key = progressKey(dk, item.id)
        val label = Policy.appLabel(ctx, pkg)
        var count = -1
        Store.update { s ->
            val p = s.progress[key] ?: ItemProgress(date = dk, itemId = item.id)
            val np = Engine.recordDistraction(p, now, label) ?: return@update s
            count = np.distractions
            s.copy(progress = s.progress + (key to np))
        }
        if (count > 0) {
            val s = Store.current.settings
            val locks = Engine.distractionLocks(s, count)
            val warns = Engine.warningsBeforeLock(s)
            val strong = Store.current.strong
            val step = when {
                locks && !strong -> "📣 ${count}번째라 ${s.managerName}에게 알림 (잠금 없음)"
                locks -> "🔒 ${count}번째라 잠금"
                warns < 0 -> "⚠️ 경고 (${count}번째, 잠금은 꺼져 있음)"
                else -> "⚠️ 경고 $count/$warns"
            }
            val ai = when (why) {
                Policy.Why.AI -> Store.current.aiApps[pkg]?.let { " · AI 판단: ${it.reason}" } ?: " · AI 판단"
                Policy.Why.GAME -> " · 게임"
                Policy.Why.HIDDEN -> " · 보안 폴더 같은 숨긴 공간의 앱"
                Policy.Why.LIST -> ""
            }
            Remote.event(
                "distraction",
                "「${item.title}」 시간에 $label 열려고 함 — $step$ai",
                buildMap {
                    put("pkg", pkg)
                    put("itemId", item.id)
                    put("count", count.toString())
                    put("why", why.name.lowercase())
                    if (locks && strong) put("locked", "true") else put("warn", count.toString())
                },
                now,
            )
            kick(ctx)
        }
    }

    fun reportTamper(ctx: Context, text: String) {
        val s = Store.current.settings
        Remote.event("tamper", text)
        Remote.push("⚠️ ${s.studentName} 태블릿 보호 기능 꺼짐", text, priority = 5)
        kick(ctx)
    }

    private fun protections(ctx: Context, st: LocalState) {
        val p = Protect.check(ctx)
        val old = st.protections
        if (st.protectionsKnown && st.setupDone && st.mode != Modes.TUTOR) {
            val strong = st.strong
            val stuck = Protect.accessibilityStuck(ctx)
            if (old.accessibility && stuck) reportTamper(ctx, "접근성 서비스가 켜져 있는데 멈췄어요. 태블릿 설정 → 접근성에서 「스터디메이트 지킴이」를 껐다가 다시 켜 주세요")
            val lost = buildList {
                if (old.accessibility && !p.accessibility && !stuck) add("접근성 서비스")
                if (strong && old.deviceAdmin && !p.deviceAdmin) add("기기 관리자")
                if (strong && old.overlay && !p.overlay) add("다른 앱 위에 표시")
                if (old.notifications && !p.notifications) add("알림")
                if (strong && old.deviceOwner && !p.deviceOwner) add("강력 잠금(기기 소유자)")
                if (old.autoTime && !p.autoTime) add("자동 날짜/시간")
            }
            if (lost.isNotEmpty()) reportTamper(ctx, "${josa(lost.joinToString(", "), "이", "가")} 꺼졌어요")
            val back = buildList {
                if (!old.accessibility && p.accessibility) add("접근성 서비스")
                if (!old.deviceAdmin && p.deviceAdmin) add("기기 관리자")
            }
            if (back.isNotEmpty()) Remote.event("protection", "${josa(back.joinToString(", "), "이", "가")} 다시 켜졌어요")
        }
        val adb = st.setupDone && st.strong && Protect.debugging(ctx)
        if (adb && !st.debugTold) reportTamper(ctx, "USB 디버깅이 켜져 있어요. 컴퓨터를 이어서 지킴이를 끌 수 있으니 설정 → 개발자 옵션을 꺼 주세요")
        if (adb != st.debugTold) Store.update { it.copy(debugTold = adb) }
        if (p.deviceOwner && (!old.deviceOwner || !st.protectionsKnown)) Protect.applyOwnerPolicies(ctx)
        if (p != old || !st.protectionsKnown) Store.update { it.copy(protections = p, protectionsKnown = true) }
    }

    private var awayTold = false

    /**
     * 태블릿을 게스트나 다른 사용자로 바꾸면 이 앱은 그 화면을 보지도 막지도 못한다. 막아야 할 시간에 그러고 있으면 한 번 알린다.
     * shortcut: 안드로이드 11 이하에는 물어볼 방법이 없어 넘어간다
     */
    internal fun otherUser(ctx: Context, st: LocalState, now: Long) {
        if (Build.VERSION.SDK_INT < 31 || !st.setupDone || !st.monitors) return
        if (ctx.getSystemService(UserManager::class.java).isUserForeground) awayTold = false
        else if (!awayTold && ctx.getSystemService(PowerManager::class.java).isInteractive && (Policy.locked(st, now) || Policy.activeFocus(st, now) != null)) {
            awayTold = true
            reportTamper(ctx, "태블릿을 게스트나 다른 사용자로 바꿔서 쓰고 있어요 (그 화면에서는 막지 못해요)")
        }
    }

    /** 기기 소유자 모드: 집중 시간 동안 딴짓 앱을 정지(회색 아이콘, 실행 불가)했다가 끝나면 푼다. */
    private fun ownerSuspend(ctx: Context, st: LocalState, now: Long) {
        if (!st.protections.deviceOwner || !st.strong) return
        val focus = Policy.activeFocus(st, now)
        // 목록이 바뀌거나 AI가 새 오락 앱을 찾으면 다시 계산한다
        val lists = listOf(st.settings.distractingApps, st.settings.allowedApps, st.settings.blockGames, st.aiApps.values.filter { it.entertainment }.map { it.app }.sorted())
        val forKey = if (focus != null && st.settings.blockDistractions) progressKey(Clock.today(now).toString(), focus.id) + "#" + lists.hashCode() else ""
        if (forKey == st.suspendedFor) return
        val want = if (forKey.isNotBlank()) Policy.suspendTargets(ctx, st) else emptyList()
        val toRelease = st.suspended - want.toSet()
        val toSuspend = want - st.suspended.toSet()
        Protect.setSuspended(ctx, toRelease, false)
        val failed = Protect.setSuspended(ctx, toSuspend, true).toSet()
        Store.update { it.copy(suspended = want.filter { p -> p !in failed }, suspendedFor = forKey) }
    }

    // ---------------------------------------------------------------- 상태 올리기

    private fun uploadStatus(ctx: Context, fs: FirestoreRest, st: LocalState, now: Long, dk: String) {
        val items = st.schedules[dk]?.items ?: emptyList()
        val today = TodaySummary(
            date = dk,
            items = items.associate { item ->
                val p = st.progress[progressKey(dk, item.id)]
                item.id to ItemProgressSummary(
                    state = st.states[item.id] ?: "",
                    attempts = p?.attempts ?: 0,
                    lastVerdict = p?.lastVerdict ?: "",
                    distractions = p?.distractions ?: 0,
                )
            },
        )
        val locked = Policy.locked(st, now)
        val aiApps = st.aiApps.values.sortedByDescending { it.at }.take(40)
        val key = listOf(locked, st.lockReasons, st.softReasons, st.mode, st.currentItemId, today, st.protections, st.pinOverrideUntil, st.command.rev, aiApps).hashCode().toString()
        if (key == st.lastStatusKey && now - st.lastStatusAt < 60_000) return
        val bat = ctx.registerReceiver(null, IntentFilter(Intent.ACTION_BATTERY_CHANGED))
        val level = bat?.getIntExtra(BatteryManager.EXTRA_LEVEL, -1) ?: -1
        val scale = bat?.getIntExtra(BatteryManager.EXTRA_SCALE, 100) ?: 100
        val plugged = (bat?.getIntExtra(BatteryManager.EXTRA_PLUGGED, 0) ?: 0) != 0
        val fg = GuardAccessibilityService.foregroundPkg
        val status = DeviceStatus(
            id = st.deviceId,
            kind = "android",
            name = deviceName(ctx),
            model = "${Build.MANUFACTURER} ${Build.MODEL} · 안드로이드 ${Build.VERSION.RELEASE}",
            lastSeen = now,
            appVersion = BuildConfig.VERSION_NAME,
            battery = if (level >= 0 && scale > 0) level * 100 / scale else 0,
            charging = plugged,
            locked = locked,
            lockReasons = st.lockReasons,
            pinOverrideUntil = st.pinOverrideUntil,
            currentItemId = st.currentItemId,
            protections = st.protections,
            today = today,
            lastCommandRev = st.command.rev,
            foregroundApp = if (!st.monitors || fg.isBlank() || fg == ctx.packageName) "" else Policy.appLabel(ctx, fg),
            mode = st.mode,
            clockSkewSec = Clock.skewSec(),
            aiApps = aiApps,
        )
        try {
            fs.setJson("devices/${st.deviceId}", status, now = now)
            Store.update { it.copy(lastStatusAt = now, lastStatusKey = key) }
        } catch (e: IOException) {
            // 다음 틱에 다시
        }
    }

    /** 선생님이 매니저에서 이 기기 연결을 끊었다: 잠금·차단을 멈추고 연결 화면으로 돌아간다. */
    private fun revoked(ctx: Context, pairing: Pairing) {
        Remote.event("unpaired", "선생님이 이 태블릿 연결을 끊었어요")
        try {
            Outbox.flush(pairing)
        } catch (_: Exception) {
        }
        Protect.setSuspended(ctx, Store.current.suspended, false)
        Store.wipe()
        ctx.stopService(Intent(ctx, GuardService::class.java))
    }

    private fun deviceName(ctx: Context): String =
        android.provider.Settings.Global.getString(ctx.contentResolver, "device_name")?.takeIf { it.isNotBlank() }
            ?: "${Build.MODEL} 태블릿"

    fun photoFile(name: String): File? = name.takeIf { it.isNotBlank() }?.let { File(Store.photosDir, it) }?.takeIf { it.exists() }
}
