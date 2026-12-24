package com.studymate.core

import kotlinx.serialization.Serializable
import kotlinx.serialization.json.buildJsonObject
import kotlinx.serialization.json.jsonObject
import kotlinx.serialization.json.jsonPrimitive
import kotlinx.serialization.json.put
import okhttp3.HttpUrl.Companion.toHttpUrl
import okhttp3.MediaType.Companion.toMediaType
import okhttp3.OkHttpClient
import okhttp3.Request
import okhttp3.RequestBody.Companion.toRequestBody
import java.io.IOException

/** 선생님이 매니저에서 학생 구글 메일로 만든 초대. manager/src/auth.ts 의 Invite */
@Serializable
data class Invite(
    val fid: String = "", val name: String = "", val mode: String = "", val managerName: String = "", val at: Long = 0,
    /** 초대한 사람의 구글 메일 (Firestore 규칙이 진짜인지 확인한다) */
    val from: String = "",
    /** 암호화한 사람: fid 대신 공간 id, 그리고 초대 번호로 잠근 키 */
    val to: String = "", val wk: String = "",
)

class LoginException(message: String) : IOException(message)

/**
 * 구글로 로그인: 기기에서 받은 구글 ID 토큰을 Firebase 로그인으로 바꾸고(identitytoolkit),
 * 그 로그인으로 invites/{메일} 을 읽어 연결 정보를 만든다. Firebase SDK 없이 REST 로만.
 */
class GoogleLogin(
    private val projectId: String,
    private val apiKey: String,
    private val http: OkHttpClient = FirestoreRest.defaultHttp,
    private val authBase: String = "https://identitytoolkit.googleapis.com",
    private val firestoreBase: String = "https://firestore.googleapis.com",
) {
    data class Session(val idToken: String, val email: String)

    private val json = "application/json; charset=utf-8".toMediaType()

    fun signIn(googleIdToken: String): Session {
        val body = buildJsonObject {
            put("postBody", "id_token=$googleIdToken&providerId=google.com")
            put("requestUri", "http://localhost")
            put("returnSecureToken", true)
            put("returnIdpCredential", false)
        }.toString()
        val url = "$authBase/v1/accounts:signInWithIdp".toHttpUrl().newBuilder().addQueryParameter("key", apiKey).build()
        http.newCall(Request.Builder().url(url).post(body.toRequestBody(json)).build()).execute().use { res ->
            val text = res.body?.string() ?: ""
            if (!res.isSuccessful) {
                val msg = runCatching { AppJson.parseToJsonElement(text).jsonObject["error"]?.jsonObject?.get("message")?.jsonPrimitive?.content }.getOrNull() ?: ""
                throw LoginException(
                    when {
                        msg.contains("OPERATION_NOT_ALLOWED") -> "Firebase 에서 구글 로그인이 꺼져 있어요. 선생님에게 설명서의 「구글 로그인 켜기」를 부탁해 주세요."
                        msg.contains("INVALID_IDP_RESPONSE") -> "구글 로그인 확인에 실패했어요. 다시 해 주세요."
                        msg.contains("API key") || msg.contains("API_KEY") -> "앱에 넣은 Firebase 설정이 맞지 않아요."
                        else -> "로그인 실패 (${res.code}${if (msg.isNotBlank()) " $msg" else ""})"
                    },
                )
            }
            val o = AppJson.parseToJsonElement(text).jsonObject
            val idToken = o["idToken"]?.jsonPrimitive?.content ?: throw LoginException("로그인 응답이 이상해요")
            val email = o["email"]?.jsonPrimitive?.content ?: throw LoginException("구글 계정에 메일이 없어요")
            val verified = o["emailVerified"]?.jsonPrimitive?.content?.toBoolean() ?: true
            if (!verified) throw LoginException("메일 인증이 안 된 구글 계정이에요")
            return Session(idToken, email)
        }
    }

    private fun inviteRequest(s: Session) = Request.Builder()
        .url("$firestoreBase/v1/projects/$projectId/databases/(default)/documents/invites/${s.email.trim().lowercase()}".toHttpUrl())
        .header("Authorization", "Bearer ${s.idToken}")

    /** 모르는 사람의 초대를 지운다. 남겨 두면 진짜 선생님이 초대를 보낼 수 없다 */
    fun deleteInvite(s: Session) = http.newCall(inviteRequest(s).delete().build()).execute().use {
        if (!it.isSuccessful) throw LoginException("초대를 지우지 못했어요 (${it.code})")
    }

    /** 이 메일로 온 초대. 없으면 null */
    fun invite(s: Session): Invite? {
        val req = inviteRequest(s).get().build()
        http.newCall(req).execute().use { res ->
            if (res.code == 404) return null
            val text = res.body?.string() ?: ""
            if (res.code == 403) throw LoginException("초대를 읽을 권한이 없어요. 선생님에게 Firestore 규칙을 새로 넣어 달라고 해 주세요.")
            if (!res.isSuccessful) throw LoginException("초대 확인 실패 (${res.code})")
            val fields = AppJson.parseToJsonElement(text).jsonObject["fields"]?.jsonObject ?: return null
            val data = fields["data"]?.jsonObject?.get("stringValue")?.jsonPrimitive?.content ?: return null
            val inv = try {
                AppJson.decodeFromString<Invite>(data)
            } catch (e: Exception) {
                return null
            }
            return inv.takeIf { it.fid.length >= 24 || (it.to.length >= 24 && it.wk.isNotEmpty()) }?.copy(from = fields["from"]?.jsonObject?.get("stringValue")?.jsonPrimitive?.content ?: "")
        }
    }

    /** 초대 → 연결 정보 */
    fun pairing(inv: Invite, key: String = "") = Pairing(projectId, apiKey, if (inv.wk.isEmpty()) inv.fid else inv.to, Modes.norm(inv.mode) ?: "", inv.name, key)
}
