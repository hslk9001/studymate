package com.studymate.student

import android.content.Context
import android.util.Log
import com.studymate.core.AiAppVerdict
import com.studymate.core.AppJson
import com.studymate.core.Command
import com.studymate.core.ItemProgress
import com.studymate.core.LockReason
import com.studymate.core.Modes
import com.studymate.core.Question
import com.studymate.core.Pairing
import com.studymate.core.Protections
import com.studymate.core.Schedule
import com.studymate.core.Secrets
import com.studymate.core.Settings
import kotlinx.coroutines.flow.MutableStateFlow
import kotlinx.coroutines.flow.StateFlow
import kotlinx.serialization.Serializable
import java.io.File

/** 예전에 낸 사진의 지문. 같은 사진을 또 내는지 확인할 때 쓴다. */
@Serializable
data class HashRec(val hash: String, val date: String, val itemId: String, val title: String, val at: Long)

/** 태블릿에만 저장되는 상태 전부. 파일 하나(state.json)에 통째로 저장한다. */
@Serializable
data class LocalState(
    val pairing: Pairing? = null,
    /** 이 태블릿의 id (선생님 앱에서 기기를 구분). 연결할 때 만든다 */
    val deviceId: String = "",
    val setupDone: Boolean = false,
    // ---- 서버에서 받아 둔 것 (오프라인이어도 이걸로 동작) ----
    val settings: Settings = Settings(),
    val secrets: Secrets = Secrets(),
    val command: Command = Command(),
    /** 날짜(yyyy-MM-dd) → 일과표. 오늘과 내일만 보관 */
    val schedules: Map<String, Schedule> = emptyMap(),
    val fetchedDate: String = "",
    val lastFetchAt: Long = 0,
    val lastSyncOk: Long = 0,
    val lastError: String = "",
    /** 선생님이 저장한 흔적(명령 번호) 없이 느슨해진 일정. 잠깐 뒤에도 그대로면 선생님에게 알린다 (Sync.fetch) */
    val oddEdit: String = "",
    val oddEditAt: Long = 0,
    // ---- 엔진 상태 ----
    val progress: Map<String, ItemProgress> = emptyMap(),
    val states: Map<String, String> = emptyMap(),
    val stateDate: String = "",
    val lockReasons: List<LockReason> = emptyList(),
    val currentItemId: String = "",
    val activeStudyItemId: String = "",
    val nextWakeAt: Long = 0,
    /** 일정마다 이 기기가 처음 본 시각. 이미 끝난 뒤에 알게 된 일정으로는 잠그지 않는다 */
    val seen: Map<String, Long> = emptyMap(),
    val lastForgiveRev: Long = -1,
    // ---- 보호자 PIN ----
    val pinOverrideUntil: Long = 0,
    val pinFailures: Int = 0,
    val pinBlockedUntil: Long = 0,
    /** 연달아 막힌 횟수 (막는 시간이 길어진다) */
    val pinBlocks: Int = 0,
    // ---- 기타 ----
    val hashes: List<HashRec> = emptyList(),
    val protections: Protections = Protections(),
    val protectionsKnown: Boolean = false,
    /** 「USB 디버깅」이 켜진 것을 이미 알렸다 */
    val debugTold: Boolean = false,
    val lastStatusAt: Long = 0,
    val lastStatusKey: String = "",
    val lastUnlockRequestAt: Long = 0,
    val suspended: List<String> = emptyList(),
    val suspendedFor: String = "",
    /** 잠금 화면에서 와이파이 설정을 잠깐 열어 줄 때 */
    val settingsAllowedUntil: Long = 0,
    // ---- AI 앱 판단 ----
    /** 패키지 → AI 판단. 앱마다 한 번만 묻는다 */
    val aiApps: Map<String, AiAppVerdict> = emptyMap(),
    val aiCallsDate: String = "",
    val aiCalls: Int = 0,
    // ---- 자동 업데이트 ----
    val updateCheckedAt: Long = 0,
    /** 받을 수 있는 새 버전 이름. 없으면 "" */
    val updateAvailable: String = "",
    val updateError: String = "",
    // ---- 관리 강도 · 질문 ----
    /** 약하게·과외용에서 강하게였다면 잠갔을 이유 (선생님에게 보고만) */
    val softReasons: List<LockReason> = emptyList(),
    /** 마지막으로 적용한 관리 강도 (바뀌면 알림) */
    val appliedMode: String = "",
    /** 내 질문들 (최근 것 먼저) */
    val questions: List<Question> = emptyList(),
    val questionsFetchedAt: Long = 0,
    /** 질문마다 내가 읽은 답 개수 */
    val qnaSeen: Map<String, Int> = emptyMap(),
    /** 「오늘 정리」 알림을 보낸 날짜 */
    val digestSentDate: String = "",
    /** 🔥 어제까지 연속으로 다 한 날 (서버에서 몇 시간마다 다시 센다) */
    val streakPast: Int = 0,
    val streakDate: String = "",
    val streakAt: Long = 0,
    val streakRev: Long = -1,
) {
    /** 이 기기의 관리 강도: 선생님이 정한 값 → 연결 코드 → 강하게 */
    val mode: String get() = Modes.norm(command.deviceModes[deviceId]) ?: Modes.norm(pairing?.mode) ?: Modes.STRONG
    val strong: Boolean get() = mode == Modes.STRONG
    /** 앱 감시(딴짓 경고)를 하는지 */
    val monitors: Boolean get() = mode != Modes.TUTOR
}

object Store {
    private const val TAG = "StudyMate.Store"
    private val lock = Any()
    private lateinit var file: File
    lateinit var filesDir: File
        private set
    private val _state = MutableStateFlow(LocalState())
    val state: StateFlow<LocalState> = _state
    val current: LocalState get() = _state.value

    val photosDir: File get() = File(filesDir, "photos").apply { mkdirs() }

    fun init(ctx: Context) {
        filesDir = ctx.filesDir
        file = File(filesDir, "state.json")
        if (file.exists()) {
            try {
                _state.value = AppJson.decodeFromString<LocalState>(file.readText())
            } catch (e: Exception) {
                Log.e(TAG, "state.json 을 못 읽었어요. 백업하고 새로 시작해요", e)
                runCatching { file.copyTo(File(filesDir, "state.broken.json"), overwrite = true) } // 저장 공간이 꽉 차도 앱은 켜져야 한다
            }
        }
    }

    /** 상태를 바꾸고 바로 저장한다. f 안에서는 네트워크 같은 느린 일을 하지 말 것. */
    fun update(f: (LocalState) -> LocalState): LocalState = synchronized(lock) {
        val old = _state.value
        val next = f(old)
        if (next != old) {
            _state.value = next
            save(next)
        }
        next
    }

    private fun save(s: LocalState) {
        try {
            val tmp = File(file.path + ".tmp")
            tmp.outputStream().use {
                it.write(AppJson.encodeToString(s).toByteArray())
                it.fd.sync() // 저장 직후 전원을 꺼도 빈 파일이 되지 않게 (비면 연결이 풀린다)
            }
            if (!tmp.renameTo(file)) {
                file.delete()
                tmp.renameTo(file)
            }
        } catch (e: Exception) {
            Log.e(TAG, "저장 실패", e)
        }
    }

    /** 연결 끊기: 사진과 보낼 것까지 전부 지운다. */
    fun wipe() = synchronized(lock) {
        _state.value = LocalState()
        file.delete()
        File(filesDir, "state.broken.json").delete()
        photosDir.deleteRecursively()
        Outbox.clear()
        Plans.clear()
    }
}
