package com.studymate.core

import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNotNull
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Test

class EngineTest {
    private val day = 1_800_000_000_000L - (1_800_000_000_000L % 86_400_000L) // 아무 날의 0시
    private val date = "2026-12-21"
    private fun t(h: Int, m: Int) = day + (h * 60 + m) * 60_000L

    private val math = ScheduleItem(
        id = "m", start = "09:00", end = "10:30", title = "수학", subject = "수학", detail = "p.30~45",
        kind = "study", requirePhoto = true, quiz = QuizSpec(mode = "auto", count = 3),
    )
    private val lunch = ScheduleItem(id = "l", start = "12:00", end = "13:00", title = "점심", kind = "meal")
    private val eng = ScheduleItem(id = "e", start = "10:40", end = "12:00", title = "영어", kind = "study", requirePhoto = true)
    private val quizBlock = ScheduleItem(id = "q", start = "21:00", end = "21:20", title = "복습 퀴즈", kind = "quiz", quiz = QuizSpec(mode = "auto"))
    private val schedule = Schedule(date = date, items = listOf(math, eng, lunch, quizBlock))
    private val settings = Settings(graceMinutes = 10, maxRetakes = 2, remindBeforeEndMin = 5, repeatEveryMin = 3, distractionLockThreshold = 3)

    private fun input(
        now: Long,
        progress: Map<String, ItemProgress> = emptyMap(),
        command: Command = Command(),
        s: Settings = settings,
        pin: Long = 0,
        prev: List<LockReason> = emptyList(),
    ) = Engine.Input(now, day, date, s, command, schedule, progress, pin, prev)

    private fun key(id: String) = progressKey(date, id)

    @Test
    fun startNotificationOnceAndNoLockBeforeEnd() {
        val o = Engine.run(input(t(9, 1)))
        assertEquals(listOf(Engine.NotifyKind.START), o.actions.map { it.kind })
        assertEquals("active", o.states["m"])
        assertFalse(o.locked)
        assertEquals("m", o.activeStudyItem?.id)
        // 두 번째 실행에서는 다시 알리지 않는다
        val o2 = Engine.run(input(t(9, 2), o.progress))
        assertTrue(o2.actions.isEmpty())
        // 다음 깨어날 시각: 끝나기 5분 전(10:25)보다 먼저, 늦어도 15분마다 깨어난다
        assertEquals(t(9, 17), o2.nextWakeAt)
        assertEquals(t(10, 25), Engine.run(input(t(10, 15), o2.progress)).nextWakeAt)
    }

    @Test
    fun staleStartIsNotNotified() {
        val o = Engine.run(input(t(10, 0)))
        assertTrue(o.actions.none { it.kind == Engine.NotifyKind.START && it.itemId == "m" })
        assertTrue(o.progress[key("m")]!!.notifiedStart)
    }

    @Test
    fun reminderEndNagAndLockAfterGrace() {
        var p = Engine.run(input(t(9, 1))).progress
        var o = Engine.run(input(t(10, 25), p))
        assertEquals(listOf(Engine.NotifyKind.BEFORE_END), o.actions.map { it.kind })
        p = o.progress
        o = Engine.run(input(t(10, 30), p))
        assertEquals(Engine.NotifyKind.END_REQUIRED, o.actions.single().kind)
        assertTrue(o.actions.single().openApp)
        assertEquals("awaiting", o.states["m"])
        assertFalse(o.locked)
        p = o.progress
        // 3분 뒤 재촉
        o = Engine.run(input(t(10, 33), p))
        assertEquals(Engine.NotifyKind.NAG, o.actions.single().kind)
        p = o.progress
        // 여유 시간(10분) 지나면 잠금
        o = Engine.run(input(t(10, 40), p))
        assertTrue(o.locked)
        assertEquals("missing_photo", o.lockReasons.single().type)
        assertEquals("missed", o.states["m"])
        assertEquals(t(10, 40), o.lockReasons.single().since)
        // 잠긴 시각은 유지된다
        val o2 = Engine.run(input(t(10, 45), o.progress, prev = o.lockReasons))
        assertEquals(t(10, 40), o2.lockReasons.single().since)
    }

