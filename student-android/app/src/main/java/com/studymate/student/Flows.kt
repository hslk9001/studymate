package com.studymate.student

import android.content.Context
import android.os.Build
import android.util.Base64
import android.util.Log
import com.studymate.core.AiFeatures
import com.studymate.core.AiException
import com.studymate.core.AiVerdict
import com.studymate.core.AppJson
import com.studymate.core.Ai
import com.studymate.core.Command
import com.studymate.core.DuplicateInfo
import com.studymate.core.Engine
import com.studymate.core.FirestoreException
import com.studymate.core.Ids
import com.studymate.core.ItemProgress
import com.studymate.core.Pairing
import com.studymate.core.PhotoHash
import com.studymate.core.Pin
import com.studymate.core.QuizItemResult
import com.studymate.core.QuizQuestion
import com.studymate.core.QuizResult
import com.studymate.core.Schedule
import com.studymate.core.ScheduleItem
import com.studymate.core.ScheduleSubmissionInfo
import com.studymate.core.Settings
import com.studymate.core.SubmissionData
import com.studymate.core.progressKey
import com.studymate.core.josa
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.withContext
import java.io.File
import java.io.IOException

/** 화면에서 부르는 일들. 느린 일(네트워크, AI)은 IO 스레드에서 한다. */
object Flows {
    private const val TAG = "StudyMate.Flows"
    private const val MIN = 60_000L

    private fun todayKey(now: Long = Clock.now()) = Clock.today(now).toString()

    fun todayItem(itemId: String, st: LocalState = Store.current): ScheduleItem? =
        st.schedules[todayKey()]?.items?.firstOrNull { it.id == itemId }

    private fun b64(bytes: ByteArray) = Base64.encodeToString(bytes, Base64.NO_WRAP)

    /** 학생에게 보일 오류 문구. 주소나 영어로 된 속사정은 로그에만 남긴다 */
    fun friendly(e: Throwable): String = when {
        e is AiException -> e.message ?: "AI 오류"
        e is FirestoreException -> "서버 오류가 났어요 (${e.code})"
        e.message?.contains("ENOSPC") == true -> "저장 공간이 꽉 찼어요. 안 쓰는 앱이나 사진을 지워 주세요"
        e is java.io.FileNotFoundException -> "파일을 찾지 못했어요"
        e is IOException -> "인터넷 연결이 안 돼요"
        else -> e.message ?: e.javaClass.simpleName
    }

    // ------------------------------------------------------------------ 연결

    suspend fun pair(ctx: Context, code: String): String? {
        val p = Pairing.parse(code) ?: return "연결 코드가 올바르지 않아요. 선생님 앱의 코드를 그대로 붙여 넣어 주세요."
        return pairWith(ctx, p)
    }

    /** 앱에 구글 로그인 설정이 들어 있는지 (CI 저장소 변수) */
    fun googleReady() = BuildConfig.FIREBASE_API_KEY.isNotBlank() && BuildConfig.FIREBASE_PROJECT_ID.isNotBlank() && BuildConfig.GOOGLE_WEB_CLIENT_ID.isNotBlank()

