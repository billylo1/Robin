package org.evergreenlabs.robin.services

import android.content.Context
import android.util.Log
import com.google.firebase.Firebase
import com.google.firebase.FirebaseApp
import com.google.firebase.remoteconfig.ConfigUpdate
import com.google.firebase.remoteconfig.ConfigUpdateListener
import com.google.firebase.remoteconfig.FirebaseRemoteConfig
import com.google.firebase.remoteconfig.FirebaseRemoteConfigException
import com.google.firebase.remoteconfig.remoteConfig
import com.google.firebase.remoteconfig.remoteConfigSettings
import kotlinx.coroutines.flow.MutableStateFlow
import kotlinx.coroutines.flow.StateFlow
import kotlinx.coroutines.flow.asStateFlow
import org.evergreenlabs.robin.AppGraph
import org.evergreenlabs.robin.BuildConfig
import org.evergreenlabs.robin.model.FactCheckModelCatalog
import org.evergreenlabs.robin.model.FactCheckModelOption
import org.evergreenlabs.robin.xfilter.XFilterBundleStore

/**
 * Manages the user's selected fact-check Gemini model and keeps the available
 * low-cost model catalog in sync with Firebase Remote Config (mirrors iOS `FactCheckModelStore`).
 */
class FactCheckModelStore(
    context: Context,
) {
    private val appContext = context.applicationContext
    private val prefs = appContext.getSharedPreferences(PREFS, Context.MODE_PRIVATE)

    private var catalog: FactCheckModelCatalog = FactCheckModelCatalog.DEFAULT_CATALOG
    private var hasStartedRemoteSync = false

    private val _availableModels = MutableStateFlow(catalog.models)
    val availableModels: StateFlow<List<FactCheckModelOption>> = _availableModels.asStateFlow()

    private val _selectedModel = MutableStateFlow(
        catalog.resolve(prefs.getString(KEY, null)),
    )
    val selectedModel: StateFlow<FactCheckModelOption> = _selectedModel.asStateFlow()

    fun selectModel(id: String) {
        val resolved = catalog.resolve(id)
        if (resolved == _selectedModel.value) return
        _selectedModel.value = resolved
        prefs.edit().putString(KEY, resolved.id).apply()
    }

    /**
     * Configures Firebase Remote Config defaults, loads any previously activated catalog,
     * fetches updates in the background, and listens for live updates.
     */
    fun startRemoteConfigSync() {
        if (hasStartedRemoteSync) return
        if (FirebaseApp.getApps(appContext).isEmpty()) {
            Log.w(TAG, "FirebaseApp not configured; using bundled fact-check model defaults")
            return
        }
        hasStartedRemoteSync = true

        val remoteConfig = Firebase.remoteConfig
        val configSettings = remoteConfigSettings {
            minimumFetchIntervalInSeconds = if (BuildConfig.DEBUG) 60L else 3600L
        }
        remoteConfig.setConfigSettingsAsync(configSettings)
        remoteConfig.setDefaultsAsync(
            mapOf(
                FactCheckModelCatalog.REMOTE_CONFIG_KEY to FactCheckModelCatalog.DEFAULT_JSON,
                XFilterBundleStore.REMOTE_CONFIG_KEY to "",
            ),
        )

        applyRemoteConfig(remoteConfig)

        remoteConfig.fetchAndActivate()
            .addOnCompleteListener { task ->
                if (task.isSuccessful) {
                    applyRemoteConfig(remoteConfig)
                } else {
                    Log.d(TAG, "Remote Config fetch skipped/failed: ${task.exception?.localizedMessage}")
                }
            }

        remoteConfig.addOnConfigUpdateListener(
            object : ConfigUpdateListener {
                override fun onUpdate(configUpdate: ConfigUpdate) {
                    if (!configUpdate.updatedKeys.contains(FactCheckModelCatalog.REMOTE_CONFIG_KEY) &&
                        !configUpdate.updatedKeys.contains(XFilterBundleStore.REMOTE_CONFIG_KEY)
                    ) {
                        return
                    }
                    remoteConfig.activate().addOnCompleteListener { task ->
                        if (task.isSuccessful) {
                            applyRemoteConfig(remoteConfig)
                        }
                    }
                }

                override fun onError(error: FirebaseRemoteConfigException) {
                    Log.d(TAG, "Remote Config realtime listener error: ${error.localizedMessage}")
                }
            },
        )
    }

    private fun applyRemoteConfig(remoteConfig: FirebaseRemoteConfig) {
        val jsonString = remoteConfig.getString(FactCheckModelCatalog.REMOTE_CONFIG_KEY)
        val parsed = FactCheckModelCatalog.parse(jsonString)
        catalog = parsed
        _availableModels.value = parsed.models
        val storedId = prefs.getString(KEY, null) ?: _selectedModel.value.id
        val resolved = parsed.resolve(storedId)
        _selectedModel.value = resolved
        if (resolved.id != storedId) {
            prefs.edit().putString(KEY, resolved.id).apply()
        }
        if (AppGraph.isInitialized) {
            AppGraph.xFilterBundle.handleRemoteConfigManifest(
                remoteConfig.getString(XFilterBundleStore.REMOTE_CONFIG_KEY),
            )
        }
    }

    companion object {
        private const val TAG = "FactCheckModels"
        private const val PREFS = "robin_prefs"
        const val KEY = "robin:factCheckModelId"
    }
}
