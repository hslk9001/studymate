package com.studymate.core

import kotlinx.serialization.json.JsonObject
import kotlinx.serialization.json.jsonArray
import kotlinx.serialization.json.jsonObject
import kotlinx.serialization.json.jsonPrimitive
import okhttp3.mockwebserver.MockResponse
import okhttp3.mockwebserver.MockWebServer
import org.junit.Assert.assertEquals
import org.junit.Assert.assertThrows
import org.junit.Assert.assertTrue
import org.junit.Assume.assumeTrue
import org.junit.Test

class NetworkTest {
    private fun claudeReply(json: String) = MockResponse().setHeader("Content-Type", "application/json").setBody(
        AppJson.encodeToString(
            JsonObject.serializer(),
            AppJson.parseToJsonElement(
                """{"id":"msg_1","type":"message","role":"assistant","model":"claude-opus-5-5",
                "content":[{"type":"text","text":${AppJson.encodeToString(kotlinx.serialization.serializer<String>(), json)}}],
                "stop_reason":"end_turn","stop_sequence":null,"usage":{"input_tokens":5,"output_tokens":5}}""",
            ).jsonObject,
        ),
    )

    @Test
    fun judgeRequestShapeAndParsing() {
        val server = MockWebServer()
        server.enqueue(claudeReply("""{"verdict":"retake","score":20,"summary":"빈 노트","reasons":["풀이 없음"],"student_feedback":"풀이가 보이게 찍어줘","manager_note":""}"""))
        server.start()
        val c = Ai("sk-test", "claude-opus-5-5", server.url("/").toString().trimEnd('/'))
        val item = ScheduleItem(id = "m", start = "09:00", end = "10:30", title = "수학 쎈", subject = "수학", detail = "p.30", requirePhoto = true, criteria = "풀이 과정")
        val v = c.judgePhoto(item, "QUJD", Settings(strictness = "strict"), 2, "더 가까이", "10:31", DuplicateInfo("old", 3))
        assertEquals("retake", v.verdict)
        assertEquals("풀이가 보이게 찍어줘", v.studentFeedback)
        val req = server.takeRequest()
        assertEquals("/v1/messages", req.path?.substringBefore('?'))
        assertTrue(req.getHeader("anthropic-beta")!!.contains("server-side-fallback-2026-07-01"))
        assertEquals("sk-test", req.getHeader("x-api-key") ?: req.getHeader("authorization")?.removePrefix("Bearer "))
        val body = AppJson.parseToJsonElement(req.body.readUtf8()).jsonObject
        assertEquals("claude-opus-5-5", body["model"]!!.jsonPrimitive.content)
        assertEquals("default", body["fallbacks"]!!.jsonPrimitive.content)
        val oc = body["output_config"]!!.jsonObject
        assertEquals("medium", oc["effort"]!!.jsonPrimitive.content)
        assertEquals("json_schema", oc["format"]!!.jsonObject["type"]!!.jsonPrimitive.content)
        assertTrue(oc["format"]!!.jsonObject["schema"]!!.jsonObject["required"]!!.jsonArray.size == 6)
        assertTrue(body["system"]!!.jsonPrimitive.content.contains("Strictness: strict"))
        val content = body["messages"]!!.jsonArray[0].jsonObject["content"]!!.jsonArray
        assertEquals("image", content[0].jsonObject["type"]!!.jsonPrimitive.content)
        assertEquals("image/jpeg", content[0].jsonObject["source"]!!.jsonObject["media_type"]!!.jsonPrimitive.content)
        val txt = content[1].jsonObject["text"]!!.jsonPrimitive.content
        assertTrue(txt.contains("인증 기준(선생님이 적음): 풀이 과정"))
        assertTrue(txt.contains("2번째"))
        assertTrue(txt.contains("예전에 낸 사진과 거의 같아요"))
        assertTrue(!body.containsKey("thinking"))
        server.shutdown()
    }

