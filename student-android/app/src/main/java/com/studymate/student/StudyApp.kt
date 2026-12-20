package com.studymate.student

import android.app.Application

class StudyApp : Application() {
    override fun onCreate() {
        super.onCreate()
        Store.init(this)
        Clock.restore(this)
        Notifier.createChannels(this)
        if (Store.current.pairing != null) {
            GuardService.start(this)
            Sync.kick(this)
        }
    }
}