    @Test
    fun passedPhotoThenQuizPending() {
        val base = Engine.run(input(t(10, 31))).progress
        val (p, status) = Engine.applyVerdict(base[key("m")]!!, AiVerdict(verdict = "pass", score = 90), settings, t(10, 31), "s1", "f.jpg")
        assertEquals("submitted", status)
        val withQuiz = base + (key("m") to p.copy(quizState = "pending"))
        var o = Engine.run(input(t(10, 35), withQuiz))
        assertEquals("quiz", o.states["m"])
        assertFalse(o.locked)
        // 퀴즈 안 풀고 여유 시간이 지나면 퀴즈 때문에 잠긴다
        o = Engine.run(input(t(10, 41), o.progress))
        assertEquals("quiz", o.lockReasons.single().type)
        // 퀴즈를 풀면 끝
        val done = o.progress + (key("m") to o.progress[key("m")]!!.copy(quizState = "done"))
        o = Engine.run(input(t(10, 42), done))
        assertFalse(o.locked)
        assertEquals("done", o.states["m"])
    }

    @Test
    fun retakesThenEscalation() {
        var p = ItemProgress(date = date, itemId = "m")
        val bad = AiVerdict(verdict = "retake", score = 10)
        var r = Engine.applyVerdict(p, bad, settings, t(10, 31), "a", "")
        assertEquals("ai_rejected", r.second); p = r.first
        r = Engine.applyVerdict(p, bad, settings, t(10, 32), "b", "")
        assertEquals("ai_rejected", r.second); p = r.first
        r = Engine.applyVerdict(p, bad, settings, t(10, 33), "c", "")
        assertEquals("escalated", r.second); p = r.first
        val o = Engine.run(input(t(10, 34), mapOf(key("m") to p)))
        assertEquals("escalated", o.lockReasons.single().type)
        // escalation = pass 이면 잠그지 않는다
        val o2 = Engine.run(input(t(10, 34), mapOf(key("m") to p), s = settings.copy(escalation = "pass")))
        assertFalse(o2.locked)
        // 선생님이 승인하면 풀린다
        val cmd = Command(reviews = mapOf(key("m") to Review("approved", "", t(10, 50), "c")))
        val o3 = Engine.run(input(t(10, 51), mapOf(key("m") to p), command = cmd))
        assertFalse(o3.locked)
        assertEquals("done", o3.states["m"])
    }

    @Test
    fun managerRejectionRelocksUntilNewPhoto() {
        val (p, _) = Engine.applyVerdict(ItemProgress(date = date, itemId = "m"), AiVerdict("pass", 80), settings, t(10, 31), "s1", "x")
        val done = p.copy(quizState = "done")
        val cmd = Command(reviews = mapOf(key("m") to Review("rejected", "풀이가 없잖아", t(11, 0), "s1")))
        var o = Engine.run(input(t(11, 1), mapOf(key("m") to done), command = cmd))
        assertEquals("rejected", o.lockReasons.single().type)
        assertEquals("풀이가 없잖아", o.lockReasons.single().message)
        // 새 사진이 통과하면 풀린다
        val (p2, _) = Engine.applyVerdict(o.progress[key("m")]!!, AiVerdict("pass", 85), settings, t(11, 5), "s2", "y")
        o = Engine.run(input(t(11, 6), mapOf(key("m") to p2.copy(quizState = "done")), command = cmd))
        assertFalse(o.locked)
    }

    @Test
    fun manualLockAndPinOverride() {
        val cmd = Command(manualLock = ManualLock(true, "영어 다시 해", t(9, 0)))
        var o = Engine.run(input(t(9, 10), command = cmd))
        assertEquals("manual", o.lockReasons.first().type)
        o = Engine.run(input(t(9, 10), command = cmd, pin = t(10, 10)))
        assertFalse(o.locked)
        assertTrue(o.pinOverride)
        assertTrue(o.nextWakeAt <= t(10, 10))
    }