    @Test
    fun haikuHasNoFallbackAndQuizParses() {
        val server = MockWebServer()
        server.enqueue(claudeReply("""{"questions":[{"type":"mc","q":"apple?","choices":["사과","배","감","귤"],"answer":"사과","explanation":"."},{"type":"short","q":"2+2?","choices":[],"answer":"4","explanation":""}]}"""))
        server.enqueue(claudeReply("""{"results":[{"correct":true,"feedback":"좋아"},{"correct":false,"feedback":"정답은 4야"}]}"""))
        server.start()
        val c = Ai("sk-test", "claude-haiku-5-5", server.url("/").toString().trimEnd('/'))
        val qs = c.generateQuiz(ScheduleItem(title = "영어", subject = "영어"), 2, listOf("QUJD"))
        assertEquals(2, qs.size)
        assertEquals(4, qs[0].choices.size)
        assertEquals(0, qs[1].choices.size)
        val r1 = server.takeRequest()
        assertTrue(r1.getHeader("anthropic-beta") == null || !r1.getHeader("anthropic-beta")!!.contains("fallback"))
        assertTrue(!AppJson.parseToJsonElement(r1.body.readUtf8()).jsonObject.containsKey("fallbacks"))
        val g = c.gradeShort(qs, listOf("사과", "5"))
        assertEquals(listOf(true, false), g.map { it.correct })
        val r2 = AppJson.parseToJsonElement(server.takeRequest().body.readUtf8()).jsonObject
        assertEquals("low", r2["output_config"]!!.jsonObject["effort"]!!.jsonPrimitive.content)
        server.shutdown()
    }

    /** 서비스 규칙은 기록을 고쳐 쓰지 못하게 한다. 이미 간 기록을 다시 보내 403 이 와도 대기열이 막히면 안 된다 */
    @Test
    fun resentRecordCountsAsSent() {
        val server = MockWebServer()
        server.start()
        val fs = FirestoreRest(Pairing("p", "k", "f".repeat(24)), baseUrl = server.url("/").toString().trimEnd('/'))
        server.enqueue(MockResponse().setResponseCode(403))
        server.enqueue(MockResponse().setBody("""{"name":"x","fields":{}}"""))
        fs.set("events/a", mapOf("type" to "tamper"))
        // 정말로 막힌 것(기록이 거기 없음)과 고칠 수 있는 문서는 그대로 실패로 알린다
        server.enqueue(MockResponse().setResponseCode(403))
        server.enqueue(MockResponse().setResponseCode(404))
        assertEquals(403, assertThrows(FirestoreException::class.java) { fs.set("events/b", emptyMap()) }.code)
        server.enqueue(MockResponse().setResponseCode(403))
        assertEquals(403, assertThrows(FirestoreException::class.java) { fs.set("devices/a", emptyMap()) }.code)
        assertEquals(5, server.requestCount)
        server.shutdown()
    }

    @Test
    fun scheduleParse() {
        val server = MockWebServer()
        server.enqueue(claudeReply("""{"items":[{"start":"13:00","end":"15:00","title":"과학","subject":"과학","detail":"","kind":"study","require_photo":true},{"start":"9:00","end":"10:30","title":"수학","subject":"수학","detail":"p.3","kind":"study","require_photo":true},{"start":"bad","end":"x","title":"?","subject":"","detail":"","kind":"rest","require_photo":false}],"note":"n","uncertain":[]}"""))
        server.start()
        var n = 0
        val r = Ai("k", "claude-opus-5-5", server.url("/").toString().trimEnd('/')).parseSchedule("QUJD", "2026-12-21", 3) { "id${n++}" }
        assertEquals(listOf("09:00", "13:00"), r.items.map { it.start })
        assertEquals("none", r.items[0].quiz.mode) // 수학: 복습 퀴즈 없음
        assertEquals("auto", r.items[1].quiz.mode) // 과학: 개념 페이지로 복습 퀴즈
        server.shutdown()
    }

