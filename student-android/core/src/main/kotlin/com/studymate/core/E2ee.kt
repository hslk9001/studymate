package com.studymate.core

import java.security.GeneralSecurityException
import java.security.SecureRandom
import java.util.Base64
import javax.crypto.Cipher
import javax.crypto.SecretKeyFactory
import javax.crypto.spec.GCMParameterSpec
import javax.crypto.spec.PBEKeySpec
import javax.crypto.spec.SecretKeySpec

/**
 * 종단간 암호화. 매니저 manager/src/e2ee.ts, PC internal/remote/e2ee.go 와 같은 형식:
 * "e1:" + base64url(nonce 12 | AES-256-GCM 암호문 | 태그 16), AAD = 필드 이름.
 * 키는 연결 코드(QR)의 x 로만 온다. Firebase 에는 잠긴 글자만 간다.
 */
object E2ee {
    private const val PREFIX = "e1:"

    /** 검색·규칙·서버가 쓰는, 잠그지 않는 필드 */
    val PLAIN = setOf("date", "month", "owner", "blocked")

    private val rnd = SecureRandom()

    fun keyOf(s: String?): ByteArray? {
        if (s.isNullOrEmpty()) return null
        return try {
            Base64.getUrlDecoder().decode(s.pad()).takeIf { it.size == 32 }
        } catch (e: IllegalArgumentException) {
            null
        }
    }

    fun seal(k: ByteArray, field: String, text: String, nonce: ByteArray = ByteArray(12).also(rnd::nextBytes)): String {
        val c = Cipher.getInstance("AES/GCM/NoPadding")
        c.init(Cipher.ENCRYPT_MODE, SecretKeySpec(k, "AES"), GCMParameterSpec(128, nonce))
        c.updateAAD(field.toByteArray(Charsets.UTF_8))
        return PREFIX + Base64.getUrlEncoder().withoutPadding().encodeToString(nonce + c.doFinal(text.toByteArray(Charsets.UTF_8)))
    }

    /** 잠긴 값이면 푼다. 키가 없거나 틀리면 null (없는 필드처럼). 잠겨 있어야 할 자리에 있는 맨 글자도 버린다: 키 없는 사람(서버를 뚫은 사람 등)이 지어낸 것이다 */
    fun open(k: ByteArray?, field: String, v: String): String? {
        if (!v.startsWith(PREFIX)) return v.takeIf { k == null || field in PLAIN }
        if (k == null) return null
        return try {
            val b = Base64.getUrlDecoder().decode(v.substring(PREFIX.length).pad())
            if (b.size < 28) return null
            val c = Cipher.getInstance("AES/GCM/NoPadding")
            c.init(Cipher.DECRYPT_MODE, SecretKeySpec(k, "AES"), GCMParameterSpec(128, b, 0, 12))
            c.updateAAD(field.toByteArray(Charsets.UTF_8))
            String(c.doFinal(b, 12, b.size - 12), Charsets.UTF_8)
        } catch (e: GeneralSecurityException) {
            null
        } catch (e: IllegalArgumentException) {
            null
        }
    }

    /** 쓰기 전: PLAIN 이 아닌 글자 필드를 모두 잠근다. 키가 없으면 그대로 */
    fun sealFields(k: ByteArray?, m: Map<String, String>): Map<String, String> =
        if (k == null) m else m.mapValues { (f, v) -> if (f in PLAIN) v else seal(k, f, v) }

    /** 초대 번호를 소문자나 빈칸·줄표를 섞어 넣어도 되게 */
    fun cleanCode(s: String): String = s.uppercase(java.util.Locale.ROOT).filter { it in 'A'..'Z' || it in '0'..'9' }

    /** 초대 번호로 잠근 키를 푼다 (e2ee.ts 의 wrapKey). 번호가 틀리면 null */
    fun unwrapKey(w: String, code: String): String? {
        val parts = w.removePrefix("w1:").split('.')
        if (!w.startsWith("w1:") || parts.size != 2 || code.isEmpty()) return null
        return try {
            val spec = PBEKeySpec(code.toCharArray(), Base64.getUrlDecoder().decode(parts[0].pad()), 600_000, 256)
            open(SecretKeyFactory.getInstance("PBKDF2WithHmacSHA256").generateSecret(spec).encoded, "wrap", PREFIX + parts[1])?.takeIf { keyOf(it) != null }
        } catch (e: IllegalArgumentException) {
            null
        }
    }

    private fun String.pad(): String = this + "=".repeat((4 - length % 4) % 4)
}