    @Test
    fun deviceLockOnlyLocksThatDevice() {
        val cmd = Command(deviceLocks = mapOf("tab1" to ManualLock(true, "태블릿만", t(9, 0)), "pc1" to ManualLock(false)))
        val mine = Engine.run(input(t(9, 10), command = cmd).copy(deviceId = "tab1"))
        assertEquals("manual", mine.lockReasons.first().type)
        assertEquals("태블릿만", mine.lockReasons.first().message)
        val other = Engine.run(input(t(9, 10), command = cmd).copy(deviceId = "tab2"))
        assertTrue(other.lockReasons.none { it.type == "manual" })
        // 아이디가 없으면 기기별 잠금은 무시
        assertTrue(Engine.run(input(t(9, 10), command = cmd)).lockReasons.none { it.type == "manual" })
        // 모든 기기 잠금은 아이디와 상관없이
        val all = Engine.run(input(t(9, 10), command = Command(manualLock = ManualLock(true, "전부"))).copy(deviceId = "tab2"))
        assertEquals("전부", all.lockReasons.first().message)
    }

    @Test
    fun distractionLockAndForgive() {
        var p = ItemProgress(date = date, itemId = "m")
        p = Engine.recordDistraction(p, t(9, 10))!!
        assertNull(Engine.recordDistraction(p, t(9, 10) + 2_000)) // 한 번 열 때 오는 중복 이벤트는 무시
        assertEquals(2, Engine.recordDistraction(p, t(9, 10) + 8_000)!!.distractions) // 경고 닫고 바로 다시 열면 센다
        p = Engine.recordDistraction(p, t(9, 11))!!
        var o = Engine.run(input(t(9, 12), mapOf(key("m") to p)))
        assertFalse(o.locked)
        p = Engine.recordDistraction(p, t(9, 13))!!
        o = Engine.run(input(t(9, 14), mapOf(key("m") to p)))
        assertEquals("distraction", o.lockReasons.single().type)
        // 용서하면 딴짓 기록이 지워지고, 아직 안 끝난 수학은 그대로 인증이 필요
        val forgiven = Engine.forgive(input(t(9, 20), o.progress))
        o = Engine.run(input(t(9, 21), forgiven))
        assertFalse(o.locked)
        assertFalse(forgiven[key("m")]!!.forgiven)
        assertEquals(0, forgiven[key("m")]!!.distractions)
    }

    @Test
    fun warningLadderBeforeLock() {
        // 기준 3: 1, 2번째는 경고만, 3번째에 잠금
        assertEquals(2, Engine.warningsBeforeLock(settings))
        assertFalse(Engine.distractionLocks(settings, 1))
        assertFalse(Engine.distractionLocks(settings, 2))
        assertTrue(Engine.distractionLocks(settings, 3))
        // 기준 0: 경고만, 잠그지 않음
        val warnOnly = settings.copy(distractionLockThreshold = 0)
        assertEquals(-1, Engine.warningsBeforeLock(warnOnly))
        assertFalse(Engine.distractionLocks(warnOnly, 99))
        // 기준 1: 경고 없이 바로 잠금
        assertEquals(0, Engine.warningsBeforeLock(settings.copy(distractionLockThreshold = 1)))
        // 잠금 사유에 마지막으로 연 앱 이름이 나온다
        var p = ItemProgress(date = date, itemId = "m")
        for (i in 0 until 3) p = Engine.recordDistraction(p, t(9, 10 + i), "YouTube")!!
        val r = Engine.run(input(t(9, 14), mapOf(key("m") to p))).lockReasons.single()
        assertEquals("distraction", r.type)
        assertTrue(r.message, r.message.contains("YouTube") && r.message.contains("경고를 2번"))
        // 경고만 모드에서는 잠그지 않는다
        assertFalse(Engine.run(input(t(9, 14), mapOf(key("m") to p), s = warnOnly)).locked)
    }

    @Test
    fun restKindsAreNotFocus() {
        for (k in listOf("rest", "meal", "sleep", "sick")) assertFalse(k, ScheduleItem(kind = k).isFocus)
        for (k in listOf("study", "quiz", "other")) assertTrue(k, ScheduleItem(kind = k).isFocus)
    }