    /** 구글로 로그인 → 선생님이 이 메일로 만든 초대를 찾아 연결. 반환: 오류 문구 또는 null */
    suspend fun googleSignIn(activity: Context, confirm: suspend (com.studymate.core.Invite) -> Boolean?, askNumber: suspend (wrong: Boolean) -> String?): String? {
        val token = try {
            val cm = androidx.credentials.CredentialManager.create(activity)
            val option = com.google.android.libraries.identity.googleid.GetSignInWithGoogleOption.Builder(BuildConfig.GOOGLE_WEB_CLIENT_ID).build()
            val req = androidx.credentials.GetCredentialRequest.Builder().addCredentialOption(option).build()
            val cred = cm.getCredential(activity, req).credential
            if (cred is androidx.credentials.CustomCredential && cred.type == com.google.android.libraries.identity.googleid.GoogleIdTokenCredential.TYPE_GOOGLE_ID_TOKEN_CREDENTIAL) {
                com.google.android.libraries.identity.googleid.GoogleIdTokenCredential.createFrom(cred.data).idToken
            } else {
                return "구글 계정 정보를 받지 못했어요"
            }
        } catch (e: androidx.credentials.exceptions.GetCredentialCancellationException) {
            return null
        } catch (e: androidx.credentials.exceptions.NoCredentialException) {
            return "이 태블릿에 구글 계정이 없어요. 설정에서 구글 계정을 먼저 추가해 주세요."
        } catch (e: androidx.credentials.exceptions.GetCredentialException) {
            Log.w(TAG, "구글 로그인 실패", e)
            return "구글로 로그인하지 못했어요. 인터넷을 확인하고 다시 해 주세요. (${e.message ?: e.type})"
        }
        return withContext(Dispatchers.IO) {
            try {
                val g = com.studymate.core.GoogleLogin(BuildConfig.FIREBASE_PROJECT_ID, BuildConfig.FIREBASE_API_KEY, Remote.http)
                val s = g.signIn(token)
                val inv = g.invite(s) ?: return@withContext "${s.email} 로 온 초대가 없어요. 선생님에게 매니저 앱 → 사람 관리에서 이 메일을 등록해 달라고 해 주세요."
                // 누구나 남의 메일로 초대를 만들 수 있으니, 아는 선생님인지 학생이 확인한다
                when (confirm(inv)) {
                    true -> {
                        var key = ""
                        var wrong = false
                        while (inv.wk.isNotEmpty() && key.isEmpty()) {
                            val number = askNumber(wrong) ?: return@withContext null
                            key = com.studymate.core.E2ee.unwrapKey(inv.wk, com.studymate.core.E2ee.cleanCode(number)) ?: ""
                            wrong = key.isEmpty()
                        }
                        pairWith(activity, g.pairing(inv, key))
                    }
                    false -> { g.deleteInvite(s); "모르는 사람의 초대를 지웠어요. 아는 선생님에게 다시 초대해 달라고 해 주세요." }
                    null -> null
                }
            } catch (e: IOException) {
                e.message ?: "인터넷 연결을 확인해 주세요."
            }
        }
    }

    suspend fun pairWith(ctx: Context, p: Pairing): String? = withContext(Dispatchers.IO) {
        try {
            val fs = Remote.fs(p)
            val settings = fs.getJson<Settings>("config/settings")
                ?: return@withContext "선생님 앱에서 첫 설정을 아직 안 끝냈어요."
            val cmd = fs.getJson<Command>("config/command") ?: Command()
            Store.update { LocalState(pairing = p, deviceId = Ids.random(16), settings = settings, command = cmd, lastForgiveRev = cmd.forgiveRev) }
            Remote.event("app_started", "학생 태블릿이 연결됐어요 (${Build.MANUFACTURER} ${Build.MODEL}, 안드로이드 ${Build.VERSION.RELEASE})")
            Remote.push("📱 ${settings.studentName}: 새 기기가 연결됐어요", "태블릿 ${Build.MODEL}. 모르는 기기면 설정 → 기기 → 「연결 코드 새로 만들기」를 눌러 주세요.")
            GuardService.start(ctx)
            Sync.kick(ctx, force = true)
            null
        } catch (e: FirestoreException) {
            if (e.code == 403) "권한이 없어요. Firestore 보안 규칙을 설명서대로 넣었는지 선생님에게 확인해 달라고 해 주세요." else "연결 실패 (${e.code})"
        } catch (e: IOException) {
            "인터넷 연결을 확인해 주세요."
        }
    }

