package com.studymate.core

import kotlinx.serialization.json.JsonObject
import kotlinx.serialization.json.JsonPrimitive
import kotlinx.serialization.json.buildJsonObject
import kotlinx.serialization.json.jsonObject
import kotlinx.serialization.json.jsonPrimitive
import kotlinx.serialization.json.longOrNull
import kotlinx.serialization.json.put
import okhttp3.HttpUrl.Companion.toHttpUrl
import okhttp3.MediaType.Companion.toMediaType
import okhttp3.OkHttpClient
import okhttp3.Request
import okhttp3.RequestBody.Companion.toRequestBody
import okhttp3.Response
import java.io.IOException
import java.util.concurrent.TimeUnit

@kotlinx.serialization.Serializable
data class Pairing(
    val projectId: String,
    val apiKey: String,
    val fid: String,
    /** 연결 코드에 들어 있던 관리 강도 (strong | weak | tutor). 비면 strong */
    val mode: String = "",
    /** 선생님이 정한 이 사람 이름 */
    val name: String = "",
    /** 종단간 암호화 키 (base64url). 비면 예전처럼 잠그지 않는다 */
    val key: String = "",
) {
    companion object {
        /** 관리 앱의 연결 코드 "SM1.<base64url(json)>" 를 읽는다. */
        fun parse(code: String): Pairing? {
            val t = code.trim()
            if (!t.startsWith("SM1.")) return null
            return try {
                val raw = String(java.util.Base64.getUrlDecoder().decode(t.substring(4).padBase64()), Charsets.UTF_8)
                val o = AppJson.parseToJsonElement(raw).jsonObject
                val p = o["p"]?.jsonPrimitive?.content ?: return null
                val k = o["k"]?.jsonPrimitive?.content ?: return null
                val f = o["f"]?.jsonPrimitive?.content ?: return null
                val m = Modes.norm(o["m"]?.jsonPrimitive?.content) ?: ""
                val n = o["n"]?.jsonPrimitive?.content ?: ""
                val x = o["x"]?.jsonPrimitive?.content?.takeIf { E2ee.keyOf(it) != null } ?: ""
                if (p.isBlank() || k.isBlank() || f.length < 24) null else Pairing(p, k, f, m, n, x)
            } catch (e: IllegalArgumentException) {
                null
            } catch (e: kotlinx.serialization.SerializationException) {
                null
            }
        }

        private fun String.padBase64(): String = this + "=".repeat((4 - length % 4) % 4)
    }
}

class FirestoreException(message: String, val code: Int = 0) : IOException(message)

/** 하나의 Firestore 문서. 큰 구조는 data(JSON 문자열)에 들어 있다. */
data class FsDoc(val strings: Map<String, String>, val ints: Map<String, Long>) {
    val data: String? get() = strings["data"]
}

/**
 * Firestore REST API 를 쓰는 아주 작은 클라이언트.
 * Firebase 안드로이드 SDK 대신 쓰는 이유: google-services.json 없이 연결 코드만으로 붙기 위해.
 */