    @Test
    fun forgiveExemptsPastMissedItems() {
        val o = Engine.run(input(t(10, 41)))
        assertTrue(o.locked)
        val f = Engine.forgive(input(t(10, 42), o.progress))
        val o2 = Engine.run(input(t(10, 43), f))
        assertFalse(o2.locked)
        assertEquals("exempt", o2.states["m"])
        // 아직 안 끝난 영어는 면제되지 않는다
        assertFalse(f[key("e")]!!.forgiven)
    }

    @Test
    fun exemptReviewClearsRequirement() {
        val cmd = Command(reviews = mapOf(key("m") to Review("exempt", "", t(10, 0), "")))
        val o = Engine.run(input(t(11, 0), command = cmd))
        assertFalse(o.lockReasons.any { it.itemId == "m" })
        assertEquals("exempt", o.states["m"])
    }

    @Test
    fun mealIsFreeAndEndFreeNotification() {
        val o = Engine.run(input(t(12, 30)))
        assertEquals("active", o.states["l"])
        assertEquals("l", o.currentItem?.id)
        assertNull(o.activeStudyItem)
        val p = o.progress
        val o2 = Engine.run(input(t(13, 0), p))
        assertEquals("free", o2.states["l"])
    }

    @Test
    fun quizBlockRequiresQuiz() {
        val o = Engine.run(input(t(21, 1)))
        assertEquals("quiz", o.states["q"])
        val start = o.actions.first { it.itemId == "q" }
        assertEquals(Engine.NotifyKind.START, start.kind)
        assertTrue(start.openApp)
        val o2 = Engine.run(input(t(21, 31), o.progress))
        assertTrue(o2.lockReasons.any { it.itemId == "q" && it.type == "quiz" })
    }

    @Test
    fun otherDayScheduleIsIgnored() {
        val o = Engine.run(Engine.Input(t(10, 41), day, "2026-12-22", settings, Command(), schedule, emptyMap(), 0))
        assertFalse(o.locked)
        assertTrue(o.states.isEmpty())
    }

    @Test
    fun noScheduleWakesWithin15Minutes() {
        val o = Engine.run(Engine.Input(t(8, 0), day, date, settings, Command(), null, emptyMap(), 0))
        assertEquals(t(8, 15), o.nextWakeAt)
    }

    @Test
    fun grading() {
        val mc = QuizQuestion(type = "mc", q = "apple?", choices = listOf("사과", "배"), answer = "사과")
        assertTrue(Engine.gradeMc(mc, "사과"))
        assertFalse(Engine.gradeMc(mc, "배"))
        val num = QuizQuestion(id = "n", type = "mc", q = "x?", choices = listOf("-2", "2", "1.5", "15"), answer = "-2")
        assertTrue(Engine.gradeMc(num, "−2"))
        assertFalse(Engine.gradeMc(num, "2"))
        assertFalse(Engine.gradeMc(num.copy(answer = "1.5"), "15"))
        assertEquals("민수가 선생님이 Tom이(가)", josa("민수", "이", "가") + " " + josa("선생님", "이", "가") + " " + josa("Tom", "이", "가"))
        val sh = QuizQuestion(type = "short", answer = "광합성")
        assertTrue(Engine.gradeShortSimple(sh, " 광합성. "))
        assertTrue(Engine.gradeShortSimple(sh, "광합성 작용"))
        assertFalse(Engine.gradeShortSimple(sh, ""))
    }

