package com.studymate.student

import android.content.Context
import android.util.Base64
import android.util.Log
import com.studymate.core.AiFeatures
import com.studymate.core.AppJson
import com.studymate.core.FirestoreException
import com.studymate.core.FirestoreRest
import com.studymate.core.Ids
import com.studymate.core.QnaAnswer
import com.studymate.core.Question
import com.studymate.core.qnaAutoNow
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.SupervisorJob
import kotlinx.coroutines.launch
import kotlinx.coroutines.withContext
import java.io.File
import java.io.IOException

/**
 * 질문함: 학생이 묻고(글·사진), 선생님(또는 AI)이 답한다. 매니저 db.ts 의 qna / qnaPhotos 와 같은 모양.
 * 보내기는 대기열(Outbox)을 거쳐서 인터넷이 없어도 잃어버리지 않는다.
 */
object Qna {
    private const val TAG = "StudyMate.Qna"
    private const val KEEP = 40
    private val scope = CoroutineScope(SupervisorJob() + Dispatchers.IO)

    /** 아직 안 읽은 답이 달린 질문 수 */
    fun unread(st: LocalState = Store.current): Int =
        st.questions.count { it.answers.size > (st.qnaSeen[it.id] ?: 0) }

    fun markSeen(q: Question) {
        Store.update { it.copy(qnaSeen = it.qnaSeen + (q.id to q.answers.size)) }
    }

    private fun write(q: Question, now: Long) {
        Outbox.add(
            OutboxOp(
                kind = "fs",
                path = "qna/${q.id}",
                strings = mapOf("data" to AppJson.encodeToString(q), "status" to q.status),
                ints = mapOf("createdAt" to q.createdAt, "updatedAt" to now),
                createdAt = now,
            ),
        )
    }

    private fun upsertLocal(q: Question) {
        Store.update { s ->
            val rest = s.questions.filter { it.id != q.id }
            s.copy(questions = (listOf(q) + rest).sortedByDescending { it.createdAt }.take(KEEP))
        }
    }

    /** 서버에 있는 지금 것 (그 사이 선생님이 단 답을 덮어쓰지 않게). 아직 안 올라갔으면 태블릿에 있는 것. 인터넷이 끊겼으면 예외 */
    private fun latest(q: Question): Question =
        Store.current.pairing?.let { Remote.fs(it).getJson<Question>("qna/${q.id}") }
            ?: Store.current.questions.firstOrNull { it.id == q.id } ?: q

    /** 질문 보내기. 사진은 선택. AI 자동 답이 켜져 있으면 바로 AI가 먼저 답해 본다. */
    suspend fun ask(ctx: Context, text: String, subject: String, rawPhoto: File?): Question = withContext(Dispatchers.IO) {
        val st = Store.current
        val now = Clock.now()
        val jpeg = rawPhoto?.let {
            try {
                PhotoUtil.prepare(it, maxSide = 1400).jpeg
            } finally {
                it.delete()
            }
        }
        val b64 = jpeg?.let { Base64.encodeToString(it, Base64.NO_WRAP) }
        val q = Question(
            id = Ids.random(20),
            text = text.trim(),
            hasPhoto = jpeg != null,
            subject = subject.trim(),
            createdAt = now,
            deviceId = st.deviceId,
            studentSeenAt = now,
        )
        if (b64 != null) {
            Outbox.add(
                OutboxOp(
                    kind = "fs",
                    path = "qnaPhotos/${q.id}",
                    strings = mapOf("photo" to b64),
                    ints = mapOf("createdAt" to now),
                    createdAt = now,
                ),
            )
        }
        write(q, now)
        upsertLocal(q)
        val name = st.settings.studentName
        Remote.push(
            "❓ $name 질문" + if (q.subject.isNotBlank()) " (${q.subject})" else "",
            q.text.ifBlank { "사진으로 질문했어요" }.take(300),
            priority = 3,
        )
        Store.current.pairing?.let { p -> scope.launch { runCatching { Outbox.flush(p) } } }
        if (st.settings.qnaAutoNow(Clock.minuteOfDay() / 60) && Remote.hasAi(st, AiFeatures.QNA)) scope.launch { autoAnswer(q, b64) }
        q
    }

