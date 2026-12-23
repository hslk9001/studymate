package com.studymate.student

import android.util.Base64
import android.util.Log
import com.studymate.core.AppJson
import com.studymate.core.Ai
import com.studymate.core.AiUsage
import com.studymate.core.UsageDoc
import com.studymate.core.FirestoreException
import com.studymate.core.FirestoreRest
import com.studymate.core.Ids
import com.studymate.core.Pairing
import com.studymate.core.SubmissionData
import kotlinx.serialization.Serializable
import okhttp3.OkHttpClient
import java.io.File
import java.io.IOException
import java.util.concurrent.ConcurrentLinkedQueue

/** 보내기 대기열의 한 건. 인터넷이 없을 때도 잃어버리지 않게 파일로 저장한다. */
@Serializable
data class OutboxOp(
    val kind: String, // fs (예전 버전이 남긴 다른 종류는 그냥 지운다)
    val path: String = "",
    val strings: Map<String, String> = emptyMap(),
    val ints: Map<String, Long> = emptyMap(),
    val createdAt: Long = 0,
)

object Outbox {
    private const val TAG = "StudyMate.Outbox"
    private val dir: File get() = File(Store.filesDir, "outbox").apply { mkdirs() }
    /** 보내는 동안 잡고 있다 (인터넷이 느리면 몇십 초). add 는 화면에서도 부르니 이것을 기다리면 안 된다 */
    private val lock = Any()
    /** 저장 공간이 꽉 차서 파일로 못 남긴 기록. 앱이 꺼지면 사라진다 */
    private val unsaved = ConcurrentLinkedQueue<OutboxOp>()

    /** 기록·알림용 add: 저장 공간을 일부러 채워도 기록 하나 못 남긴 것 때문에 잠금까지 멈추지 않게 */
    fun addRecord(op: OutboxOp) {
        try {
            add(op)
        } catch (e: IOException) {
            Log.w(TAG, "파일로 못 남김: ${e.message}")
            if (unsaved.size < 300) unsaved.add(op)
        }
    }

    private var last = 0L

    /** 이름의 숫자가 곧 보내는 순서다. 서버 시각을 받아 시계가 뒤로 가도, 같은 순간에 둘이 와도 넣은 순서를 지킨다 */
    @Synchronized
    private fun next(): Long {
        if (last == 0L) last = dir.list().orEmpty().maxOfOrNull { it.substringBefore('_').toLongOrNull() ?: 0 } ?: 0
        last = maxOf(Clock.now(), last + 1)
        return last
    }

    fun add(op: OutboxOp) {
        val f = File(dir, "%013d_%s.json".format(next(), Ids.random(6)))
        // 다 쓴 다음에 이름을 바꿔서, 쓰는 중인 것을 flush 가 읽지 않게
        val tmp = File(f.path + ".tmp")
        tmp.writeText(AppJson.encodeToString(op))
        tmp.renameTo(f)
    }

    fun size(): Int = (dir.listFiles()?.size ?: 0) + unsaved.size

    fun clear() {
        synchronized(lock) {
            dir.deleteRecursively()
            unsaved.clear()
        }
    }

    /** 잇따라 이만큼 거절되면 기록 하나가 아니라 공간이 막힌 것으로 본다 */
    private const val REFUSED_MAX = 20

    /** 순서대로 보낸다. 네트워크가 안 되면 멈추고 다음 기회에 다시. */
    fun flush(pairing: Pairing, fs: FirestoreRest = Remote.fs(pairing)): Unit = synchronized(lock) {
        val files = dir.listFiles().orEmpty().filter { it.name.endsWith(".json") }.sortedBy { it.name }
        val refused = ArrayList<File>()
        for (f in files) {
            val op = try {
                AppJson.decodeFromString<OutboxOp>(f.readText())
            } catch (e: Exception) {
                f.delete(); continue
            }
            // 알림은 하루 지나면 의미가 없으니 버린다. 다른 기록은 계속 다시 보낸다.
            val stale = op.path.startsWith("notify/") && Clock.now() - op.createdAt > 24 * 3600_000L
            when (send(fs, op)) {
                200 -> {
                    f.delete()
                    // 뒤의 것은 받으면서 이것만 거절했다. 두면 뒤에 쌓인 인증 사진까지 영영 막는다
                    refused.forEach { it.delete() }
                    refused.clear()
                }
                403 -> {
                    if (stale) f.delete() else refused += f
                    if (refused.size >= REFUSED_MAX) return
                }
                else -> {
                    if (stale) f.delete()
                    return
                }
            }
        }
        while (true) {
            val op = unsaved.peek() ?: return
            if (send(fs, op) != 200) return
            unsaved.remove(op)
        }
    }

    /** 200: 끝난 것 (보냈거나 버린다). 403: 규칙이 거절했다. 0: 지금은 안 되니 다음에 */
    private fun send(fs: FirestoreRest, op: OutboxOp): Int = try {
        if (op.kind == "fs") fs.set(op.path, op.strings, op.ints)
        200
    } catch (e: IOException) {
        when ((e as? FirestoreException)?.code ?: 0) {
            403 -> 403
            408, 429 -> 0
            // 나머지 400 대는 다시 보내도 안 되니 버린다
            in 400..499 -> 200.also { Log.w(TAG, "버림: ${op.path} ${e.message}") }
            else -> 0
        }
    }
}