    suspend fun unpair(ctx: Context) = withContext(Dispatchers.IO) {
        val st = Store.current
        st.pairing?.let { p ->
            Remote.event("unpaired", "태블릿 앱 연결을 끊었어요 (보호자 PIN 확인)")
            Remote.push("🔌 ${st.settings.studentName} 태블릿 연결이 끊겼어요", "태블릿에서 보호자 PIN으로 끊었어요. 이제 일정 알림과 잠금이 동작하지 않아요.", 4)
            try {
                Outbox.flush(p)
            } catch (_: Exception) {
            }
        }
        Protect.setSuspended(ctx, st.suspended, false)
        Store.wipe()
        ctx.stopService(android.content.Intent(ctx, GuardService::class.java))
    }

    // ------------------------------------------------------------------ 인증 사진

    data class PhotoOutcome(
        val verdict: AiVerdict,
        val status: String, // submitted | flagged | ai_rejected | escalated
        val attempt: Int,
        val retakesLeft: Int,
        val needsQuiz: Boolean,
        val aiFailed: Boolean,
    )

    suspend fun submitPhoto(ctx: Context, itemId: String, raw: File): PhotoOutcome = withContext(Dispatchers.IO) {
        val st = Store.current
        val now = Clock.now()
        val dk = todayKey(now)
        val item = todayItem(itemId, st) ?: throw IllegalStateException("오늘 일과표에 없는 일정이에요")
        val key = progressKey(dk, item.id)
        val prep = PhotoUtil.prepare(raw)
        raw.delete()
        val subId = Ids.random(20)
        val photoName = "$subId.jpg"
        File(Store.photosDir, photoName).writeBytes(prep.jpeg)

        // 다른 일정/다른 날에 낸 사진과 거의 같은지
        val dup = st.hashes
            .filter { !(it.date == dk && it.itemId == item.id) }
            .map { it to PhotoHash.distance(it.hash, prep.hash) }
            .minByOrNull { it.second }
            ?.takeIf { it.second <= PhotoHash.DUPLICATE_DISTANCE }
            ?.let { (h, d) -> DuplicateInfo(similarTo = "${h.date} ${h.title}", distance = d) }

        val p0 = st.progress[key] ?: ItemProgress(date = dk, itemId = item.id)
        var aiFailed = false
        val verdict = try {
            val claude = Remote.ai(AiFeatures.PHOTO) ?: throw AiException("AI 키가 설정되지 않았어요")
            claude.judgePhoto(
                item = item,
                jpegBase64 = b64(prep.jpeg),
                settings = st.settings,
                attempt = p0.attempts + 1,
                previousFeedback = p0.lastFeedback,
                submittedAt = "${Clock.hhmm(now)} (일정 ${item.start}~${item.end})",
                duplicate = dup,
            )
        } catch (e: Exception) {
            Log.w(TAG, "판정 실패", e)
            aiFailed = true
            val why = friendly(e)
            AiVerdict(
                verdict = "suspicious",
                score = 0,
                summary = "AI가 확인하지 못했어요",
                reasons = listOf(why),
                studentFeedback = "지금은 AI가 확인을 못 해서 ${st.settings.managerName}한테 바로 보냈어요.",
                managerNote = "AI 판정 실패($why) — 직접 확인해 주세요.",
            )
        }

        var status = ""
        var attempt = 0
        Store.update { s ->
            val p = s.progress[key] ?: ItemProgress(date = dk, itemId = item.id)
            val (np0, stt) = Engine.applyVerdict(p, verdict, s.settings, now, subId, photoName)
            status = stt
            attempt = np0.attempts
            val np = if ((stt == "submitted" || stt == "flagged") && item.needsQuiz && np0.quizState == "none") np0.copy(quizState = "pending") else np0
            s.copy(
                progress = s.progress + (key to np),
                hashes = (s.hashes + HashRec(prep.hash, dk, item.id, item.title, now)).takeLast(300),
            )
        }

        Remote.submission(
            id = subId, date = dk, itemId = item.id, type = "photo", status = status,
            data = SubmissionData(title = item.title, subject = item.subject, attempt = attempt, ai = verdict, duplicate = dup),
            jpeg = prep.jpeg, now = now,
        )
        val name = st.settings.studentName
        when (status) {
            "submitted" -> Remote.push("✅ $name: ${item.title} 인증", "AI ${verdict.score}점 · ${verdict.summary}", 3)
            "flagged" -> Remote.push(
                "🤔 $name: ${item.title} 확인해 주세요",
                verdict.managerNote.ifBlank { verdict.summary } + if (dup != null) "\n(예전 사진과 비슷: ${dup.similarTo})" else "",
                4,
            )
            "escalated" -> Remote.push(
                "⚠️ $name: ${item.title} 재촬영 ${attempt}번째도 통과 못 함",
                verdict.managerNote.ifBlank { verdict.summary } + if (st.settings.escalation == "lock") "\n승인할 때까지 태블릿이 잠겨요." else "",
                4,
            )
        }
        Sync.kick(ctx)
        PhotoOutcome(
            verdict = verdict,
            status = status,
            attempt = attempt,
            retakesLeft = (st.settings.maxRetakes - attempt + 1).coerceAtLeast(0),
            needsQuiz = (status == "submitted" || status == "flagged") && item.needsQuiz,
            aiFailed = aiFailed,
        )
    }