    @Test
    fun pairingAndPin() {
        val json = """{"p":"demo-proj","k":"AIzaKey","f":"abcdefghijklmnopqrstuvwxyz12"}"""
        val code = "SM1." + java.util.Base64.getUrlEncoder().withoutPadding().encodeToString(json.toByteArray())
        val p = Pairing.parse(code)
        assertNotNull(p)
        assertEquals("demo-proj", p!!.projectId)
        assertNull(Pairing.parse("hello"))
        assertNull(Pairing.parse("SM1.%%%"))
        val s = Settings(pinSalt = "salt", pinHash = Pin.hash("salt", "1234"))
        assertTrue(Pin.check(s, "1234"))
        assertFalse(Pin.check(s, "0000"))
        // 웹 util.test.ts, PC policy_test.go 와 같은 값
        val p2 = Settings(pinSalt = "saltX", pinHash = "p2:300000:ff2aeed6c6e4a9cebbb259b670b30fb0ea28a3bd3a55f17350389e50ff4d969c")
        assertTrue(Pin.check(p2, "123456"))
        // 망가진 기록: 멈추거나 죽지 않고 틀린 것으로 친다
        for (h in listOf("p2:2000000000:ab", "p2:-1:ab", "p2::ab", "p2:99999999999:ab")) assertFalse(Pin.check(p2.copy(pinHash = h), "123456"))
        assertFalse(Pin.check(p2.copy(pinSalt = ""), "123456"))
        assertFalse(Pin.check(p2, "123457"))
        for (bad in listOf("", "p2:", "p2:0:aa", "p2:x:aa")) assertFalse(Pin.check(Settings(pinSalt = "s", pinHash = bad), "1234"))
        // 관리 앱(웹)의 예전 sha256(salt + pin) 과 같은 값인지
        assertEquals("ea32961dbd579ef5697c367f9267921ee07f14d77fb2d4fb9500d4221d615695", Pin.hash("salt", "1234"))
    }

    @Test
    fun photoHash() {
        val a = IntArray(PhotoHash.W * PhotoHash.H) { (it * 37) % 256 }
        val b = a.copyOf().also { it[5] = 255 - it[5] }
        val c = IntArray(PhotoHash.W * PhotoHash.H) { (it * 91 + 13) % 256 }
        val ha = PhotoHash.dHash(a)
        assertEquals(64, ha.length)
        assertTrue(PhotoHash.distance(ha, PhotoHash.dHash(b)) <= 2)
        assertTrue(PhotoHash.distance(ha, PhotoHash.dHash(c)) > PhotoHash.DUPLICATE_DISTANCE)
    }

    @Test
    fun normalizeTimes() {
        assertEquals("09:00", normalizeHm("9:00"))
        assertEquals("13:05", normalizeHm("13:5"))
        assertEquals("15:00", normalizeHm("15시"))
        assertEquals("24:00", normalizeHm("24:00"))
    }

    @Test
    fun weakAndTutorModesNeverLockButReport() {
        val cmd = Command(manualLock = ManualLock(true, "잠가", t(9, 0)))
        var p = Engine.run(input(t(9, 1)).copy(mode = Modes.WEAK)).progress
        p = Engine.run(input(t(10, 30), p).copy(mode = Modes.WEAK)).progress
        val end = Engine.run(input(t(10, 30), emptyMap()).copy(mode = Modes.WEAK))
        assertTrue(end.actions.none { it.text.contains("잠겨") })
        val o = Engine.run(input(t(10, 40), p, command = cmd).copy(mode = Modes.WEAK))
        assertFalse(o.locked)
        assertEquals(listOf("missing_photo"), o.softReasons.map { it.type }) // 선생님이 건 잠금은 약하게에선 무시
        assertEquals("missed", o.states["m"])

        // 딴짓: 약하게는 기준 횟수에 보고, 과외용은 세지 않는다
        var d = ItemProgress(date = date, itemId = "m")
        repeat(3) { i -> d = Engine.recordDistraction(d, t(9, 10 + i))!! }
        val weak = Engine.run(input(t(9, 14), mapOf(key("m") to d)).copy(mode = Modes.WEAK))
        assertFalse(weak.locked)
        assertEquals("distraction", weak.softReasons.single().type)
        val tutor = Engine.run(input(t(9, 14), mapOf(key("m") to d)).copy(mode = Modes.TUTOR))
        assertTrue(tutor.softReasons.isEmpty())
        // 강하게는 그대로 잠금
        assertEquals("distraction", Engine.run(input(t(9, 14), mapOf(key("m") to d))).lockReasons.single().type)
    }

    @Test
    fun pairingCodeCarriesModeAndName() {
        val json = """{"p":"proj","k":"key","f":"abcdefghijklmnopqrstuvwxyz12","m":"tutor","n":"김과외"}"""
        val code = "SM1." + java.util.Base64.getUrlEncoder().withoutPadding().encodeToString(json.toByteArray())
        val p = Pairing.parse(code)!!
        assertEquals("tutor", p.mode)
        assertEquals("김과외", p.name)
        val old = Pairing.parse("SM1." + java.util.Base64.getUrlEncoder().withoutPadding().encodeToString("""{"p":"a","k":"b","f":"abcdefghijklmnopqrstuvwxyz12","m":"bogus"}""".toByteArray()))!!
        assertEquals("", old.mode)
    }

