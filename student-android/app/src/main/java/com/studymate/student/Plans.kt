package com.studymate.student

import android.content.Context
import com.studymate.core.AppJson
import com.studymate.core.Schedule
import com.studymate.core.ScheduleItem
import com.studymate.core.Subjects
import com.studymate.core.parseHm
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.withContext
import kotlinx.serialization.encodeToString
import java.time.DayOfWeek
import java.time.LocalDate
import java.util.concurrent.ConcurrentHashMap

/**
 * 일정 보기(하루·일주일)와 학생이 직접 고치기.
 * 강하게 관리 받는 기기는 보기만 하고, 약하게·과외용은 학생이 마음대로 고칠 수 있다 (선생님에게는 알림이 간다).
 */
object Plans {
    /** 이 기기에서 방금 바꾼 일정. 아직 서버로 못 보냈어도 화면에는 바뀐 대로 보여 준다 */
    private val local = ConcurrentHashMap<String, Schedule>()
    private val lastPush = ConcurrentHashMap<String, Long>()

    /** 연결을 끊을 때: 다른 학생으로 다시 연결해도 앞 학생 일정이 보이지 않게 */
    fun clear() {
        local.clear()
        lastPush.clear()
    }

    fun canEdit(st: LocalState = Store.current): Boolean = !st.strong

    fun weekOf(d: LocalDate): List<LocalDate> {
        val mon = d.with(DayOfWeek.MONDAY)
        return (0L until 7L).map { mon.plusDays(it) }
    }

    fun newest(vararg s: Schedule?): Schedule? = s.filterNotNull().maxByOrNull { it.updatedAt }

    fun cached(date: String, st: LocalState = Store.current): Schedule? = newest(local[date], st.schedules[date])

    class Loaded(val schedules: Map<String, Schedule?>, val offline: Boolean)

    /** 서버에서 여러 날 일정을 읽는다. 인터넷이 안 되면 갖고 있는 것만 */
    suspend fun load(dates: List<String>): Loaded = withContext(Dispatchers.IO) {
        val st = Store.current
        val p = st.pairing ?: return@withContext Loaded(dates.associateWith { cached(it, st) }, true)
        val fs = Remote.fs(p)
        var offline = false
        val out = dates.associateWith { d ->
            val server = if (offline) null else try {
                fs.getJson<Schedule>("schedules/$d")
            } catch (e: Exception) {
                offline = true
                null
            }
            newest(server, cached(d, st))
        }
        Loaded(out, offline)
    }

    fun normTime(v: String): String {
        val t = v.trim().replace('.', ':').replace('시', ':').replace("분", "").replace(" ", "")
        val m = Regex("""^(\d{1,2}):?(\d{2})?$""").find(t) ?: return t
        val h = m.groupValues[1].toInt()
        val mi = m.groupValues[2].ifBlank { "0" }.toInt()
        return "%02d:%02d".format(h, mi)
    }

    /** 문제가 있으면 학생에게 보여 줄 문장, 괜찮으면 null */
    fun problem(item: ScheduleItem): String? {
        val s = parseHm(item.start)
        val e = parseHm(item.end)
        return when {
            item.title.isBlank() -> "할 일 이름을 적어 주세요"
            s < 0 -> "시작 시간을 08:30 처럼 적어 주세요"
            e < 0 -> "끝나는 시간을 10:00 처럼 적어 주세요"
            e <= s -> "끝나는 시간이 시작보다 늦어야 해요 (밤 12시는 24:00)"
            else -> null
        }
    }

    /** 학생이 바꾼 일정을 저장한다. 과목 규칙(복습 퀴즈는 탐구·한국사만)은 자동으로 다시 맞춘다. [prev]: 고치기 전 일정 (메모를 이어받는다) */
    fun save(ctx: Context, date: String, prev: Schedule?, items: List<ScheduleItem>, change: String, note: String? = null, paperSubmissionId: String? = null): Schedule {
        val st = Store.current
        val now = Clock.now()
        val q = st.settings.defaultQuizCount
        val sch = Schedule(
            date = date,
            items = items.map { Subjects.applyDefaults(it, q) }.sortedBy { it.startMin },
            note = note ?: prev?.note.orEmpty(),
            source = "student",
            paperSubmissionId = paperSubmissionId ?: prev?.paperSubmissionId.orEmpty(),
            updatedAt = now,
        )
        local[date] = sch
        Remote.writeDoc("schedules/$date", AppJson.encodeToString(sch), mapOf("date" to date, "source" to "student"), now)
        val today = Clock.today(now)
        if (date == today.toString() || date == today.plusDays(1).toString()) {
            Store.update { it.copy(schedules = it.schedules + (date to sch)) }
        }
        val name = st.settings.studentName
        val day = runCatching { LocalDate.parse(date) }.getOrNull()?.let { "${it.monthValue}/${it.dayOfMonth}" } ?: date
        Remote.event("schedule_edited", "$day 일정을 직접 바꿨어요: $change", mapOf("date" to date, "count" to sch.items.size.toString()), now)
        // 연달아 고칠 때 알림이 쏟아지지 않게 같은 날짜는 10분에 한 번만
        if (now - (lastPush[date] ?: 0L) > 10 * 60_000L) {
            lastPush[date] = now
            Remote.push("✏️ $name: $day 일정을 바꿨어요", "$change · 지금 ${sch.items.size}개. 관리 앱 일과표에서 볼 수 있어요.", 2)
        }
        Sync.kick(ctx)
        return sch
    }
}