class FirestoreRest(
    private val pairing: Pairing,
    private val http: OkHttpClient = defaultHttp,
    /** 테스트용 에뮬레이터 주소 (예: http://127.0.0.1:8080). 비우면 실제 Firestore */
    private val baseUrl: String = "https://firestore.googleapis.com",
) {
    companion object {
        val defaultHttp: OkHttpClient = OkHttpClient.Builder()
            .connectTimeout(15, TimeUnit.SECONDS)
            .readTimeout(30, TimeUnit.SECONDS)
            .writeTimeout(60, TimeUnit.SECONDS)
            .callTimeout(120, TimeUnit.SECONDS) // 주소가 여럿이면 하나씩 다 기다려 보느라 끝없이 길어진다
            .build()
        private val JSON_TYPE = "application/json; charset=utf-8".toMediaType()

        /** 한 번에 받는 답의 상한 (PC remote.go 와 같다) */
        const val MAX_BODY = 8L shl 20
    }

    /** 누가 거대한 기록을 쏟아부어도 메모리가 넘쳐 지킴이가 죽지 않게, 너무 큰 답은 읽지 않고 413 으로 끝낸다 */
    private fun Response.text(): String {
        val src = body?.source() ?: return ""
        if (src.request(MAX_BODY + 1)) throw FirestoreException("답이 너무 커요 ($MAX_BODY 바이트 넘음)", 413)
        return src.readUtf8()
    }

    private val root get() = "$baseUrl/v1/projects/${pairing.projectId}/databases/(default)/documents/families/${pairing.fid}"

    /** 종단간 암호화 키. 쓸 때 잠그고(set) 읽을 때 푼다(parseFields) — 나머지 코드는 모른다 */
    private val key = E2ee.keyOf(pairing.key)

    private fun url(path: String) = "$root/$path".toHttpUrl().newBuilder().addQueryParameter("key", pairing.apiKey).build()

    /** 문서를 읽는다. 없으면 null */
    fun get(path: String): FsDoc? {
        val req = Request.Builder().url(url(path)).get().build()
        http.newCall(req).execute().use { res ->
            if (res.code == 404) return null
            val body = res.text()
            if (!res.isSuccessful) throw FirestoreException("GET $path → ${res.code} ${body.take(200)}", res.code)
            return parseDoc(body)
        }
    }

    /** 문서를 만들거나 통째로 바꾼다 (같은 id 로 여러 번 보내도 안전). */
    fun set(path: String, strings: Map<String, String>, ints: Map<String, Long> = emptyMap(), bools: Map<String, Boolean> = emptyMap()) {
        val fields = buildJsonObject {
            E2ee.sealFields(key, strings).forEach { (k, v) -> put(k, buildJsonObject { put("stringValue", v) }) }
            ints.forEach { (k, v) -> put(k, buildJsonObject { put("integerValue", v.toString()) }) }
            bools.forEach { (k, v) -> put(k, buildJsonObject { put("booleanValue", v) }) }
        }
        val body = buildJsonObject { put("fields", fields) }.toString()
        val req = Request.Builder().url(url(path)).patch(body.toRequestBody(JSON_TYPE)).build()
        http.newCall(req).execute().use { res ->
            if (!res.isSuccessful) {
                // 갔는데 답만 못 받아 다시 보낸 기록이면 다 된 것이다. 서비스 규칙은 기록을 남기기만 하고 고치지는 못하게 한다 (firestore.service.rules)
                if (res.code == 403 && path.substringBefore('/') in setOf("events", "aiUsage", "notify") && runCatching { get(path) }.getOrNull() != null) return
                throw FirestoreException("PATCH $path → ${res.code} ${res.body?.string()?.take(200)}", res.code)
            }
        }
    }

    /** 컬렉션에서 orderField 가 큰 것부터 limit 개 (문서 id 와 함께) */
    fun listRecent(collection: String, orderField: String, limit: Int): List<Pair<String, FsDoc>> {
        val body = buildJsonObject {
            put("structuredQuery", buildJsonObject {
                put("from", kotlinx.serialization.json.JsonArray(listOf(buildJsonObject { put("collectionId", collection) })))
                put("orderBy", kotlinx.serialization.json.JsonArray(listOf(buildJsonObject {
                    put("field", buildJsonObject { put("fieldPath", orderField) })
                    put("direction", "DESCENDING")
                })))
                put("limit", limit)
            })
        }.toString()
        val u = "$root:runQuery".toHttpUrl().newBuilder().addQueryParameter("key", pairing.apiKey).build()
        val req = Request.Builder().url(u).post(body.toRequestBody(JSON_TYPE)).build()
        http.newCall(req).execute().use { res ->
            val text = res.text()
            if (!res.isSuccessful) throw FirestoreException("QUERY $collection → ${res.code} ${text.take(200)}", res.code)
            val arr = AppJson.parseToJsonElement(text) as? kotlinx.serialization.json.JsonArray ?: return emptyList()
            return arr.mapNotNull { el ->
                val d = el.jsonObject["document"]?.jsonObject ?: return@mapNotNull null
                val name = d["name"]?.jsonPrimitive?.content ?: return@mapNotNull null
                name.substringAfterLast('/') to parseFields(d["fields"]?.jsonObject)
            }
        }
    }

    /**
     * field 값이 values 중 하나인 문서들 (IN 은 한 번에 30개까지라 나눠서 묻는다).
     * select 를 주면 그 필드만 받는다 (예: 사진 빼고).
     */
    fun queryIn(collection: String, field: String, values: List<String>, select: List<String> = emptyList()): List<Pair<String, FsDoc>> {
        val out = mutableListOf<Pair<String, FsDoc>>()
        for (chunk in values.chunked(30)) {
            val body = buildJsonObject {
                put("structuredQuery", buildJsonObject {
                    put("from", kotlinx.serialization.json.JsonArray(listOf(buildJsonObject { put("collectionId", collection) })))
                    put("where", buildJsonObject {
                        put("fieldFilter", buildJsonObject {
                            put("field", buildJsonObject { put("fieldPath", field) })
                            put("op", "IN")
                            put("value", buildJsonObject {
                                put("arrayValue", buildJsonObject {
                                    put("values", kotlinx.serialization.json.JsonArray(chunk.map { v -> buildJsonObject { put("stringValue", v) } }))
                                })
                            })
                        })
                    })
                    put("limit", 2000)
                    if (select.isNotEmpty()) {
                        put("select", buildJsonObject {
                            put("fields", kotlinx.serialization.json.JsonArray(select.map { f -> buildJsonObject { put("fieldPath", f) } }))
                        })
                    }
                })
            }.toString()
            val u = "$root:runQuery".toHttpUrl().newBuilder().addQueryParameter("key", pairing.apiKey).build()
            val req = Request.Builder().url(u).post(body.toRequestBody(JSON_TYPE)).build()
            http.newCall(req).execute().use { res ->
                val text = res.text()
                if (!res.isSuccessful) throw FirestoreException("QUERY $collection → ${res.code} ${text.take(200)}", res.code)
                val arr = AppJson.parseToJsonElement(text) as? kotlinx.serialization.json.JsonArray ?: return@use
                for (el in arr) {
                    val d = el.jsonObject["document"]?.jsonObject ?: continue
                    val name = d["name"]?.jsonPrimitive?.content ?: continue
                    out += name.substringAfterLast('/') to parseFields(d["fields"]?.jsonObject)
                }
            }
        }
        return out
    }

    private fun parseDoc(body: String): FsDoc = parseFields(AppJson.parseToJsonElement(body).jsonObject["fields"]?.jsonObject)

    private fun parseFields(f: JsonObject?): FsDoc {
        val fields = f ?: JsonObject(emptyMap())
        val strings = mutableMapOf<String, String>()
        val ints = mutableMapOf<String, Long>()
        for ((k, v) in fields) {
            val o = v as? JsonObject ?: continue
            (o["stringValue"] as? JsonPrimitive)?.let { p -> E2ee.open(key, k, p.content)?.let { strings[k] = it } }
            (o["integerValue"] as? JsonPrimitive)?.let { p -> p.longOrNull?.let { ints[k] = it } ?: p.content.toLongOrNull()?.let { ints[k] = it } }
            (o["doubleValue"] as? JsonPrimitive)?.content?.toDoubleOrNull()?.let { ints[k] = it.toLong() }
        }
        return FsDoc(strings, ints)
    }

    // ---- 편의 함수 ----
    /** 날짜는 문서 이름을 믿는다. 안에 적힌 날짜만 바꿔서 일정이 없는 날처럼 만들지 못하게 */
    fun schedule(date: String): Schedule? = getJson<Schedule>("schedules/$date")?.bounded()?.copy(date = date)

    inline fun <reified T> getJson(path: String): T? {
        val d = get(path) ?: return null
        val text = d.data ?: return null
        return try {
            AppJson.decodeFromString<T>(text)
        } catch (e: kotlinx.serialization.SerializationException) {
            null
        } catch (e: IllegalArgumentException) {
            null
        }
    }

    inline fun <reified T> setJson(path: String, value: T, extraStrings: Map<String, String> = emptyMap(), now: Long = System.currentTimeMillis()) {
        set(path, mapOf("data" to AppJson.encodeToString(value)) + extraStrings, mapOf("updatedAt" to now))
    }
}
