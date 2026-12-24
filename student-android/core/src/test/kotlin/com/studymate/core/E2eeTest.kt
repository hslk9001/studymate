package com.studymate.core

import org.junit.Assert.assertEquals
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Test

class E2eeTest {
    // 매니저 e2ee.test.ts, PC e2ee_test.go 와 같은 값: 세 곳이 같은 형식인지 확인한다
    private val key = ByteArray(32) { (it + 1).toByte() }
    private val nonce = ByteArray(12) { it.toByte() }
    private val vector = "e1:AAECAwQFBgcICQoLnaWJfE1IQXh7XtY4CfmD6EtU_RS4alN76Z3-pIZksRU"

    @Test
    fun sameBytesAsWebAndPc() {
        assertEquals(vector, E2ee.seal(key, "data", "안녕 studymate", nonce))
        assertEquals("안녕 studymate", E2ee.open(key, "data", vector))
    }

    @Test
    fun wrongKeyOrFieldCannotOpen() {
        assertNull(E2ee.open(ByteArray(32), "data", vector))
        assertNull(E2ee.open(key, "text", vector))
        assertNull(E2ee.open(null, "data", vector))
        assertNull(E2ee.open(key, "data", "plain")) // 지어낸 맨 글자
        assertEquals("plain", E2ee.open(null, "data", "plain"))
        assertEquals("2026-12-24", E2ee.open(key, "date", "2026-12-24"))
    }

    @Test
    fun plainFieldsStay() {
        val m = E2ee.sealFields(key, mapOf("date" to "2026-12-22", "data" to "{}"))
        assertEquals("2026-12-22", m["date"])
        assertTrue(m["data"]!!.startsWith("e1:"))
        assertEquals(mapOf("data" to "{}"), E2ee.sealFields(null, mapOf("data" to "{}")))
    }

    @Test
    fun inviteNumberOpensTheKeyFromTheWeb() {
        val w = "w1:lduFclqm4_pUpP8TvYOCPw.BUDbIGa5KG0cpPgjaBGWasI2ik5J4rXBQr8TYMgXJcoXRaeAe2eGQbf-PrXb69-fV8-htOg2-RIA8rVt1rMthCt4SPIc47s"
        val x = java.util.Base64.getUrlEncoder().withoutPadding().encodeToString(key)
        assertEquals(x, E2ee.unwrapKey(w, E2ee.cleanCode(" abcde-fgh23")))
        for ((box, code) in listOf(w to "ABCDEFGH24", w to "", "w1:" to "A", "w1:.a" to "A", "w1:!.!" to "A", "x" to "A")) assertNull(E2ee.unwrapKey(box, code))
    }

    @Test
    fun pairingCarriesKey() {
        val x = java.util.Base64.getUrlEncoder().withoutPadding().encodeToString(key)
        val json = """{"p":"proj","k":"api","f":"${"f".repeat(28)}","x":"$x"}"""
        val code = "SM1." + java.util.Base64.getUrlEncoder().withoutPadding().encodeToString(json.toByteArray())
        assertEquals(x, Pairing.parse(code)!!.key)
    }
}