    @Test
    fun classifyAppRequestAndParsing() {
        val server = MockWebServer()
        server.enqueue(claudeReply("""{"entertainment":true,"category":"game","label":"브롤스타즈","site":"","reason":"모바일 대전 게임이에요"}"""))
        server.enqueue(claudeReply("""{"entertainment":false,"category":"weird","label":"","site":"","reason":"사전 앱"}"""))
        server.start()
        val c = Ai("k", "claude-opus-5-5", server.url("/").toString().trimEnd('/'))
        val v = c.classifyApp("com.supercell.brawlstars", "Brawl Stars", "game", 123L)
        assertTrue(v.entertainment)
        assertEquals("game", v.category)
        assertEquals("브롤스타즈", v.label)
        assertEquals("com.supercell.brawlstars", v.app)
        assertEquals(123L, v.at)
        val req = AppJson.parseToJsonElement(server.takeRequest().body.readUtf8()).jsonObject
        assertEquals("low", req["output_config"]!!.jsonObject["effort"]!!.jsonPrimitive.content)
        val text = req["messages"]!!.jsonArray[0].jsonObject["content"]!!.jsonArray[0].jsonObject["text"]!!.jsonPrimitive.content
        assertTrue(text, text.contains("com.supercell.brawlstars") && text.contains("Brawl Stars"))
        assertTrue(req["system"].toString().contains("entertainment"))
        // 모르는 분류는 other, 빈 이름은 기기 이름으로
        val v2 = c.classifyApp("com.dict", "사전", "", 1L)
        assertEquals("other", v2.category)
        assertEquals("사전", v2.label)
        server.shutdown()
    }

    @Test
    fun refusalIsAnError() {
        val server = MockWebServer()
        server.enqueue(MockResponse().setHeader("Content-Type", "application/json").setBody(
            """{"id":"m","type":"message","role":"assistant","model":"claude-opus-5-5","content":[],"stop_reason":"refusal","stop_sequence":null,"usage":{"input_tokens":1,"output_tokens":0}}""",
        ))
        server.start()
        try {
            Ai("k", "claude-opus-5-5", server.url("/").toString().trimEnd('/')).generateQuiz(ScheduleItem(title = "x"), 1, emptyList())
            throw AssertionError("expected refusal")
        } catch (e: AiException) {
            assertTrue(e.message!!.contains("처리하지"))
        }
        server.shutdown()
    }

    /** FIRESTORE_EMULATOR=127.0.0.1:8080 일 때만: 실제 규칙이 걸린 에뮬레이터와 주고받기 */
    @Test
    fun firestoreRoundTrip() {
        val emu = System.getenv("FIRESTORE_EMULATOR") ?: ""
        assumeTrue(emu.isNotBlank())
        val fid = Ids.random(28)
        val fs = FirestoreRest(Pairing("demo-studymate", "demo-key", fid), baseUrl = "http://$emu")
        assertEquals(null, fs.get("config/command"))
        val status = DeviceStatus(lastSeen = 123, battery = 50, locked = true, lockReasons = listOf(LockReason("manual", message = "다시 해")))
        fs.setJson("config/device", status)
        val back = fs.getJson<DeviceStatus>("config/device")!!
        assertEquals(50, back.battery)
        assertEquals("다시 해", back.lockReasons[0].message)
        fs.set("submissions/abc", mapOf("date" to "2026-12-21", "data" to "{}", "photo" to "QUJD"), mapOf("createdAt" to 99L))
        val sub = fs.get("submissions/abc")!!
        assertEquals("QUJD", sub.strings["photo"])
        assertEquals(99L, sub.ints["createdAt"])
        // 날짜 IN 묻기: 30개가 넘으면 나눠서 묻고, select 하면 사진은 안 온다
        val dates = (0 until 35).map { "2026-10-x$it" } + "2026-12-21"
        val rows = fs.queryIn("submissions", "date", dates, select = listOf("date", "data", "createdAt"))
        assertEquals(listOf("abc"), rows.map { it.first })
        assertEquals("2026-12-21", rows[0].second.strings["date"])
        assertEquals(null, rows[0].second.strings["photo"])
        assertEquals(99L, rows[0].second.ints["createdAt"])
        // 짧은 가족 id 는 규칙에서 막힌다
        val bad = FirestoreRest(Pairing("demo-studymate", "demo-key", "short"), baseUrl = "http://$emu")
        try {
            bad.set("config/x", mapOf("a" to "b"))
            throw AssertionError("rules should reject")
        } catch (e: FirestoreException) {
            assertEquals(403, e.code)
        }
    }