    // ------------------------------------------------------------------ 퀴즈

    data class QuizLoad(val questions: List<QuizQuestion> = emptyList(), val error: String = "", val canSkip: Boolean = false)

    suspend fun loadQuiz(itemId: String): QuizLoad = withContext(Dispatchers.IO) {
        val st = Store.current
        val dk = todayKey()
        val item = todayItem(itemId, st) ?: return@withContext QuizLoad(error = "오늘 일과표에 없는 일정이에요")
        val key = progressKey(dk, item.id)
        val p = st.progress[key]
        if (p != null && p.quizQuestions.isNotEmpty()) return@withContext QuizLoad(p.quizQuestions)
        val count = (if (item.quiz.count > 0) item.quiz.count else st.settings.defaultQuizCount).coerceIn(1, 10)
        val qs: List<QuizQuestion> = try {
            if (item.quiz.questions.isNotEmpty() && (item.quiz.mode == "manual" || item.isQuizBlock)) {
                item.quiz.questions
            } else {
                val claude = Remote.ai(AiFeatures.QUIZ) ?: throw AiException("AI 키가 설정되지 않아서 문제를 만들 수 없어요")
                if (item.isQuizBlock) {
                    val studies = st.schedules[dk]?.items.orEmpty().filter { it.isStudy && it.startMin < item.startMin }
                    val photos = studies.mapNotNull { s -> st.progress[progressKey(dk, s.id)]?.lastPhotoFile?.let { Sync.photoFile(it) } }
                        .takeLast(3).map { b64(it.readBytes()) }
                    val extra = if (studies.isEmpty()) "" else "오늘 공부한 것:\n" + studies.joinToString("\n") {
                        "- ${it.start}~${it.end} ${it.subject} ${it.title} ${it.detail}".trim()
                    }
                    claude.generateQuiz(item, count, photos, extra)
                } else {
                    val photo = p?.lastPhotoFile?.let { Sync.photoFile(it) }?.let { b64(it.readBytes()) }
                    claude.generateQuiz(item, count, listOfNotNull(photo))
                }
            }
        } catch (e: Exception) {
            Log.w(TAG, "퀴즈 생성 실패", e)
            return@withContext QuizLoad(error = "문제를 만들지 못했어요: ${friendly(e)}", canSkip = true)
        }
        if (qs.isEmpty()) return@withContext QuizLoad(error = "문제를 만들지 못했어요", canSkip = true)
        Store.update { s ->
            val cur = s.progress[key] ?: ItemProgress(date = dk, itemId = item.id)
            s.copy(progress = s.progress + (key to cur.copy(quizQuestions = qs, quizState = "pending")))
        }
        QuizLoad(qs)
    }

