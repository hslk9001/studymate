package com.studymate.core

import java.security.MessageDigest
import javax.crypto.SecretKeyFactory
import javax.crypto.spec.PBEKeySpec
import java.security.SecureRandom

object Ids {
    private const val ALPHABET = "ABCDEFGHJKLMNPQRSTUVWXYZabcdefghijkmnopqrstuvwxyz23456789"
    private val rnd = SecureRandom()
    fun random(len: Int = 20): String = buildString { repeat(len) { append(ALPHABET[rnd.nextInt(ALPHABET.length)]) } }
}

object PhotoHash {
    const val W = 17
    const val H = 16

    /**
     * difference hash (256비트). gray: 가로 17 x 세로 16 개의 밝기(0~255), 행 우선.
     * 같은 사진을 다시 내거나 같은 쪽을 다시 찍으면 거리가 작다. 16진수 64글자로 돌려준다.
     */
    fun dHash(gray: IntArray): String {
        require(gray.size == W * H) { "need ${W}x$H pixels" }
        val words = LongArray(4)
        var bit = 0
        for (y in 0 until H) for (x in 0 until W - 1) {
            if (gray[y * W + x] > gray[y * W + x + 1]) words[bit / 64] = words[bit / 64] or (1L shl (bit % 64))
            bit++
        }
        return words.joinToString("") { java.lang.Long.toHexString(it).padStart(16, '0') }
    }

    fun distance(a: String, b: String): Int {
        if (a.length != 64 || b.length != 64) return 256
        var d = 0
        for (i in 0 until 4) {
            val x = java.lang.Long.parseUnsignedLong(a.substring(i * 16, i * 16 + 16), 16)
            val y = java.lang.Long.parseUnsignedLong(b.substring(i * 16, i * 16 + 16), 16)
            d += java.lang.Long.bitCount(x xor y)
        }
        return d
    }

    /** 256비트 중 이만큼 이하로 다르면 같은 사진(또는 같은 장면 재촬영)으로 의심한다 */
    const val DUPLICATE_DISTANCE = 24
}

object Pin {
    /** 이보다 큰 횟수는 지어낸 것이다. 그대로 돌리면 앱이 몇 시간씩 멈춘다 (웹은 30만 번) */
    private const val MAX_ITER = 3_000_000

    /** 5번 틀릴 때마다 막는 시간(분): 5 → 15 → 60. 맞으면 처음부터 */
    fun blockMinutes(times: Int): Int = listOf(5, 15, 60)[times.coerceIn(0, 2)]

    fun hash(salt: String, pin: String): String =
        MessageDigest.getInstance("SHA-256").digest((salt + pin).toByteArray(Charsets.UTF_8)).joinToString("") { "%02x".format(it) }

    /** 느리다 (일부러 여러 번 돌린 해시, 태블릿에서 1~3초). 화면 스레드에서 부르지 말 것. 모양: 웹 util.ts pinFields */
    fun check(settings: Settings, pin: String): Boolean {
        val want = settings.pinHash
        val p2 = want.split(':')
        val iter = p2.getOrNull(1)?.toIntOrNull()
        val got = when {
            want.isBlank() -> return false
            p2.size == 3 && p2[0] == "p2" -> {
                if (iter == null || iter !in 1..MAX_ITER || settings.pinSalt.isEmpty()) return false
                val spec = PBEKeySpec(pin.toCharArray(), settings.pinSalt.toByteArray(), iter, 256)
                "p2:$iter:" + SecretKeyFactory.getInstance("PBKDF2WithHmacSHA256").generateSecret(spec).encoded.joinToString("") { "%02x".format(it) }
            }
            else -> hash(settings.pinSalt, pin) // 예전 모양
        }
        return MessageDigest.isEqual(got.toByteArray(), want.toByteArray())
    }
}