    @Test
    fun geminiRequestShapeAndParsing() {
        val server = MockWebServer()
        val inner = """{"answer":"근의 공식을 써 봐"}"""
        server.enqueue(
            MockResponse().setHeader("Content-Type", "application/json").setBody(
                """{"candidates":[{"content":{"parts":[{"text":"생각","thought":true},{"text":${AppJson.encodeToString(kotlinx.serialization.serializer<String>(), inner)}}]},"finishReason":"STOP"}]}""",
            ),
        )
        server.enqueue(MockResponse().setResponseCode(429).setBody("""{"error":{"message":"quota"}}"""))
        server.enqueue(MockResponse().setBody("""{"candidates":[{"finishReason":"SAFETY"}]}"""))
        server.start()
        val ai = Ai("AIzaKEY", "gemini-test", server.url("/").toString().trimEnd('/'), provider = "gemini")
        assertEquals("근의 공식을 써 봐", ai.answerQuestion("x^2-5x+6=0", "수학", "QUJD"))
        val req = server.takeRequest()
        assertEquals("/v1beta/models/gemini-test:generateContent", req.path)
        assertEquals("AIzaKEY", req.getHeader("x-goog-api-key"))
        val body = AppJson.parseToJsonElement(req.body.readUtf8()).jsonObject
        assertTrue(body["systemInstruction"]!!.jsonObject["parts"]!!.jsonArray[0].jsonObject["text"]!!.jsonPrimitive.content.contains("tutor"))
        val parts = body["contents"]!!.jsonArray[0].jsonObject["parts"]!!.jsonArray
        assertEquals("image/jpeg", parts[0].jsonObject["inlineData"]!!.jsonObject["mimeType"]!!.jsonPrimitive.content)
        assertTrue(parts[1].jsonObject["text"]!!.jsonPrimitive.content.contains("과목: 수학"))
        val gc = body["generationConfig"]!!.jsonObject
        assertEquals("application/json", gc["responseMimeType"]!!.jsonPrimitive.content)
        assertEquals("object", gc["responseJsonSchema"]!!.jsonObject["type"]!!.jsonPrimitive.content)
        val e1 = runCatching { ai.answerQuestion("a", "", null) }.exceptionOrNull()
        assertTrue(e1 is AiException && e1.message!!.contains("한도"))
        val e2 = runCatching { ai.answerQuestion("a", "", null) }.exceptionOrNull()
        assertTrue(e2 is AiException && e2.message!!.contains("처리하지 않았어요"))
        server.shutdown()
    }

    @Test
    fun geminiNewAqKeyRetriesInQueryAndExplains() {
        val server = MockWebServer()
        val rejected = """{"error":{"code":401,"message":"API key not valid. Please pass a valid API key.","status":"UNAUTHENTICATED","details":[{"reason":"ACCESS_TOKEN_TYPE_UNSUPPORTED"}]}}"""
        server.enqueue(MockResponse().setResponseCode(401).setBody(rejected))
        server.enqueue(MockResponse().setBody("""{"candidates":[{"content":{"parts":[{"text":"{\"answer\":\"ok\"}"}]},"finishReason":"STOP"}]}"""))
        server.enqueue(MockResponse().setResponseCode(401).setBody(rejected))
        server.enqueue(MockResponse().setResponseCode(401).setBody(rejected))
        server.start()
        val base = server.url("/").toString().trimEnd('/')
        val ai2 = Ai(" \"AQ.Ab8-x_y.z\"\n", "gemini-test", base, provider = "gemini")
        assertEquals("ok", ai2.answerQuestion("q", "", null))
        val r1 = server.takeRequest()
        assertEquals("AQ.Ab8-x_y.z", r1.getHeader("x-goog-api-key"))
        val r2 = server.takeRequest()
        assertEquals(null, r2.getHeader("x-goog-api-key"))
        assertEquals("/v1beta/models/gemini-test:generateContent?key=AQ.Ab8-x_y.z", r2.path)
        val e = runCatching { ai2.answerQuestion("q", "", null) }.exceptionOrNull()
        assertTrue(e?.message, e is AiException && e.message!!.contains("ACCESS_TOKEN_TYPE_UNSUPPORTED"))
        assertEquals("AIzaSyX", Ai.cleanKey("x-goog-api-key: AIzaSyX"))
        server.shutdown()
    }