    /** 문제를 만들 수 없을 때만 (AI 오류). 선생님에게 기록이 남는다. */
    fun skipQuiz(ctx: Context, itemId: String, reason: String) {
        val now = Clock.now()
        val dk = todayKey(now)
        val item = todayItem(itemId) ?: return
        val key = progressKey(dk, item.id)
        Store.update { s ->
            val cur = s.progress[key] ?: ItemProgress(date = dk, itemId = item.id)
            s.copy(progress = s.progress + (key to cur.copy(quizState = "skipped")))
        }
        Remote.event("quiz_skipped", "「${item.title}」 퀴즈를 못 풀고 넘어갔어요: $reason", mapOf("itemId" to item.id), now)
        // 와이파이를 끄고 매번 건너뛰어도 선생님이 알게
        Remote.push("⏭️ ${Store.current.settings.studentName}: ${item.title} 퀴즈를 건너뛰었어요", reason, 3)
        Sync.kick(ctx)
    }

    suspend fun gradeQuiz(ctx: Context, itemId: String, answers: List<String>): QuizResult = withContext(Dispatchers.IO) {
        val st = Store.current
        val now = Clock.now()
        val dk = todayKey(now)
        val item = todayItem(itemId, st) ?: throw IllegalStateException("오늘 일과표에 없는 일정이에요")
        val key = progressKey(dk, item.id)
        val p = st.progress[key] ?: ItemProgress(date = dk, itemId = item.id)
        val qs = p.quizQuestions
        val results = MutableList(qs.size) { QuizItemResult() }
        val shortIdx = mutableListOf<Int>()
        qs.forEachIndexed { i, q ->
            val a = answers.getOrElse(i) { "" }
            if (q.type == "short") {
                shortIdx += i
            } else {
                val ok = Engine.gradeMc(q, a)
                results[i] = QuizItemResult(ok, if (ok) "정답!" else "정답은 「${q.answer}」")
            }
        }
        if (shortIdx.isNotEmpty()) {
            val graded = try {
                Remote.ai(AiFeatures.QUIZ)?.gradeShort(shortIdx.map { qs[it] }, shortIdx.map { answers.getOrElse(it) { "" } })
            } catch (e: Exception) {
                Log.w(TAG, "채점 실패", e)
                null
            }
            shortIdx.forEachIndexed { j, i ->
                results[i] = graded?.getOrNull(j) ?: run {
                    val ok = Engine.gradeShortSimple(qs[i], answers.getOrElse(i) { "" })
                    QuizItemResult(ok, if (ok) "정답!" else "모범 답: ${qs[i].answer}")
                }
            }
        }
        val score = results.count { it.correct }
        val result = QuizResult(qs, answers, results, score, qs.size)
        Store.update { s ->
            val cur = s.progress[key] ?: p
            s.copy(progress = s.progress + (key to cur.copy(quizState = "done", quizScore = score)))
        }
        Remote.submission(
            id = Ids.random(20), date = dk, itemId = item.id, type = "quiz", status = "submitted",
            data = SubmissionData(title = item.title, subject = item.subject, attempt = p.attempts.coerceAtLeast(1), quiz = result),
            jpeg = null, now = now,
        )
        val wrong = qs.indices.filter { !results[it].correct }.joinToString("\n") { "✗ ${qs[it].q}" }
        Remote.push(
            "🧠 ${st.settings.studentName}: ${item.title} 퀴즈 $score/${qs.size}",
            wrong.ifBlank { "다 맞았어요!" },
            if (score * 2 < qs.size) 4 else 2,
        )
        Sync.kick(ctx)
        result
    }

    // ------------------------------------------------------------------ 종이 일과표

    /** existing: 그날 이미 있던 일정 (없으면 null). 강하게 관리 받는 기기는 이게 있으면 선생님 확인을 거친다 */
    class PaperParsed(val parsed: Ai.ParsedSchedule, val jpeg: ByteArray, val targetDate: String, val existing: Schedule?)