    private fun autoAnswer(q: Question, photoB64: String?) {
        val ai = Remote.ai(AiFeatures.QNA) ?: return
        val text = try {
            ai.answerQuestion(q.text, q.subject, photoB64, Store.current.settings.qnaGuide, Store.current.settings.qnaGuides)
        } catch (e: Exception) {
            Log.w(TAG, "AI 답 실패: ${e.message}")
            return
        }
        if (text.isBlank()) return
        val now = Clock.now()
        val cur = runCatching { latest(q) }.getOrDefault(q)
        val nq = cur.copy(answers = cur.answers + QnaAnswer(text, now, "ai"), status = if (cur.status == "closed") "closed" else "answered")
        write(nq, now)
        upsertLocal(nq)
        Store.current.pairing?.let { runCatching { Outbox.flush(it) } }
        Remote.push("🤖 ${Store.current.settings.studentName} 질문에 AI가 답했어요", text.take(300), priority = 2)
    }

    /** 질문 닫기 (이해했어요) */
    fun close(q: Question) {
        val now = Clock.now()
        fun closed(x: Question) = x.copy(status = "closed", studentSeenAt = now)
        upsertLocal(closed(q))
        markSeen(q)
        scope.launch {
            // 끊겼으면 안 쓴다: 옛 것으로 덮어쓰면 그 사이 달린 답이 사라진다. 다시 이어지면 질문이 열린 채 보인다
            val nq = closed(runCatching { latest(q) }.getOrElse { return@launch })
            write(nq, now)
            upsertLocal(nq)
        }
    }

    /** 틱마다: 몇 분에 한 번 서버에서 내 질문들을 받아 오고, 새 답이 오면 알린다 */
    fun maybeRefresh(ctx: Context, fs: FirestoreRest, now: Long, force: Boolean = false) {
        val st = Store.current
        val open = st.questions.any { it.status != "closed" }
        val every = if (open) 60_000L else 10 * 60_000L
        if (!force && now - st.questionsFetchedAt < every) return
        val remote = try {
            fs.listRecent("qna", "createdAt", KEEP).mapNotNull { (id, d) ->
                val text = d.data ?: return@mapNotNull null
                try {
                    AppJson.decodeFromString<Question>(text).let { if (it.id.isBlank()) it.copy(id = id) else it }
                } catch (e: Exception) {
                    null
                }
            }
        } catch (e: IOException) {
            if ((e as? FirestoreException)?.code == 413) Store.update { it.copy(questionsFetchedAt = now) }
            return
        } catch (e: Exception) {
            Log.w(TAG, "질문 받기 실패: ${e.message}")
            Store.update { it.copy(questionsFetchedAt = now) }
            return
        }
        val before = st.questions.associateBy { it.id }
        val ids = remote.map { it.id }.toSet()
        // 아직 서버에 안 올라간 내 질문은 남겨 둔다
        val pending = st.questions.filter { it.id !in ids && now - it.createdAt < 3 * 24 * 3600_000L }
        val merged = (remote + pending).sortedByDescending { it.createdAt }.take(KEEP)
        // 새 답이 달린 내 질문 + 선생님이 먼저 보낸 글(주간 리포트 등, deviceId = manager)
        val fresh = merged.filter { q ->
            val old = before[q.id]
            if (old != null) q.answers.size > old.answers.size
            else st.questionsFetchedAt != 0L && q.deviceId == "manager" && q.answers.isNotEmpty()
        }
        Store.update { s ->
            // 처음 받아 올 때는 예전 답들을 이미 읽은 것으로 친다
            val seen = if (s.questionsFetchedAt == 0L) merged.associate { it.id to it.answers.size } else s.qnaSeen.filterKeys { k -> merged.any { it.id == k } }
            s.copy(questions = merged, questionsFetchedAt = now, qnaSeen = seen)
        }
        for (q in fresh) {
            val a = q.answers.last()
            val who = if (a.by == "ai") "AI" else st.settings.managerName
            val title = if (q.deviceId == "manager") "💬 ${st.settings.managerName}: ${q.text.take(40)}" else "💬 $who 답이 왔어요"
            Notifier.simple(ctx, 40 + (q.id.hashCode() and 0xff), title, a.text.take(200))
        }
    }

    fun refreshNow(ctx: Context) {
        val p = Store.current.pairing ?: return
        scope.launch {
            runCatching { Outbox.flush(p) }
            maybeRefresh(ctx.applicationContext, Remote.fs(p), Clock.now(), force = true)
        }
    }
}