    @Test
    fun qnaGuideIsAppendedBySubject() {
        assertEquals(Prompts.QNA_SYSTEM, Prompts.qnaSystem("", emptyMap(), "수학"))
        val g = mapOf("수학" to "풀이를 단계별로", "탐구" to "개념 먼저")
        val m = Prompts.qnaSystem("힌트부터 줘", g, "수학")
        assertTrue(m.contains("힌트부터 줘") && m.contains("풀이를 단계별로") && !m.contains("개념 먼저"))
        assertTrue(Prompts.qnaSystem("", g, "통합과학").contains("개념 먼저"))
    }

    @Test
    fun openaiResponsesRequestShapeParsingAndErrors() {
        val server = MockWebServer()
        val inner = """{"answer":"인수분해 해 봐"}"""
        val enc = AppJson.encodeToString(kotlinx.serialization.serializer<String>(), inner)
        // 1) 추론 모델이 아니라며 reasoning 을 거절 → 빼고 다시
        server.enqueue(MockResponse().setResponseCode(400).setBody("""{"error":{"message":"Unsupported parameter: 'reasoning.effort' is not supported with this model.","type":"invalid_request_error","param":"reasoning.effort","code":"unsupported_parameter"}}"""))
        server.enqueue(MockResponse().setBody("""{"status":"completed","output":[{"type":"reasoning","summary":[]},{"type":"message","content":[{"type":"output_text","text":$enc}]}],"usage":{"input_tokens":1200,"output_tokens":300}}"""))
        // 2) 크레딧 없음
        server.enqueue(MockResponse().setResponseCode(429).setBody("""{"error":{"message":"You exceeded your current quota","type":"insufficient_quota","code":"insufficient_quota"}}"""))
        // 3) 거절
        server.enqueue(MockResponse().setBody("""{"status":"completed","output":[{"type":"message","content":[{"type":"refusal","refusal":"no"}]}]}"""))
        server.start()
        val got = mutableListOf<AiUsage>()
        Ai.usageListener = { got += it }
        val ai = Ai("Bearer sk-proj-ABC", "gpt-5.6-luna", server.url("/").toString().trimEnd('/'), provider = "openai", feature = "qna")
        assertEquals("인수분해 해 봐", ai.answerQuestion("x^2-5x+6=0", "수학", "QUJD"))
        val r1 = server.takeRequest()
        assertEquals("/v1/responses", r1.path)
        assertEquals("Bearer sk-proj-ABC", r1.getHeader("Authorization"))
        val b1 = AppJson.parseToJsonElement(r1.body.readUtf8()).jsonObject
        assertEquals("gpt-5.6-luna", b1["model"]!!.jsonPrimitive.content)
        assertTrue(b1["instructions"]!!.jsonPrimitive.content.contains("tutor"))
        assertEquals("medium", b1["reasoning"]!!.jsonObject["effort"]!!.jsonPrimitive.content)
        assertEquals("false", b1["store"]!!.jsonPrimitive.content)
        val content = b1["input"]!!.jsonArray[0].jsonObject["content"]!!.jsonArray
        assertEquals("input_image", content[0].jsonObject["type"]!!.jsonPrimitive.content)
        assertEquals("data:image/jpeg;base64,QUJD", content[0].jsonObject["image_url"]!!.jsonPrimitive.content)
        assertEquals("input_text", content[1].jsonObject["type"]!!.jsonPrimitive.content)
        val fmt = b1["text"]!!.jsonObject["format"]!!.jsonObject
        assertEquals("json_schema", fmt["type"]!!.jsonPrimitive.content)
        assertEquals("true", fmt["strict"]!!.jsonPrimitive.content)
        assertEquals("false", fmt["schema"]!!.jsonObject["additionalProperties"]!!.jsonPrimitive.content)
        val b2 = AppJson.parseToJsonElement(server.takeRequest().body.readUtf8()).jsonObject
        assertEquals(null, b2["reasoning"])
        assertEquals(listOf(AiUsage("qna", "openai", "gpt-5.6-luna", 1200, 300)), got)
        val e1 = runCatching { ai.answerQuestion("a", "", null) }.exceptionOrNull()
        assertTrue(e1?.message, e1 is AiException && e1.message!!.contains("크레딧"))
        val e2 = runCatching { ai.answerQuestion("a", "", null) }.exceptionOrNull()
        assertTrue(e2?.message, e2 is AiException && e2.message!!.contains("처리하지 않았어요"))
        Ai.usageListener = null
        server.shutdown()
    }

