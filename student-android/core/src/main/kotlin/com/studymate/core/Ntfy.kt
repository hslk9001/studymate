package com.studymate.core

import kotlinx.serialization.Serializable
import kotlinx.serialization.json.buildJsonArray
import kotlinx.serialization.json.buildJsonObject
import kotlinx.serialization.json.put
import okhttp3.MediaType.Companion.toMediaType
import okhttp3.OkHttpClient
import okhttp3.Request
import okhttp3.RequestBody.Companion.toRequestBody
import java.io.IOException
import java.util.Base64

@Serializable
data class NtfyMsg(
    val title: String,
    val message: String,
    val tags: List<String> = emptyList(),
    val priority: Int = 3, // 1~5
)

/** 선생님 아이패드의 ntfy 앱으로 푸시 알림을 보낸다. */
class Ntfy(private val http: OkHttpClient = FirestoreRest.defaultHttp) {

    /** generic: 종단간 암호화를 켠 공간이면 ntfy 서버가 내용을 못 보게 일반 문구만 보낸다 (사진도 안 보낸다) */
    fun send(server: String, topic: String, msg0: NtfyMsg, click: String, photo0: ByteArray? = null, generic: Boolean = false) {
        if (topic.isBlank()) return
        val msg = if (generic) NtfyMsg("스터디메이트", "새 알림이 있어요. 앱에서 확인해 주세요.", priority = msg0.priority) else msg0
        val photo = if (generic) null else photo0
        val base = server.ifBlank { "https://ntfy.sh" }.trimEnd('/')
        if (photo != null) {
            try {
                sendWithPhoto(base, topic, msg, click, photo)
                return
            } catch (e: IOException) {
                // 첨부가 안 되면 글만이라도 보낸다
            }
        }
        val body = buildJsonObject {
            put("topic", topic)
            put("title", msg.title)
            put("message", msg.message)
            put("priority", msg.priority)
            if (msg.tags.isNotEmpty()) put("tags", buildJsonArray { msg.tags.forEach { add(kotlinx.serialization.json.JsonPrimitive(it)) } })
            if (click.isNotBlank()) put("click", click)
        }.toString()
        val req = Request.Builder().url(base).post(body.toRequestBody("application/json".toMediaType())).build()
        http.newCall(req).execute().use { if (!it.isSuccessful) throw IOException("ntfy ${it.code}") }
    }

    /** 사진은 PUT 본문으로 올리고, 한글 제목/내용은 RFC 2047 로 인코딩한 헤더로 보낸다. */
    private fun sendWithPhoto(base: String, topic: String, msg: NtfyMsg, click: String, photo: ByteArray) {
        val b = Request.Builder().url("$base/$topic")
            .put(photo.toRequestBody("image/jpeg".toMediaType()))
            .header("Filename", "photo.jpg")
            .header("Title", rfc2047(msg.title))
            .header("Message", rfc2047(msg.message))
            .header("Priority", msg.priority.toString())
        if (msg.tags.isNotEmpty()) b.header("Tags", msg.tags.joinToString(","))
        if (click.isNotBlank()) b.header("Click", click)
        http.newCall(b.build()).execute().use { if (!it.isSuccessful) throw IOException("ntfy ${it.code}") }
    }

    private fun rfc2047(v: String): String =
        if (v.all { it.code in 32..126 }) v else "=?UTF-8?B?" + Base64.getEncoder().encodeToString(v.toByteArray(Charsets.UTF_8)) + "?="
}