    suspend fun parsePaper(raw: File, targetDate: String): PaperParsed = withContext(Dispatchers.IO) {
        val prep = PhotoUtil.prepare(raw)
        raw.delete()
        val st = Store.current
        val claude = Remote.ai(AiFeatures.SCHEDULE) ?: throw AiException("AI 키가 설정되지 않아서 일과표를 읽을 수 없어요. ${st.settings.managerName}한테 사진을 보내 달라고 해요.")
        val day = Plans.load(listOf(targetDate))
        val existing = day.schedules[targetDate]
        // 모르고 올리면 이미 있던 일정이 지워진다
        if (day.offline && existing == null) throw AiException("그날 일정이 있는지 확인하지 못했어요. 인터넷을 확인하고 다시 찍어 주세요.")
        val parsed = try {
            claude.parseSchedule(b64(prep.jpeg), targetDate, st.settings.defaultQuizCount) { Ids.random(12) }
        } catch (e: Exception) {
            throw AiException("일과표를 읽지 못했어요: ${friendly(e)}", e)
        }
        PaperParsed(parsed, prep.jpeg, targetDate, existing?.takeIf { it.items.isNotEmpty() })
    }

    /**
     * merge: 그날 있던 일정에 더하기 (false 면 바꾸기).
     * 반환: true = 바로 적용됨, false = 선생님에게 확인 요청으로 보냄 (강하게 관리 받는 기기에서 그날 일정이 이미 있을 때)
     */
    fun submitPaper(ctx: Context, paper: PaperParsed, items: List<ScheduleItem>, merge: Boolean = false): Boolean {
        val st = Store.current
        val now = Clock.now()
        val subId = Ids.random(20)
        val existing = paper.existing ?: Plans.cached(paper.targetDate)?.takeIf { it.items.isNotEmpty() }
        val name = st.settings.studentName
        val title = "종이 일과표 (${paper.targetDate})"
        if (st.strong && existing != null) {
            Remote.submission(
                id = subId, date = todayKey(now), itemId = "", type = "schedule", status = "submitted",
                data = SubmissionData(title = title, schedule = ScheduleSubmissionInfo(items, applied = false, targetDate = paper.targetDate)),
                jpeg = paper.jpeg, now = now,
            )
            Remote.event("schedule_submitted", "${josa(title, "을", "를")} 올렸어요 (선생님이 확인하면 적용)", now = now)
            Remote.push("📝 $name: 일과표를 올렸어요", "${paper.targetDate} 일과표가 이미 있어서 확인을 기다려요. 제출물 탭에서 적용해 주세요.", 3)
            Sync.kick(ctx)
            return false
        }
        val all = if (merge && existing != null) existing.items + items else items
        Remote.submission(
            id = subId, date = todayKey(now), itemId = "", type = "schedule", status = "approved",
            data = SubmissionData(title = title, schedule = ScheduleSubmissionInfo(items, applied = true, targetDate = paper.targetDate)),
            jpeg = paper.jpeg, now = now,
        )
        val what = when {
            existing == null -> "사진으로 일과표를 넣었어요 (${items.size}개)"
            merge -> "사진으로 일정 ${items.size}개를 더했어요"
            else -> "사진으로 일과표를 새로 바꿨어요 (${items.size}개)"
        }
        Plans.save(ctx, paper.targetDate, existing, all, what, note = paper.parsed.note.ifBlank { null }, paperSubmissionId = subId)
        Remote.event("schedule_submitted", "$title: $what", now = now)
        Sync.kick(ctx)
        return true
    }

    // ------------------------------------------------------------------ 보호자 PIN / 잠금 해제 요청

    sealed class PinResult {
        data object Ok : PinResult()
        data class Wrong(val left: Int) : PinResult()
        data class Blocked(val untilMs: Long) : PinResult()
        data class Error(val message: String) : PinResult()
    }

