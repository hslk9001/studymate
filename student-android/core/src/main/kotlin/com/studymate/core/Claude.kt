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
import java.time.Duration

class AiException(message: String, cause: Throwable? = null) : Exception(message, cause)

/** Claude API 호출 (사진 판정, 퀴즈 출제/채점, 종이 일과표 읽기). */
class Claude(
    private val apiKey: String,
    private val model: String,
    /** 테스트용. 비우면 실제 API */
    baseUrl: String = "",
) {
    private val client: AnthropicClient = AnthropicOkHttpClient.builder()
        .apiKey(apiKey)
        .timeout(Duration.ofSeconds(120))
        .maxRetries(2)
        .apply { if (baseUrl.isNotBlank()) baseUrl(baseUrl) }
        .build()

    companion object {
        /** 서버 측 거절 폴백을 지원하는 모델 */
        private val FALLBACK_MODELS = setOf("claude-opus-5-5", "claude-sonnet-5-5", "claude-opus-5", "claude-fable-5-2", "claude-fable-5-1")
        private const val FALLBACK_BETA = "server-side-fallback-2026-07-01"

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
        blocks: List<BetaContentBlockParam>,
        schema: Map<String, Any>,
        effort: BetaOutputConfig.Effort = BetaOutputConfig.Effort.MEDIUM,
    ): T {
        if (apiKey.isBlank()) throw AiException("Claude API 키가 설정되지 않았어요")
        val msg = try {
            client.beta().messages().create(buildParams(system, blocks, schema, effort))
        } catch (e: UnauthorizedException) {
            throw AiException("Claude API 키가 맞지 않아요", e)
        } catch (e: PermissionDeniedException) {
            throw AiException("이 API 키로는 ${model} 모델을 쓸 수 없어요", e)
        } catch (e: RateLimitException) {
            throw AiException("요청이 너무 많아요. 잠시 뒤에 다시 해 주세요", e)
        } catch (e: BadRequestException) {
            throw AiException("Claude 요청 오류: ${e.message}", e)
        } catch (e: AnthropicServiceException) {
            throw AiException("Claude 서버 오류 (${e.statusCode()})", e)
        } catch (e: AnthropicIoException) {
            throw AiException("인터넷 연결을 확인해 주세요", e)
        }
        if (msg.stopReason().orElse(null) == BetaStopReason.REFUSAL) throw AiException("Claude가 이 요청을 처리하지 않았어요")
        val text = msg.content().mapNotNull { it.text().orElse(null)?.text() }.joinToString("")
        return try {
            AppJson.decodeFromString<T>(text)
        } catch (e: Exception) {
            throw AiException("Claude 응답을 읽지 못했어요", e)
        }
    }

    private fun image(b64: String) = BetaContentBlockParam.ofImage(
        BetaImageBlockParam.builder()
            .source(BetaBase64ImageSource.builder().data(b64).mediaType(BetaBase64ImageSource.MediaType.IMAGE_JPEG).build())
            .build(),
    )

    private fun text(t: String) = BetaContentBlockParam.ofText(t)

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
            listOf(image(jpegBase64), text("위 사진이 이 공부의 인증 사진이에요.\n$info")),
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
        val blocks = photosBase64.take(3).map { image(it) } +
            text(if (photosBase64.isNotEmpty()) "위 사진은 동생이 이 공부를 하고 낸 인증 사진이에요.\n$info" else info)
        val out = call<QuizOut>(Prompts.QUIZ_SYSTEM, blocks, QUIZ_SCHEMA)
        return out.questions.take(count).mapIndexed { i, q ->
            QuizQuestion(
                id = "q${System.currentTimeMillis() % 100000}_$i",
                type = if (q.type == "short") "short" else "mc",
                q = q.q,
                choices = if (q.type == "short") emptyList() else q.choices.take(4),
                answer = q.answer,
                explanation = q.explanation,
            )
        }.filter { it.q.isNotBlank() && (it.type == "short" || it.choices.size >= 2) }
    }

    fun gradeShort(questions: List<QuizQuestion>, answers: List<String>): List<QuizItemResult> {
        val body = questions.mapIndexed { i, q ->
            "${i + 1}. 문제: ${q.q}\n   모범답안: ${q.answer}\n   학생 답: ${answers.getOrElse(i) { "" }.ifBlank { "(빈칸)" }}"
        }.joinToString("\n")
        val out = call<GradeOut>(Prompts.GRADE_SYSTEM, listOf(text(body)), GRADE_SCHEMA, BetaOutputConfig.Effort.LOW)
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
        val out = call<AppOut>(Prompts.APP_SYSTEM, listOf(text(body)), APP_SCHEMA, BetaOutputConfig.Effort.LOW)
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

    data class ParsedSchedule(val items: List<ScheduleItem>, val note: String, val uncertain: List<String>)

    fun parseSchedule(jpegBase64: String, date: String, quizCount: Int, idGen: () -> String): ParsedSchedule {
        val out = call<ScheduleOut>(
            Prompts.SCHEDULE_SYSTEM,
            listOf(image(jpegBase64), text("날짜: $date. 이 일과표를 항목으로 정리해 주세요.")),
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
    val h = m.groupValues[1].toInt().coerceIn(0, 23)
    val mi = (m.groupValues[2].ifBlank { "0" }).toInt().coerceIn(0, 59)
    return hm(h * 60 + mi)
}