    @Test
    fun aiRoutesPickProviderPerFeatureAndFallBack() {
        val s = Settings(
            provider = "claude",
            model = "claude-sonnet-5-5",
            aiRoutes = mapOf(
                "photo" to AiRoute("openai", "gpt-5.6-terra"),
                "apps" to AiRoute("claude", "claude-haiku-5-5"),
                "qna" to AiRoute("gemini", ""),
            ),
        )
        val all = Secrets(claudeApiKey = "sk-ant", geminiApiKey = "AQ.x", openaiApiKey = "sk-proj")
        assertEquals(AiRoute("openai", "gpt-5.6-terra"), Ai.resolve(s, all, "photo"))
        assertEquals(AiRoute("claude", "claude-haiku-5-5"), Ai.resolve(s, all, "apps"))
        assertEquals(AiRoute("gemini", DEFAULT_GEMINI_MODEL), Ai.resolve(s, all, "qna"))
        assertEquals(AiRoute("claude", "claude-sonnet-5-5"), Ai.resolve(s, all, "quiz"))
        val ai = Ai.of(s, all, "photo")!!
        assertEquals("openai", ai.provider)
        assertEquals("gpt-5.6-terra", ai.model)
        assertEquals("photo", ai.feature)
        // OpenAI 키가 없으면 기본 AI(Claude)로
        val noOpenAi = all.copy(openaiApiKey = "")
        assertEquals(AiRoute("claude", "claude-sonnet-5-5"), Ai.resolve(s, noOpenAi, "photo"))
        assertTrue(Ai.hasKey(s, noOpenAi, "photo"))
        // 아무 키도 없으면 null
        assertEquals(null, Ai.of(s, Secrets(), "photo"))
        // 예전 설정 JSON (aiRoutes·openaiModel 없음)도 읽힌다
        val old = AppJson.decodeFromString<Settings>("""{"provider":"gemini","geminiModel":"gemini-x"}""")
        assertEquals(AiRoute("gemini", "gemini-x"), old.routeFor("photo"))
        assertEquals(DEFAULT_OPENAI_MODEL, old.openaiModel)
        assertEquals("sk-proj-1", Ai.cleanKey("Authorization: Bearer sk-proj-1"))
    }

    @Test
    fun aiOfPicksProvider() {
        assertEquals(null, Ai.of(Settings(provider = "gemini"), Secrets(claudeApiKey = "sk")))
        assertEquals("gemini", Ai.of(Settings(provider = "gemini"), Secrets(geminiApiKey = "AIza"))!!.provider)
        assertEquals("claude", Ai.of(Settings(), Secrets(claudeApiKey = "sk"))!!.provider)
    }