/** 서버(Firestore, AI)와 주고받는 것들. */
object Remote {
    val http: OkHttpClient = FirestoreRest.defaultHttp.newBuilder()
        .addNetworkInterceptor { chain ->
            val res = chain.proceed(chain.request())
            res.headers.getDate("Date")?.let { Clock.onServerTime(it.time) }
            res
        }
        .build()

    fun fs(p: Pairing) = FirestoreRest(p, http)

    private val aiCache = HashMap<String, Pair<String, Ai?>>()

    init {
        // AI를 부를 때마다 쓴 토큰을 모아 둔다 (선생님이 매니저에서 이번 달 비용을 볼 수 있게)
        Ai.usageListener = { u -> usage(u) }
    }

    /** 이 기능에 선생님이 고른 AI (기능별로 고른 게 없으면 기본 AI). API 키가 없으면 null */
    @Synchronized
    fun ai(feature: String): Ai? {
        val st = Store.current
        val r = Ai.resolve(st.settings, st.secrets, feature)
        val k = listOf(r.provider, r.model, st.secrets.keyFor(r.provider)).joinToString("|")
        val hit = aiCache[feature]
        if (hit != null && hit.first == k) return hit.second
        val made = Ai.of(st.settings, st.secrets, feature, http)
        aiCache[feature] = k to made
        return made
    }

    /** 이 기능에 쓸 AI 키가 있는지 */
    fun hasAi(st: LocalState = Store.current, feature: String? = null): Boolean = Ai.hasKey(st.settings, st.secrets, feature)

    /** AI 사용량 한 건을 aiUsage/ 에 남긴다 (대기열을 거친다) */
    fun usage(u: AiUsage, now: Long = Clock.now()) {
        Outbox.addRecord(
            OutboxOp(
                kind = "fs",
                path = "aiUsage/${Ids.random(20)}",
                strings = mapOf(
                    "month" to Clock.today(now).toString().take(7),
                    "data" to AppJson.encodeToString(UsageDoc(u.feature, u.provider, u.model, u.inTok, u.outTok, now, Store.current.deviceId, "android")),
                ),
                ints = mapOf("at" to now),
            ),
        )
    }

    // ---- 보내기 (전부 대기열을 거친다) ----

    fun event(type: String, text: String, data: Map<String, String> = emptyMap(), now: Long = Clock.now()) {
        Outbox.addRecord(
            OutboxOp(
                kind = "fs",
                path = "events/${Ids.random(20)}",
                strings = mapOf(
                    "date" to Clock.today(now).toString(),
                    "type" to type,
                    // 서비스 규칙이 큰 기록을 거절하고, 거절당하면 뒤 기록까지 못 간다 (firestore.service.rules small)
                    "text" to text.take(2000),
                    "data" to (AppJson.encodeToString(data).takeIf { it.length <= 8000 } ?: "{}"),
                    "deviceId" to Store.current.deviceId,
                ),
                ints = mapOf("at" to now),
                createdAt = now,
            ),
        )
    }

    fun submission(
        id: String,
        date: String,
        itemId: String,
        type: String,
        status: String,
        data: SubmissionData,
        jpeg: ByteArray?,
        now: Long = Clock.now(),
    ) {
        Outbox.add(
            OutboxOp(
                kind = "fs",
                path = "submissions/$id",
                strings = mapOf(
                    "date" to date,
                    "itemId" to itemId,
                    "type" to type,
                    "status" to status,
                    "data" to AppJson.encodeToString(data),
                    "photo" to (jpeg?.let { Base64.encodeToString(it, Base64.NO_WRAP) } ?: ""),
                ),
                ints = mapOf("createdAt" to now),
                createdAt = now,
            ),
        )
    }

    fun push(title: String, message: String, priority: Int = 3) {
        // 제목·내용은 FirestoreRest.set 이 공간 키로 잠근다 (웹 db.notify, PC pushLocked 와 같은 모양). 잠긴 글이 서버에서 잘리면 못 풀어서 먼저 줄인다
        if (!Store.current.settings.pushOn) return
        val now = Clock.now()
        Outbox.addRecord(
            OutboxOp(
                kind = "fs",
                path = "notify/${Ids.random(20)}",
                strings = mapOf("t" to title.take(100), "b" to message.take(500)),
                ints = mapOf("p" to priority.toLong(), "at" to now),
                createdAt = now,
            ),
        )
    }

    fun writeDoc(path: String, json: String, extra: Map<String, String> = emptyMap(), now: Long = Clock.now()) {
        Outbox.add(
            OutboxOp(
                kind = "fs",
                path = path,
                strings = mapOf("data" to json) + extra,
                ints = mapOf("updatedAt" to now),
                createdAt = now,
            ),
        )
    }
}