    @Synchronized // 한꺼번에 여러 번 넣어도 틀린 횟수를 빠뜨리지 않게
    private fun checkPin(pin: String, purpose: String): PinResult {
        val st = Store.current
        val now = Clock.now()
        if (now < st.pinBlockedUntil) return PinResult.Blocked(st.pinBlockedUntil)
        if (st.settings.pinHash.isBlank()) return PinResult.Error("보호자 PIN이 아직 설정되지 않았어요 (선생님 앱 → 설정)")
        if (Pin.check(st.settings, pin)) {
            Store.update { it.copy(pinFailures = 0, pinBlocks = 0) }
            return PinResult.Ok
        }
        val fails = st.pinFailures + 1
        if (fails >= 5) {
            val block = Pin.blockMinutes(st.pinBlocks)
            Store.update { it.copy(pinFailures = 0, pinBlockedUntil = now + block * MIN, pinBlocks = it.pinBlocks + 1) }
            Remote.event("pin_failed", "보호자 PIN을 5번 틀렸어요 ($purpose)", now = now)
            Remote.push("🔑 ${st.settings.studentName} 태블릿: 보호자 PIN 5번 틀림", "${block}분 동안 PIN 입력이 막혀요.", 4)
            return PinResult.Blocked(now + block * MIN)
        }
        Store.update { it.copy(pinFailures = fails) }
        return PinResult.Wrong(5 - fails)
    }

    suspend fun pinUnlock(ctx: Context, pin: String): PinResult = withContext(Dispatchers.Default) {
        val r = checkPin(pin, "잠금 해제")
        if (r != PinResult.Ok) return@withContext r
        val now = Clock.now()
        val minutes = Store.current.settings.pinUnlockMinutes.coerceIn(1, 24 * 60)
        val until = now + minutes * MIN
        Store.update { s -> s.copy(progress = Engine.forgive(Sync.inputNow(s, now)), pinOverrideUntil = until) }
        val s = Store.current.settings
        Remote.event("pin_unlock", "보호자 PIN으로 ${minutes}분 동안 잠금을 풀었어요 (${Clock.hhmm(until)}까지)", now = now)
        Remote.push("🔑 ${s.studentName} 태블릿: 보호자 PIN 잠금 해제", "${Clock.hhmm(until)}까지 잠금·딴짓 차단이 꺼져요.", 4)
        Sync.kick(ctx)
        r
    }

    suspend fun pinAdmin(pin: String): PinResult = withContext(Dispatchers.Default) {
        val r = checkPin(pin, "관리자 메뉴")
        if (r == PinResult.Ok) Remote.event("pin_admin", "보호자 PIN으로 태블릿 관리자 메뉴를 열었어요")
        r
    }

    /** null = 보냄, 아니면 이유 */
    fun requestUnlock(ctx: Context, message: String): String? {
        val st = Store.current
        val now = Clock.now()
        val wait = 3 * MIN - (now - st.lastUnlockRequestAt)
        if (wait > 0) return "${(wait / 1000 + 59) / 60}분 뒤에 다시 보낼 수 있어요"
        val reasons = st.lockReasons.joinToString("\n") { Sync.describe(it, st.settings) }
        val msg = message.trim().ifBlank { "잠금 풀어 주세요" }
        Remote.event("unlock_request", msg, mapOf("reasons" to reasons), now)
        Remote.push("🙏 ${st.settings.studentName}: $msg", reasons, 4)
        Store.update { it.copy(lastUnlockRequestAt = now) }
        Sync.kick(ctx)
        return null
    }

    fun allowWifiSettings() {
        val now = Clock.now()
        // 접근성 서비스가 꺼져 있으면 그동안 무엇이든 열 수 있어서, 이어서 누르지 못하게 한다 (Sync.holdLock)
        if (GuardAccessibilityService.instance == null && now < Store.current.settingsAllowedUntil + 10 * 60_000) return
        Store.update { it.copy(settingsAllowedUntil = now + 90_000) }
    }
}