    @Test
    fun googleLoginExchangesTokenAndReadsInvite() {
        val server = MockWebServer()
        server.enqueue(MockResponse().setBody("""{"idToken":"FBTOKEN","email":"Kid@Example.com","emailVerified":true,"localId":"u1"}"""))
        val inv = AppJson.encodeToString(Invite(fid = "f".repeat(28), name = "김과외", mode = "tutor", managerName = "선생님"))
        server.enqueue(MockResponse().setBody("""{"fields":{"owner":{"stringValue":"o"},"data":{"stringValue":${AppJson.encodeToString(kotlinx.serialization.serializer<String>(), inv)}}}}"""))
        server.enqueue(MockResponse().setResponseCode(400).setBody("""{"error":{"message":"OPERATION_NOT_ALLOWED"}}"""))
        server.start()
        val base = server.url("/").toString().trimEnd('/')
        val g = GoogleLogin("proj", "APIKEY", authBase = base, firestoreBase = base)
        val s = g.signIn("GOOGLE.JWT")
        val r1 = server.takeRequest()
        assertEquals("/v1/accounts:signInWithIdp?key=APIKEY", r1.path)
        val b1 = AppJson.parseToJsonElement(r1.body.readUtf8()).jsonObject
        assertEquals("id_token=GOOGLE.JWT&providerId=google.com", b1["postBody"]!!.jsonPrimitive.content)
        val i = g.invite(s)!!
        val r2 = server.takeRequest()
        assertEquals("/v1/projects/proj/databases/(default)/documents/invites/kid@example.com", r2.path)
        assertEquals("Bearer FBTOKEN", r2.getHeader("Authorization"))
        val p = g.pairing(i)
        assertEquals("tutor", p.mode)
        assertEquals("김과외", p.name)
        assertEquals("APIKEY", p.apiKey)
        val e = runCatching { g.signIn("x") }.exceptionOrNull()
        assertTrue(e is LoginException && e.message!!.contains("꺼져"))
        server.takeRequest()
        server.enqueue(MockResponse().setBody("{}"))
        g.deleteInvite(s)
        val r4 = server.takeRequest()
        assertEquals("DELETE /v1/projects/proj/databases/(default)/documents/invites/kid@example.com Bearer FBTOKEN", "${r4.method} ${r4.path} ${r4.getHeader("Authorization")}")
        // 암호화한 사람의 초대: 공간 id 가 to 에 있고 키는 초대 번호로 푼 것을 쓴다
        val locked = AppJson.encodeToString(Invite(name = "김과외", to = "t".repeat(28), wk = "w1:a.b"))
        server.enqueue(MockResponse().setBody("""{"fields":{"data":{"stringValue":${AppJson.encodeToString(kotlinx.serialization.serializer<String>(), locked)}}}}"""))
        val lp = g.pairing(g.invite(s)!!, "KEY")
        assertEquals("t".repeat(28) to "KEY", lp.fid to lp.key)
        server.shutdown()
    }

    @Test
    fun serviceModeGoesThroughRelay() {
        val server = MockWebServer()
        server.enqueue(claudeReply("""{"verdict":"pass","score":90,"summary":"ok","reasons":[],"student_feedback":"","manager_note":""}"""))
        server.start()
        val base = server.url("/").toString().trimEnd('/')
        val pass = "smp.abcdefghijklmnopqrstuvwxyz12"
        val c = Ai.of(Settings(aiBase = "$base/"), Secrets(claudeApiKey = pass))!!
        val item = ScheduleItem(id = "m", start = "09:00", end = "10:30", title = "수학", subject = "수학", requirePhoto = true)
        c.judgePhoto(item, "QUJD", Settings(), 1, "", "10:31", null)
        val req = server.takeRequest()
        assertEquals("/claude/v1/messages", req.path?.substringBefore('?'))
        assertEquals(pass, req.getHeader("x-api-key") ?: req.getHeader("authorization")?.removePrefix("Bearer "))
        assertEquals("", Ai.relayBase(" ", "openai"))
        assertEquals("https://x/gemini", Ai.relayBase("https://x/", "gemini"))
        server.shutdown()
    }

    @Test
    fun floodedRecordsCannotExhaustMemory() {
        val server = MockWebServer()
        val big = "x".repeat(9 shl 20)
        repeat(3) { server.enqueue(MockResponse().setBody("""[{"document":{"name":"a/b","fields":{"date":{"stringValue":"$big"}}}}]""")) }
        val items = (1..500).joinToString(",") { """{\"id\":\"i$it\",\"title\":\"${"가".repeat(300)}\"}""" }
        server.enqueue(MockResponse().setBody("""{"fields":{"data":{"stringValue":"{\"date\":\"2026-03-02\",\"items\":[$items]}"}}}"""))
        server.start()
        val fs = FirestoreRest(Pairing("p", "k", "f".repeat(28)), okhttp3.OkHttpClient(), server.url("/").toString().trimEnd('/'))
        for (call in listOf({ fs.queryIn("submissions", "date", listOf("2026-03-02")) }, { fs.listRecent("qna", "createdAt", 40) }, { fs.get("schedules/x") })) {
            assertEquals(413, runCatching { call() }.exceptionOrNull().let { (it as FirestoreException).code })
        }
        val s = fs.schedule("2026-03-02")!!
        assertEquals(Schedule.MAX_ITEMS, s.items.size)
        assertEquals(200, s.items[0].title.length)
        server.shutdown()
    }
}