    /** 저장소에서 어떤 이상한 값이 와도 잠금 판단이 멈추면(앱이 죽으면) 안 된다 */
    @Test
    fun oddDocumentsNeverCrash() {
        val r = java.util.Random(7)
        fun <T> pick(vararg v: T): T = v[r.nextInt(v.size)]
        fun time() = pick("09:00", "24:00", "23:59", "00:00", "25:00", "99:99", "", "-1:00", "아홉시", "9:5", " 10:30 ", "10:30:00")
        fun num() = pick(0, 1, -1, 3, 1000, Int.MAX_VALUE, Int.MIN_VALUE)
        fun long() = pick(0L, -1L, 1L, day, Long.MAX_VALUE, Long.MIN_VALUE)
        fun word() = pick("", " ", "수학", "a", "🔥", "null", "0".repeat(500))
        repeat(20_000) {
            val items = List(r.nextInt(5)) {
                ScheduleItem(id = pick("", "a", "b"), start = time(), end = time(), title = word(), subject = word(), kind = pick("study", "quiz", "sleep", "", "x"), requirePhoto = r.nextBoolean(), quiz = QuizSpec(mode = word(), count = num()))
            }
            val sch = Schedule(date = pick(date, "", "2026-99-99"), items = items)
            val s = Settings(graceMinutes = num(), maxRetakes = num(), remindBeforeEndMin = num(), repeatEveryMin = num(), distractionLockThreshold = num(), escalation = word())
            val review = Review(status = pick("approved", "rejected", "exempt", "x"), at = long())
            val cmd = Command(rev = long(), manualLock = ManualLock(r.nextBoolean(), word(), long()), forgiveRev = long(), reviews = mapOf(key("a") to review))
            val prog = mapOf(key("a") to ItemProgress(date, "a", attempts = num(), photoState = pick("none", "accepted", "x"), lastSubmittedAt = long(), quizState = pick("pending", "done", "x"), quizScore = num(), distractions = num(), lastNagAt = long()))
            val inp = input(t(0, 0) + r.nextInt(1440) * 60_000L, prog, cmd, s, pin = long()).copy(schedule = sch)
            val o = Engine.run(inp)
            Engine.forgive(inp)
            Digest.dueMin(sch)
            Digest.tomorrowLine(sch)
            Digest.build(date, word(), sch, o.states, o.progress, exams = Exams.upcoming(listOf(Exam("e", word(), pick(date, "+999999999-01-01", "x"))), java.time.LocalDate.parse(date)))
            Streak.dayResult(date, sch, emptyList(), cmd.reviews, date, num())
            Streak.reward(RewardGoal(num(), word()), 5, "complete")
        }
    }

    @Test fun `일정이 사라지거나 느슨해지면 알아챈다`() {
        val math = ScheduleItem("a", "13:00", "13:50", "수학", requirePhoto = true)
        val rest = ScheduleItem("b", "13:50", "14:00", "휴식", kind = "rest")
        val old = Schedule("2026-03-02", listOf(math, rest))
        assertEquals(emptyList<String>(), Engine.weakened(old, old))
        assertEquals(emptyList<String>(), Engine.weakened(old, old.copy(items = listOf(rest.copy(title = "쉬기"), math, ScheduleItem("c", "15:00", "16:00", "영어")))))
        assertEquals(emptyList<String>(), Engine.weakened(null, old))
        for (bad in listOf(null, old.copy(items = emptyList()), old.copy(items = listOf(math.copy(requirePhoto = false))), old.copy(items = listOf(math.copy(kind = "rest"))), old.copy(items = listOf(math.copy(end = "13:01"))), old.copy(items = listOf(math.copy(id = "z"))), old.copy(items = listOf(math.copy(title = "책 펴기"))), old.copy(items = listOf(math.copy(requirePhoto = false), math))))
            assertEquals(listOf("수학 13:00–13:50"), Engine.weakened(old, bad))
    }
}
