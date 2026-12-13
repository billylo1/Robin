package org.evergreenlabs.robin

import android.app.Application
import android.util.Log
import io.sentry.android.core.SentryAndroid

class RobinApplication : Application() {
    override fun onCreate() {
        super.onCreate()
        AppGraph.init(this)
        Analytics.init(this)
        org.evergreenlabs.robin.firebase.FirebaseBootstrap.configure(this)
        AppGraph.factCheckModel.startRemoteConfigSync()
        configureSentry()
    }

    private fun configureSentry() {
        val dsn = BuildConfig.SENTRY_DSN.trim()
        if (dsn.isEmpty()) {
            Log.i(TAG, "Sentry disabled (optional; set sentry.dsn or SENTRY_DSN to enable)")
            return
        }

        SentryAndroid.init(this) { options ->
            options.dsn = dsn
            options.environment = BuildConfig.BUILD_TYPE
            options.release =
                "${BuildConfig.APPLICATION_ID}@${BuildConfig.VERSION_NAME}+${BuildConfig.VERSION_CODE}"
            options.tracesSampleRate = if (BuildConfig.DEBUG) 1.0 else 0.2
            options.isAnrEnabled = true
            options.isDebug = BuildConfig.DEBUG
        }
    }

    companion object {
        private const val TAG = "Robin"
    }
}
