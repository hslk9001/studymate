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
import java.io.IOException
import java.util.concurrent.TimeUnit

@kotlinx.serialization.Serializable
data class Pairing(val projectId: String, val apiKey: String, val fid: String) {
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
                if (p.isBlank() || k.isBlank() || f.length < 24) null else Pairing(p, k, f)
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
            .build()
        private val JSON_TYPE = "application/json; charset=utf-8".toMediaType()
    }

    private val root get() = "$baseUrl/v1/projects/${pairing.projectId}/databases/(default)/documents/families/${pairing.fid}"

    private fun url(path: String) = "$root/$path".toHttpUrl().newBuilder().addQueryParameter("key", pairing.apiKey).build()

    /** 문서를 읽는다. 없으면 null */
    fun get(path: String): FsDoc? {
        val req = Request.Builder().url(url(path)).get().build()
        http.newCall(req).execute().use { res ->
            if (res.code == 404) return null
            val body = res.body?.string() ?: ""
            if (!res.isSuccessful) throw FirestoreException("GET $path → ${res.code} ${body.take(200)}", res.code)
            return parseDoc(body)
        }
    }

    /** 문서를 만들거나 통째로 바꾼다 (같은 id 로 여러 번 보내도 안전). */
    fun set(path: String, strings: Map<String, String>, ints: Map<String, Long> = emptyMap(), bools: Map<String, Boolean> = emptyMap()) {
        val fields = buildJsonObject {
            strings.forEach { (k, v) -> put(k, buildJsonObject { put("stringValue", v) }) }
            ints.forEach { (k, v) -> put(k, buildJsonObject { put("integerValue", v.toString()) }) }
            bools.forEach { (k, v) -> put(k, buildJsonObject { put("booleanValue", v) }) }
        }
        val body = buildJsonObject { put("fields", fields) }.toString()
        val req = Request.Builder().url(url(path)).patch(body.toRequestBody(JSON_TYPE)).build()
        http.newCall(req).execute().use { res ->
            if (!res.isSuccessful) {
                throw FirestoreException("PATCH $path → ${res.code} ${res.body?.string()?.take(200)}", res.code)
            }
        }
    }

    private fun parseDoc(body: String): FsDoc {
        val fields = AppJson.parseToJsonElement(body).jsonObject["fields"]?.jsonObject ?: JsonObject(emptyMap())
        val strings = mutableMapOf<String, String>()
        val ints = mutableMapOf<String, Long>()
        for ((k, v) in fields) {
            val o = v as? JsonObject ?: continue
            (o["stringValue"] as? JsonPrimitive)?.let { strings[k] = it.content }
            (o["integerValue"] as? JsonPrimitive)?.let { p -> p.longOrNull?.let { ints[k] = it } ?: p.content.toLongOrNull()?.let { ints[k] = it } }
            (o["doubleValue"] as? JsonPrimitive)?.content?.toDoubleOrNull()?.let { ints[k] = it.toLong() }
        }
        return FsDoc(strings, ints)
    }

    // ---- 편의 함수 ----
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
