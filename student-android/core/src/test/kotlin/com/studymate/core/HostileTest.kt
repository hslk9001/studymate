package com.studymate.core

import kotlinx.serialization.json.JsonArray
import kotlinx.serialization.json.JsonElement
import kotlinx.serialization.json.JsonNull
import kotlinx.serialization.json.JsonObject
import kotlinx.serialization.json.JsonPrimitive
import org.junit.Test
import java.time.LocalDate
import kotlin.random.Random

/**
 * 학생이 연결 코드로 망가진 기록을 심어도 태블릿 앱이 죽으면 안 된다 (죽으면 잠금이 풀린다).
 * 진짜 모양의 문서를 여기저기 이상한 값으로 바꿔서 읽고, 잠금 판단·정리·연속 기록까지 돌려 본다.
 */
class HostileTest {
    private val rnd = Random(7)
    private val junk: List<JsonElement> = listOf(
        JsonNull, JsonPrimitive(true), JsonPrimitive(-1), JsonPrimitive(0), JsonPrimitive(Long.MAX_VALUE), JsonPrimitive(Long.MIN_VALUE), JsonPrimitive(Int.MAX_VALUE),
        JsonPrimitive(Int.MIN_VALUE), JsonPrimitive(1.5), JsonPrimitive(""), JsonPrimitive("x"), JsonPrimitive("25:99"), JsonPrimitive("24:00"), JsonPrimitive("99999999999:00"),
        JsonPrimitive("2026-13-45"), JsonPrimitive("+999999999-12-31"), JsonPrimitive("가".repeat(3000)), JsonPrimitive("%s%n%"), JsonArray(emptyList()), JsonArray(listOf(JsonNull)), JsonObject(emptyMap()),
    )

    private fun bend(v: JsonElement): JsonElement = when {
        rnd.nextInt(12) == 0 -> junk[rnd.nextInt(junk.size)]
        v is JsonObject -> JsonObject(v.mapValues { bend(it.value) })
        v is JsonArray -> JsonArray(v.map { bend(it) })
        else -> v
    }

    private inline fun <reified T> read(json: String): T? = try {
        AppJson.decodeFromString<T>(bend(AppJson.parseToJsonElement(json)).toString())
    } catch (e: IllegalArgumentException) { // FirestoreRest.getJson 과 같다
        null
    }

    @Test
    fun hostileDocumentsNeverCrashTheTablet() {
        val dk = "2026-03-02"
        val settings = """{"studentName":"민수","managerName":"형","remindBeforeEndMin":5,"graceMinutes":10,"nagIntervalMin":3,"maxRetakes":2,"escalation":"lock","distractionLockThreshold":3,"pinSalt":"s","pinHash":"p2:1:ab","exams":[{"name":"모의고사","date":"2026-03-09"}],"reward":{"days":7,"text":"치킨"},"aiRoutes":{"photo":{"provider":"openai","model":"x"}}}"""
        val command = """{"rev":3,"manualLock":{"locked":true,"message":"그만","at":5},"deviceLocks":{"t1":{"locked":true,"message":"","at":1}},"revoked":["x"],"deviceModes":{"t1":"strong"},"forgiveRev":1,"reviews":{"2026-03-02_m":{"status":"exempt","comment":"","at":3}}}"""
        val schedule = """{"date":"2026-03-02","items":[{"id":"m","start":"09:00","end":"10:00","title":"수학","subject":"수학","kind":"study","requirePhoto":true,"criteria":"","quiz":{"mode":"auto","count":3,"questions":[]}},{"id":"m","start":"10:00","end":"10:20","title":"휴식","kind":"rest"}],"note":"","updatedAt":1}"""
        val sub = """{"title":"수학","subject":"수학","attempt":1,"quiz":{"questions":[{"question":"1+1","type":"mc","choices":["1","2"],"answer":"2","explanation":"x"}],"answers":["1"],"results":[false],"score":0,"total":1}}"""
        val day = LocalDate.parse(dk)
        val dayStart = 1_772_377_200_000L
        var progress = emptyMap<String, ItemProgress>()
        repeat(20_000) { i ->
            val s = read<Settings>(settings) ?: Settings()
            val sch = read<Schedule>(schedule)
            val cmd = read<Command>(command) ?: Command()
            val inp = Engine.Input(
                now = dayStart + rnd.nextInt(24 * 60) * 60_000L, dayStart = dayStart, date = dk, settings = s, command = cmd,
                schedule = sch, progress = progress, pinOverrideUntil = 0, deviceId = "t1",
            )
            val out = Engine.run(inp)
            progress = if (i % 20 == 0) emptyMap() else out.progress
            Engine.forgive(inp)
            Engine.weakened(sch, read(schedule))
            Pin.check(s, "123456")
            val exams = Exams.upcoming(s.exams, day)
            if (sch != null) {
                Digest.dueMin(sch)
                Digest.tomorrowLine(sch)
                Digest.build(dk, s.studentName, sch, out.states, out.progress, watchApps = true, exams = exams, extra = emptyList())
            }
            val past = Streak.past(listOf(Streak.dayResult(dk, sch, emptyList(), cmd.reviews, "2026-03-03", 0)))
            Streak.digestLine(past, "progress")
            Streak.rewardDigestLine(s.reward, past, "progress")
            read<SubmissionData>(sub)?.let { Notebook.collect(Notebook.wrongOf("a", dk, 1, it)) }
            read<Question>("""{"id":"q","text":"왜요","hasPhoto":false,"subject":"수학","createdAt":1,"answers":[{"text":"답","by":"ai","at":2}],"status":"open"}""")
        }
    }

    /** 끝없이 겹친 기록에 스택이 넘치면 예외로 안 잡히고 앱이 죽는다 */
    @Test
    fun deeplyNestedDocumentsAreHarmless() {
        for (deep in listOf("[".repeat(400_000), "{\"a\":".repeat(150_000), "[".repeat(200_000) + "]".repeat(200_000))) {
            for (json in listOf(deep, "{\"zzz\":$deep}", "{\"items\":$deep}", "{\"items\":[{\"quiz\":$deep}]}", "{\"answers\":$deep}")) {
                runCatching { AppJson.decodeFromString<Schedule>(json) }.exceptionOrNull()?.let { if (it !is IllegalArgumentException) throw it }
                runCatching { AppJson.decodeFromString<Question>(json) }.exceptionOrNull()?.let { if (it !is IllegalArgumentException) throw it }
            }
        }
    }
}
