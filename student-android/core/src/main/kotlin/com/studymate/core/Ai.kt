package com.studymate.core

import com.anthropic.client.AnthropicClient
import com.anthropic.client.okhttp.AnthropicOkHttpClient
import com.anthropic.core.JsonValue
import com.anthropic.errors.AnthropicIoException
import com.anthropic.errors.AnthropicServiceException
import com.anthropic.errors.BadRequestException
import com.anthropic.errors.PermissionDeniedException
import com.anthropic.errors.RateLimitException
import com.anthropic.errors.UnauthorizedException
import com.anthropic.models.beta.messages.BetaBase64ImageSource
import com.anthropic.models.beta.messages.BetaContentBlockParam
import com.anthropic.models.beta.messages.BetaImageBlockParam
import com.anthropic.models.beta.messages.BetaJsonOutputFormat
import com.anthropic.models.beta.messages.BetaOutputConfig
import com.anthropic.models.beta.messages.BetaStopReason
import com.anthropic.models.beta.messages.MessageCreateParams
import kotlinx.serialization.Serializable
import kotlinx.serialization.SerialName
import kotlinx.serialization.json.JsonArray
import kotlinx.serialization.json.JsonElement
import kotlinx.serialization.json.JsonNull
import kotlinx.serialization.json.JsonObject
import kotlinx.serialization.json.JsonPrimitive
import kotlinx.serialization.json.addJsonObject
import kotlinx.serialization.json.booleanOrNull
import kotlinx.serialization.json.buildJsonObject
import kotlinx.serialization.json.jsonObject
import kotlinx.serialization.json.jsonPrimitive
import kotlinx.serialization.json.put
import kotlinx.serialization.json.putJsonArray
import kotlinx.serialization.json.putJsonObject
import okhttp3.MediaType.Companion.toMediaType
import okhttp3.OkHttpClient
import okhttp3.Request
import okhttp3.RequestBody.Companion.toRequestBody
import java.io.IOException
import java.time.Duration
import java.util.concurrent.TimeUnit

class AiException(message: String, cause: Throwable? = null) : Exception(message, cause)

/** AI를 한 번 부를 때 쓴 토큰 (비용 추정용) */
data class AiUsage(val feature: String, val provider: String, val model: String, val inTok: Long, val outTok: Long)

/**
 * AI 호출 (사진 판정, 퀴즈 출제/채점, 종이 일과표 읽기, 앱 판단, 질문 답하기).
 * provider: "claude" (Anthropic), "gemini" (Google), "openai". 지시문과 출력 모양은 같다.
 */
