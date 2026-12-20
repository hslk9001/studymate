package com.studymate.student

import android.app.Application
import com.studymate.core.Ids

class StudyApp : Application() {
    override fun onCreate() {
        super.onCreate()
        Store.init(this)
        Clock.restore(this)
        // 예전 버전에서 연결한 경우 기기 id 가 없다
        if (Store.current.pairing != null && Store.current.deviceId.isBlank()) Store.update { it.copy(deviceId = Ids.random(16)) }
        Notifier.createChannels(this)
        if (Store.current.pairing != null) {
            GuardService.start(this)
            Sync.kick(this)
        }
    }
}
