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
import com.studymate.core.Ntfy
import com.studymate.core.NtfyMsg
import com.studymate.core.Pairing
import com.studymate.core.SubmissionData
import kotlinx.serialization.Serializable
import okhttp3.OkHttpClient
import java.io.File
import java.io.IOException

/** 보내기 대기열의 한 건. 인터넷이 없을 때도 잃어버리지 않게 파일로 저장한다. */
@Serializable
data class OutboxOp(
    val kind: String, // fs | ntfy
    val path: String = "",
    val strings: Map<String, String> = emptyMap(),
    val ints: Map<String, Long> = emptyMap(),
    val ntfy: NtfyMsg? = null,
    val photoFile: String = "",
    val createdAt: Long = 0,
    val tries: Int = 0,
)

object Outbox {
    private const val TAG = "StudyMate.Outbox"
    private val dir: File get() = File(Store.filesDir, "outbox").apply { mkdirs() }
    private val lock = Any()

    fun add(op: OutboxOp): Unit = synchronized(lock) {
        val name = "%013d_%s.json".format(System.currentTimeMillis(), Ids.random(6))
        File(dir, name).writeText(AppJson.encodeToString(op))
    }

    fun size(): Int = dir.listFiles()?.size ?: 0

    fun clear() {
        synchronized(lock) { dir.deleteRecursively() }
    }

    /** 순서대로 보낸다. 네트워크가 안 되면 멈추고 다음 기회에 다시. */
    fun flush(pairing: Pairing): Unit = synchronized(lock) {
        val files = dir.listFiles()?.filter { it.name.endsWith(".json") }?.sortedBy { it.name } ?: return
        val fs = Remote.fs(pairing)
        val settings = Store.current.settings
        for (f in files) {
            val op = try {
                AppJson.decodeFromString<OutboxOp>(f.readText())
            } catch (e: Exception) {
                f.delete(); continue
            }
            try {
                when (op.kind) {
                    "fs" -> fs.set(op.path, op.strings, op.ints)
                    "ntfy" -> {
                        val photo = op.photoFile.takeIf { it.isNotBlank() }?.let { File(Store.photosDir, it) }?.takeIf { it.exists() }?.readBytes()
                        if (settings.ntfyTopic.isNotBlank() && op.ntfy != null) {
                            Remote.ntfy.send(settings.ntfyServer, settings.ntfyTopic, op.ntfy, settings.managerUrl, photo, generic = pairing.key.isNotEmpty())
                        }
                    }
                }
                f.delete()
            } catch (e: FirestoreException) {
                // 400 대(권한 제외)는 다시 보내도 안 되니 버린다
                if (e.code in 400..499 && e.code != 403 && e.code != 429 && e.code != 408) {
                    Log.w(TAG, "버림: ${op.path} ${e.message}")
                    f.delete()
                } else {
                    bump(f, op); return
                }
            } catch (e: IOException) {
                bump(f, op); return
            }
        }
    }

    private fun bump(f: File, op: OutboxOp) {
        // ntfy 는 하루 지나면 의미가 없으니 버린다. Firestore 기록은 계속 다시 보낸다.
        if (op.kind == "ntfy" && System.currentTimeMillis() - op.createdAt > 24 * 3600_000L) {
            f.delete(); return
        }
        f.writeText(AppJson.encodeToString(op.copy(tries = op.tries + 1)))
    }
}

/** 서버(Firestore, ntfy, AI)와 주고받는 것들. */
object Remote {
    val http: OkHttpClient = FirestoreRest.defaultHttp.newBuilder()
        .addNetworkInterceptor { chain ->
            val res = chain.proceed(chain.request())
            res.headers.getDate("Date")?.let { Clock.onServerTime(it.time) }
            res
        }
        .build()

    val ntfy = Ntfy(http)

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
        Outbox.add(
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
        Outbox.add(
            OutboxOp(
                kind = "fs",
                path = "events/${Ids.random(20)}",
                strings = mapOf(
                    "date" to Clock.today(now).toString(),
                    "type" to type,
                    "text" to text,
                    "data" to AppJson.encodeToString(data),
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

    fun push(title: String, message: String, priority: Int = 3, tags: List<String> = emptyList(), photoFile: String = "") {
        // 자체 푸시: 제목·내용은 FirestoreRest.set 이 공간 키로 잠근다 (웹 db.notify, PC pushLocked 와 같은 모양)
        if (Store.current.settings.pushOn) {
            val now = Clock.now()
            Outbox.add(
                OutboxOp(
                    kind = "fs",
                    path = "notify/${Ids.random(20)}",
                    strings = mapOf("t" to title, "b" to message),
                    ints = mapOf("p" to priority.toLong(), "at" to now),
                    createdAt = now,
                ),
            )
        }
        if (Store.current.settings.ntfyTopic.isBlank()) return
        Outbox.add(
            OutboxOp(
                kind = "ntfy",
                ntfy = NtfyMsg(title, message, tags, priority),
                photoFile = if (Store.current.settings.ntfyPhotos) photoFile else "",
                createdAt = Clock.now(),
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