class Ai(
    private val apiKey: String,
    val model: String,
    /** 테스트용. 비우면 실제 API */
    private val baseUrl: String = "",
    val provider: String = "claude",
    private val http: OkHttpClient = FirestoreRest.defaultHttp,
    /** 어느 기능에 쓰는지 (사용량 기록용) */
    val feature: String = "",
) {
    private val client: AnthropicClient by lazy {
        AnthropicOkHttpClient.builder()
            .apiKey(apiKey)
            .timeout(Duration.ofSeconds(120))
            .maxRetries(2)
            .apply { if (baseUrl.isNotBlank()) baseUrl(baseUrl) }
            .build()
    }
    private val isGemini get() = provider == "gemini"
    private val isOpenAi get() = provider == "openai"
    private val who get() = when (provider) {
        "gemini" -> "제미나이"
        "openai" -> "OpenAI"
        else -> "Claude"
    }

    private fun report(inTok: Long, outTok: Long) {
        if (inTok <= 0 && outTok <= 0) return
        runCatching { usageListener?.invoke(AiUsage(feature, provider, model, inTok, outTok)) }
    }

    /** 사진 또는 글 한 조각 */
    sealed class Part {
        data class Image(val b64: String) : Part()
        data class Text(val text: String) : Part()
    }

    companion object {
        /** 서버 측 거절 폴백을 지원하는 모델 */
        private val FALLBACK_MODELS = setOf("claude-opus-5-6", "claude-sonnet-5-6", "claude-opus-5-5", "claude-sonnet-5-5", "claude-opus-5", "claude-fable-5-2", "claude-fable-5-1")
        private const val FALLBACK_BETA = "server-side-fallback-2026-07-01"
        private val GEMINI_BLOCKED = setOf("SAFETY", "PROHIBITED_CONTENT", "BLOCKLIST", "SPII", "IMAGE_SAFETY", "IMAGE_PROHIBITED_CONTENT", "RECITATION")

        /** 스키마(Map/List/기본값)를 JSON 으로 */
        fun toJson(v: Any?): JsonElement = when (v) {
            null -> JsonNull
            is Map<*, *> -> JsonObject(v.entries.associate { (k, x) -> k.toString() to toJson(x) })
            is List<*> -> JsonArray(v.map { toJson(it) })
            is Boolean -> JsonPrimitive(v)
            is Number -> JsonPrimitive(v)
            else -> JsonPrimitive(v.toString())
        }

        /** 설정에 맞는 AI. 키가 없으면 null */
        /** 붙여 넣은 키 정리 (공백·줄바꿈·따옴표·「x-goog-api-key:」 같은 앞부분). 제미나이 키는 AIza… 와 새 AQ.… 둘 다 */
        fun cleanKey(k: String): String {
            var v = k.replace(Regex("""[\s\u200b\ufeff]+"""), "")
            v = v.replace(Regex("""^(authorization:)?bearer(?=sk-)""", RegexOption.IGNORE_CASE), "")
            v = v.replace(Regex("""^(x-goog-api-key:|x-api-key:|key=|apikey=|GEMINI_API_KEY=|GOOGLE_API_KEY=|ANTHROPIC_API_KEY=|OPENAI_API_KEY=)""", RegexOption.IGNORE_CASE), "")
            return v.trim('"', '\'', '`')
        }

        private fun errorParts(raw: String): Triple<String, String, String> = runCatching {
            val e = AppJson.parseToJsonElement(raw).jsonObject["error"]!!.jsonObject
            val msg = e["message"]?.jsonPrimitive?.content ?: ""
            val status = e["status"]?.jsonPrimitive?.content ?: ""
            val reason = (e["details"] as? JsonArray)?.firstNotNullOfOrNull { it.jsonObject["reason"]?.jsonPrimitive?.content } ?: ""
            Triple(msg, status, reason)
        }.getOrDefault(Triple("", "", ""))

        fun geminiKeyRejected(code: Int, raw: String): Boolean {
            val (msg, _, reason) = errorParts(raw)
            return (code == 400 || code == 401) &&
                (Regex("api key|credential|ACCESS_TOKEN_TYPE", RegexOption.IGNORE_CASE).containsMatchIn(msg) || reason.contains("API_KEY") || reason.contains("ACCESS_TOKEN"))
        }

        /** 우리 중계 서버가 쓴 한글 안내 (한도를 다 썼을 때 등). 회사 오류는 영어라 섞이지 않는다 */
        private fun relayMsg(msg: String): String? = msg.takeIf { Regex("[가-힣]").containsMatchIn(it) }

        fun explainGemini(code: Int, raw: String, model: String = ""): String {
            val (msg, status, reason) = errorParts(raw)
            relayMsg(msg)?.let { return it }
            val tag = (reason.ifBlank { status }).let { if (it.isBlank()) "" else " [$it]" }
            val all = msg + reason
            return when {
                geminiKeyRejected(code, raw) -> "구글이 이 제미나이 키를 받지 않았어요$tag. 선생님한테 매니저 설정에서 키(AQ. 또는 AIza 로 시작)를 다시 붙여 넣어 달라고 해요"
                code == 403 && Regex("SERVICE_DISABLED|has not been used|is disabled", RegexOption.IGNORE_CASE).containsMatchIn(all) -> "이 키의 구글 프로젝트에서 Gemini API가 꺼져 있어요$tag"
                code == 403 && Regex("blocked|SERVICE_BLOCKED|restrict", RegexOption.IGNORE_CASE).containsMatchIn(all) -> "이 키는 Gemini API를 쓰지 못하게 제한돼 있어요$tag"
                code == 403 -> "이 제미나이 키로는 쓸 수 없어요 (권한)$tag"
                code == 404 -> "제미나이 모델 ${josa(model, "을", "를")} 찾을 수 없어요"
                code == 429 -> "제미나이 무료 한도를 다 썼거나 요청이 너무 많아요. 잠시 뒤에 다시 해 주세요"
                else -> "제미나이 오류 ($code)$tag ${msg.take(120)}"
            }
        }

        /** AI를 부를 때마다 쓴 토큰을 받아 본다 (앱이 Firestore 에 모아 둔다) */
        @Volatile
        var usageListener: ((AiUsage) -> Unit)? = null

        /** 이 기능에 쓸 회사·모델. 기능별로 고른 회사의 키가 없으면 기본 AI */
        fun resolve(settings: Settings, secrets: Secrets, feature: String?): AiRoute {
            var r = settings.routeFor(feature)
            if (cleanKey(secrets.keyFor(r.provider)).isBlank() && feature != null) {
                val base = settings.routeFor(null)
                if (cleanKey(secrets.keyFor(base.provider)).isNotBlank()) r = base
            }
            return r
        }

        /** 설정에 맞는 AI. 키가 없으면 null */
        fun of(settings: Settings, secrets: Secrets, feature: String? = null, http: OkHttpClient = FirestoreRest.defaultHttp): Ai? {
            val r = resolve(settings, secrets, feature)
            val key = cleanKey(secrets.keyFor(r.provider)).takeIf { it.isNotBlank() } ?: return null
            return Ai(key, r.model, baseUrl = relayBase(settings.aiBase, r.provider), provider = r.provider, http = http, feature = feature.orEmpty())
        }

        /** 서비스 모드: 중계 서버의 회사별 주소 (비면 실제 API) */
        fun relayBase(aiBase: String, provider: String): String =
            aiBase.trim().trimEnd('/').takeIf { it.isNotBlank() }?.let { "$it/$provider" } ?: ""

        fun hasKey(settings: Settings, secrets: Secrets, feature: String? = null): Boolean =
            cleanKey(secrets.keyFor(resolve(settings, secrets, feature).provider)).isNotBlank()

        /** OpenAI 가 알려 준 오류를 알아들을 수 있는 말로 */
        fun explainOpenAi(code: Int, raw: String): String {
            val e = runCatching { AppJson.parseToJsonElement(raw).jsonObject["error"]?.jsonObject }.getOrNull()
            val msg = e?.get("message")?.jsonPrimitive?.content ?: ""
            relayMsg(msg)?.let { return it }
            val c = (e?.get("code") as? JsonPrimitive)?.takeIf { it.isString }?.content ?: (e?.get("type") as? JsonPrimitive)?.content ?: ""
            val tag = if (c.isBlank()) "" else " [$c]"
            return when {
                code == 401 -> "OpenAI가 이 키를 받지 않았어요$tag. 선생님한테 매니저 설정에서 키를 다시 넣어 달라고 해요"
                code == 429 && Regex("insufficient_quota|billing|quota", RegexOption.IGNORE_CASE).containsMatchIn(c + msg) -> "OpenAI 계정에 남은 크레딧이 없어요$tag. 선생님한테 충전해 달라고 해요"
                code == 429 -> "OpenAI에 요청이 너무 많아요. 잠시 뒤에 다시 해 주세요"
                code == 404 || c == "model_not_found" -> "OpenAI 모델을 찾을 수 없어요$tag"
                code == 403 -> "이 OpenAI 키로는 쓸 수 없어요 (권한)$tag"
                code >= 500 -> "OpenAI 서버 오류 ($code)"
                else -> "OpenAI 오류 ($code)$tag ${msg.take(120)}"
            }
        }

        // ---- 출력 JSON 스키마 ----
        private fun str() = mapOf("type" to "string")
        private fun obj(props: Map<String, Any>) = mapOf(
            "type" to "object",
            "properties" to props,
            "required" to props.keys.toList(),
            "additionalProperties" to false,
        )
        private fun arr(of: Any) = mapOf("type" to "array", "items" to of)
        private fun enumOf(vararg v: String) = mapOf("type" to "string", "enum" to v.toList())

        val VERDICT_SCHEMA = obj(
            mapOf(
                "verdict" to enumOf("pass", "suspicious", "retake"),
                "score" to mapOf("type" to "integer"),
                "summary" to str(),
                "reasons" to arr(str()),
                "student_feedback" to str(),
                "manager_note" to str(),
            ),
        )
        val QUIZ_SCHEMA = obj(
            mapOf(
                "questions" to arr(
                    obj(
                        mapOf(
                            "type" to enumOf("mc", "short"),
                            "q" to str(),
                            "choices" to arr(str()),
                            "answer" to str(),
                            "explanation" to str(),
                        ),
                    ),
                ),
            ),
        )
        val GRADE_SCHEMA = obj(mapOf("results" to arr(obj(mapOf("correct" to mapOf("type" to "boolean"), "feedback" to str())))))
        val SCHEDULE_SCHEMA = obj(
            mapOf(
                "items" to arr(
                    obj(
                        mapOf(
                            "start" to str(),
                            "end" to str(),
                            "title" to str(),
                            "subject" to str(),
                            "detail" to str(),
                            "kind" to enumOf("study", "rest", "meal", "sleep", "sick", "other"),
                            "require_photo" to mapOf("type" to "boolean"),
                        ),
                    ),
                ),
                "note" to str(),
                "uncertain" to arr(str()),
            ),
        )
        val ANSWER_SCHEMA = obj(mapOf("answer" to str()))
        val APP_SCHEMA = obj(
            mapOf(
                "entertainment" to mapOf("type" to "boolean"),
                "category" to enumOf(*Prompts.APP_CATEGORIES.toTypedArray()),
                "label" to str(),
                "site" to str(),
                "reason" to str(),
            ),
        )
    }

    // ---- 응답 모양 ----
    @Serializable
    data class VerdictOut(
        val verdict: String,
        val score: Int,
        val summary: String,
        val reasons: List<String>,
        @SerialName("student_feedback") val studentFeedback: String,
        @SerialName("manager_note") val managerNote: String,
    )

    @Serializable
    data class QuizOut(val questions: List<Q>) {
        @Serializable
        data class Q(val type: String, val q: String, val choices: List<String>, val answer: String, val explanation: String)
    }

    @Serializable
    data class GradeOut(val results: List<R>) {
        @Serializable
        data class R(val correct: Boolean, val feedback: String)
    }

    @Serializable
    data class ScheduleOut(val items: List<I>, val note: String, val uncertain: List<String>) {
        @Serializable
        data class I(
            val start: String,
            val end: String,
            val title: String,
            val subject: String,
            val detail: String,
            val kind: String,
            @SerialName("require_photo") val requirePhoto: Boolean,
        )
    }

    @Serializable
    data class AnswerOut(val answer: String)

    @Serializable
    data class AppOut(val entertainment: Boolean, val category: String, val label: String, val site: String = "", val reason: String)

    // ---- 공통 호출 ----
    fun buildParams(
        system: String,
        blocks: List<BetaContentBlockParam>,
        schema: Map<String, Any>,
        effort: BetaOutputConfig.Effort,
    ): MessageCreateParams {
        val schemaObj = BetaJsonOutputFormat.Schema.builder().apply {
            schema.forEach { (k, v) -> putAdditionalProperty(k, JsonValue.from(v)) }
        }.build()
        val b = MessageCreateParams.builder()
            .model(model)
            .maxTokens(16000L)
            .system(system)
            .outputConfig(
                BetaOutputConfig.builder()
                    .effort(effort)
                    .format(BetaJsonOutputFormat.builder().schema(schemaObj).build())
                    .build(),
            )
            .addUserMessageOfContentBlockParams(blocks)
        if (model in FALLBACK_MODELS) b.addBeta(FALLBACK_BETA).fallbacksDefault()
        return b.build()
    }

    private inline fun <reified T> call(
        system: String,
        parts: List<Part>,
        schema: Map<String, Any>,
        effort: BetaOutputConfig.Effort = BetaOutputConfig.Effort.MEDIUM,
    ): T {
        if (apiKey.isBlank()) throw AiException("$who API 키가 설정되지 않았어요")
        val level = if (effort == BetaOutputConfig.Effort.LOW) "low" else "medium"
        val text = when {
            isGemini -> geminiText(system, parts, schema, level)
            isOpenAi -> openaiText(system, parts, schema, level)
            else -> claudeText(system, parts, schema, effort)
        }
        return try {
            AppJson.decodeFromString<T>(text)
        } catch (e: Exception) {
            throw AiException("$who 응답을 읽지 못했어요", e)
        }
    }

    private fun claudeText(system: String, parts: List<Part>, schema: Map<String, Any>, effort: BetaOutputConfig.Effort): String {
        val blocks = parts.map { p -> if (p is Part.Image) image(p.b64) else text((p as Part.Text).text) }
        val msg = try {
            client.beta().messages().create(buildParams(system, blocks, schema, effort))
        } catch (e: AnthropicServiceException) {
            val ours = runCatching { e.body().asObject().get()["error"]!!.asObject().get()["message"]!!.asStringOrThrow() }.getOrNull()?.let(::relayMsg)
            throw AiException(
                ours ?: when (e) {
                    is UnauthorizedException -> "Claude API 키가 맞지 않아요"
                    is PermissionDeniedException -> "이 API 키로는 ${model} 모델을 쓸 수 없어요"
                    is RateLimitException -> "요청이 너무 많아요. 잠시 뒤에 다시 해 주세요"
                    is BadRequestException -> "Claude 요청 오류: ${e.message}"
                    else -> "Claude 서버 오류 (${e.statusCode()})"
                },
                e,
            )
        } catch (e: AnthropicIoException) {
            throw AiException("인터넷 연결을 확인해 주세요", e)
        }
        runCatching { msg.usage().let { u -> report(u.inputTokens() + u.cacheReadInputTokens().orElse(0L) + u.cacheCreationInputTokens().orElse(0L), u.outputTokens()) } }
        if (msg.stopReason().orElse(null) == BetaStopReason.REFUSAL) throw AiException("Claude가 이 요청을 처리하지 않았어요")
        // 5.6 계열: 200 으로 오지만 답이 스키마와 다르다
        if (msg.stopReason().orElse(null)?.toString() == "schema_enforcement_failed") throw AiException("Claude 응답을 읽지 못했어요")
        return msg.content().mapNotNull { it.text().orElse(null)?.text() }.joinToString("")
    }

    /** 제미나이 REST: models/{model}:generateContent, 출력은 JSON 스키마로 고정 */
    private fun geminiText(system: String, parts: List<Part>, schema: Map<String, Any>, level: String): String {
        val body = buildJsonObject {
            putJsonObject("systemInstruction") { putJsonArray("parts") { addJsonObject { put("text", system) } } }
            putJsonArray("contents") {
                addJsonObject {
                    put("role", "user")
                    putJsonArray("parts") {
                        for (p in parts) addJsonObject {
                            when (p) {
                                is Part.Image -> putJsonObject("inlineData") { put("mimeType", "image/jpeg"); put("data", p.b64) }
                                is Part.Text -> put("text", p.text)
                            }
                        }
                    }
                }
            }
            putJsonObject("generationConfig") {
                put("responseMimeType", "application/json")
                put("responseJsonSchema", toJson(schema))
                // 4 계열은 기본이 깊게 생각하기라 느리고 비싸다. 다른 회사와 같은 정도로 맞춘다
                if (model.startsWith("gemini-4-") || model == "gemini-helium") putJsonObject("thinkingConfig") { put("thinkingLevel", level) }
            }
        }.toString()
        val base = baseUrl.ifBlank { "https://generativelanguage.googleapis.com" }.trimEnd('/')
        val key = cleanKey(apiKey)
        val client = http.newBuilder().readTimeout(120, TimeUnit.SECONDS).callTimeout(180, TimeUnit.SECONDS).build()
        fun call(inQuery: Boolean): Pair<Int, String> {
            val url = "$base/v1beta/models/${model}:generateContent" + if (inQuery) "?key=" + java.net.URLEncoder.encode(key, "UTF-8") else ""
            val b = Request.Builder().url(url).post(body.toRequestBody("application/json; charset=utf-8".toMediaType()))
            if (!inQuery) b.header("x-goog-api-key", key)
            return try {
                client.newCall(b.build()).execute().use { res -> res.code to (res.body?.string() ?: "") }
            } catch (e: IOException) {
                throw AiException("인터넷 연결을 확인해 주세요", e)
            }
        }
        var (code, raw) = call(false)
        // 키를 헤더로 보냈는데 거절되면 주소(?key=)로 한 번 더 보내 본다 (새 AQ. 키 대비)
        if (code !in 200..299 && geminiKeyRejected(code, raw)) {
            val r = call(true)
            code = r.first
            raw = r.second
        }
        if (code !in 200..299) throw AiException(explainGemini(code, raw, model))
        val o = AppJson.parseToJsonElement(raw).jsonObject
        runCatching {
            val um = o["usageMetadata"]?.jsonObject
            fun n(k: String) = um?.get(k)?.jsonPrimitive?.content?.toLongOrNull() ?: 0L
            report(n("promptTokenCount"), n("candidatesTokenCount") + n("thoughtsTokenCount"))
        }
        if (o["promptFeedback"]?.jsonObject?.get("blockReason") != null) throw AiException("제미나이가 이 요청을 처리하지 않았어요")
        val cand = (o["candidates"] as? JsonArray)?.firstOrNull()?.jsonObject ?: throw AiException("제미나이가 답을 주지 않았어요")
        val finish = cand["finishReason"]?.jsonPrimitive?.content ?: ""
        if (finish in GEMINI_BLOCKED) throw AiException("제미나이가 이 요청을 처리하지 않았어요")
        val ps = (cand["content"]?.jsonObject?.get("parts") as? JsonArray) ?: JsonArray(emptyList())
        return ps.mapNotNull { el ->
            val po = el.jsonObject
            if (po["thought"]?.jsonPrimitive?.booleanOrNull == true) null else po["text"]?.jsonPrimitive?.content
        }.joinToString("")
    }

    /** OpenAI Responses API: 출력은 JSON 스키마(strict)로 고정. 추론 모델이 아니면 reasoning 을 빼고 다시 보낸다 */
    private fun openaiText(system: String, parts: List<Part>, schema: Map<String, Any>, effort: String): String {
        fun body(withReasoning: Boolean) = buildJsonObject {
            put("model", model)
            put("instructions", system)
            putJsonArray("input") {
                addJsonObject {
                    put("role", "user")
                    putJsonArray("content") {
                        for (p in parts) addJsonObject {
                            when (p) {
                                is Part.Image -> { put("type", "input_image"); put("image_url", "data:image/jpeg;base64,${p.b64}") }
                                is Part.Text -> { put("type", "input_text"); put("text", p.text) }
                            }
                        }
                    }
                }
            }
            putJsonObject("text") {
                putJsonObject("format") {
                    put("type", "json_schema")
                    put("name", "result")
                    put("schema", toJson(schema))
                    put("strict", true)
                }
            }
            if (withReasoning) putJsonObject("reasoning") { put("effort", effort) }
            put("max_output_tokens", 16000)
            put("store", false)
        }.toString()
        val base = baseUrl.ifBlank { "https://api.openai.com" }.trimEnd('/')
        val client = http.newBuilder().readTimeout(120, TimeUnit.SECONDS).callTimeout(180, TimeUnit.SECONDS).build()
        fun call(withReasoning: Boolean): Pair<Int, String> {
            val req = Request.Builder().url("$base/v1/responses")
                .header("Authorization", "Bearer ${cleanKey(apiKey)}")
                .post(body(withReasoning).toRequestBody("application/json; charset=utf-8".toMediaType()))
                .build()
            return try {
                client.newCall(req).execute().use { res -> res.code to (res.body?.string() ?: "") }
            } catch (e: IOException) {
                throw AiException("인터넷 연결을 확인해 주세요", e)
            }
        }
        var (code, raw) = call(true)
        if (code == 400 && Regex("reasoning", RegexOption.IGNORE_CASE).containsMatchIn(raw)) {
            val r = call(false)
            code = r.first
            raw = r.second
        }
        if (code !in 200..299) throw AiException(explainOpenAi(code, raw))
        val o = AppJson.parseToJsonElement(raw).jsonObject
        runCatching {
            val u = o["usage"]?.jsonObject
            report(u?.get("input_tokens")?.jsonPrimitive?.content?.toLongOrNull() ?: 0L, u?.get("output_tokens")?.jsonPrimitive?.content?.toLongOrNull() ?: 0L)
        }
        val content = ((o["output"] as? JsonArray) ?: JsonArray(emptyList()))
            .map { it.jsonObject }
            .filter { it["type"]?.jsonPrimitive?.content == "message" }
            .flatMap { ((it["content"] as? JsonArray) ?: JsonArray(emptyList())).map { c -> c.jsonObject } }
        val incomplete = (o["incomplete_details"] as? JsonObject)?.get("reason")?.jsonPrimitive?.content
        if (content.any { it["type"]?.jsonPrimitive?.content == "refusal" } || incomplete == "content_filter") throw AiException("OpenAI가 이 요청을 처리하지 않았어요")
        if (o["status"]?.jsonPrimitive?.content == "incomplete") throw AiException("OpenAI 답이 중간에 끊겼어요. 다시 해 주세요")
        return content.filter { it["type"]?.jsonPrimitive?.content == "output_text" }.joinToString("") { it["text"]?.jsonPrimitive?.content ?: "" }
    }

    private fun image(b64: String) = BetaContentBlockParam.ofImage(
        BetaImageBlockParam.builder()
            .source(BetaBase64ImageSource.builder().data(b64).mediaType(BetaBase64ImageSource.MediaType.IMAGE_JPEG).build())
            .build(),
    )

    private fun text(t: String) = BetaContentBlockParam.ofText(t)

    private fun img(b64: String) = Part.Image(b64)
    private fun txt(t: String) = Part.Text(t)

    // ---- 기능 ----

    fun judgePhoto(
        item: ScheduleItem,
        jpegBase64: String,
        settings: Settings,
        attempt: Int,
        previousFeedback: String,
        submittedAt: String,
        duplicate: DuplicateInfo?,
    ): AiVerdict {
        val info = Prompts.taskInfo(
            item,
            buildList {
                add("제출 시각: $submittedAt")
                add("시도: ${attempt}번째" + if (attempt > 1 && previousFeedback.isNotBlank()) " (지난번에 한 말: $previousFeedback)" else "")
                add(if (duplicate != null) "중복 검사: 예전에 낸 사진과 거의 같아요 (차이 ${duplicate.distance}/256)" else "중복 검사: 예전 사진과 겹치지 않아요")
            },
        )
        val out = call<VerdictOut>(
            Prompts.JUDGE_SYSTEM + "\n\n" + Prompts.strictness(settings.strictness),
            listOf(img(jpegBase64), txt("위 사진이 이 공부의 인증 사진이에요.\n$info")),
            VERDICT_SCHEMA,
        )
        return AiVerdict(
            verdict = out.verdict.takeIf { it in setOf("pass", "suspicious", "retake") } ?: "suspicious",
            score = out.score.coerceIn(0, 100),
            summary = out.summary,
            reasons = out.reasons.take(5),
            studentFeedback = out.studentFeedback,
            managerNote = out.managerNote,
        )
    }

    fun generateQuiz(item: ScheduleItem, count: Int, photosBase64: List<String>, extraInfo: String = ""): List<QuizQuestion> {
        val concept = "사진은 학생이 공부한 개념 페이지예요. 그 페이지의 핵심 개념·용어·사실을 묻는 복습 문제를 내 주세요."
            .takeIf { Subjects.quizByDefault(Subjects.group(item)) }
        val info = Prompts.taskInfo(item, listOfNotNull("문제 수: $count", concept, extraInfo.takeIf { it.isNotBlank() }))
        val blocks = photosBase64.take(3).map { img(it) } +
            txt(if (photosBase64.isNotEmpty()) "위 사진은 학생이 이 공부를 하고 낸 인증 사진이에요.\n$info" else info)
        val out = call<QuizOut>(Prompts.QUIZ_SYSTEM, blocks, QUIZ_SCHEMA)
        return out.questions.take(count).mapIndexed { i, q ->
            // 정답이 보기 안에 없는 객관식은 아무도 맞힐 수 없다: 써서 답하는 문제로 낸다
            val choices = if (q.type == "short") emptyList() else q.choices.distinct().take(4)
            val right = choices.find { Engine.sameAnswer(it, q.answer) }
            QuizQuestion(
                id = "q${System.currentTimeMillis() % 100000}_$i",
                type = if (right == null) "short" else "mc",
                q = q.q,
                choices = if (right == null) emptyList() else choices,
                answer = right ?: q.answer,
                explanation = q.explanation,
            )
        }.filter { it.q.isNotBlank() }
    }

    fun gradeShort(questions: List<QuizQuestion>, answers: List<String>): List<QuizItemResult> {
        val body = questions.mapIndexed { i, q ->
            "${i + 1}. 문제: ${q.q}\n   모범답안: ${q.answer}\n   학생 답: ${answers.getOrElse(i) { "" }.ifBlank { "(빈칸)" }}"
        }.joinToString("\n")
        val out = call<GradeOut>(Prompts.GRADE_SYSTEM, listOf(txt(body)), GRADE_SCHEMA, BetaOutputConfig.Effort.LOW)
        return questions.indices.map { i -> out.results.getOrNull(i)?.let { QuizItemResult(it.correct, it.feedback) } ?: QuizItemResult(false, "") }
    }

    /**
     * 목록에 없는 태블릿 앱이 오락인지 판단. 앱마다 한 번만 묻고 기기에 저장해 둔다.
     * category: 플레이 스토어가 알려 주는 분류 (game, video, social …, 모르면 "").
     */
    fun classifyApp(pkg: String, label: String, category: String, now: Long): AiAppVerdict {
        val body = buildString {
            appendLine("기기: 안드로이드 태블릿")
            appendLine("앱 이름: $label")
            appendLine("패키지: $pkg")
            append("플레이 스토어 분류: ${category.ifBlank { "알 수 없음" }}")
        }
        val out = call<AppOut>(Prompts.APP_SYSTEM, listOf(txt(body)), APP_SCHEMA, BetaOutputConfig.Effort.LOW)
        return AiAppVerdict(
            type = "app",
            app = pkg,
            label = out.label.ifBlank { label }.take(40),
            entertainment = out.entertainment,
            category = out.category.takeIf { it in Prompts.APP_CATEGORIES } ?: "other",
            reason = out.reason.take(120),
            at = now,
        )
    }

    /** 학생 질문에 답하기 (과외 Q&A). 선생님이 나중에 덧붙일 수 있다 */
    fun answerQuestion(question: String, subject: String, photoBase64: String?, guide: String = "", guides: Map<String, String> = emptyMap()): String {
        val parts = buildList {
            if (!photoBase64.isNullOrBlank()) add(img(photoBase64))
            add(txt((if (subject.isNotBlank()) "과목: $subject\n" else "") + "학생 질문: ${question.ifBlank { "(사진의 문제를 물어봤어요)" }}"))
        }
        return call<AnswerOut>(Prompts.qnaSystem(guide, guides, subject), parts, ANSWER_SCHEMA).answer.trim()
    }

    data class ParsedSchedule(val items: List<ScheduleItem>, val note: String, val uncertain: List<String>)

    fun parseSchedule(jpegBase64: String, date: String, quizCount: Int, idGen: () -> String): ParsedSchedule {
        val out = call<ScheduleOut>(
            Prompts.SCHEDULE_SYSTEM,
            listOf(img(jpegBase64), txt("날짜: $date. 이 일과표를 항목으로 정리해 주세요.")),
            SCHEDULE_SCHEMA,
        )
        val items = out.items.map {
            val kind = it.kind.takeIf { k -> k in setOf("study", "rest", "meal", "sleep", "sick", "other") } ?: "other"
            ScheduleItem(
                id = idGen(),
                start = normalizeHm(it.start),
                end = normalizeHm(it.end),
                title = it.title,
                subject = it.subject,
                detail = it.detail,
                kind = kind,
                requirePhoto = it.requirePhoto,
                quiz = QuizSpec(),
            ).let { item -> Subjects.applyDefaults(item, quizCount) }
        }.filter { it.startMin >= 0 && it.endMin > it.startMin }.sortedBy { it.startMin }
        return ParsedSchedule(items, out.note, out.uncertain)
    }
}

fun normalizeHm(v: String): String {
    val m = Regex("""^\s*(\d{1,2})(?::|시\s*)?(\d{0,2})""").find(v) ?: return v
    val h = m.groupValues[1].toInt().coerceIn(0, 24) // 밤 12시까지는 24:00
    val mi = if (h == 24) 0 else (m.groupValues[2].ifBlank { "0" }).toInt().coerceIn(0, 59)
    return hm(h * 60 + mi)
}
