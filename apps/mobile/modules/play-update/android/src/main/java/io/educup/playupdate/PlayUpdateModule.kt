package io.educup.playupdate

import com.google.android.play.core.appupdate.AppUpdateManagerFactory
import com.google.android.play.core.appupdate.AppUpdateOptions
import com.google.android.play.core.install.model.AppUpdateType.IMMEDIATE
import com.google.android.play.core.install.model.UpdateAvailability
import expo.modules.kotlin.Promise
import expo.modules.kotlin.modules.Module
import expo.modules.kotlin.modules.ModuleDefinition

class PlayUpdateModule : Module() {
  override fun definition() = ModuleDefinition {
    Name("PlayUpdate")

    // Play owns eligibility, download, installation and restart. Each launch needs fresh AppUpdateInfo.
    AsyncFunction("check") { acceptedVersion: Int, promise: Promise ->
      val activity = appContext.currentActivity
      if (activity == null) {
        promise.resolve("unavailable")
        return@AsyncFunction
      }
      val manager = AppUpdateManagerFactory.create(activity.applicationContext)
      manager.appUpdateInfo.addOnSuccessListener { info ->
        val version = info.availableVersionCode()
        val resume = info.updateAvailability() == UpdateAvailability.DEVELOPER_TRIGGERED_UPDATE_IN_PROGRESS
        val available = info.updateAvailability() == UpdateAvailability.UPDATE_AVAILABLE
        when {
          activity !== appContext.currentActivity || activity.isFinishing || activity.isDestroyed ||
            !activity.hasWindowFocus() -> promise.resolve("unavailable")
          resume || (available && version == acceptedVersion && info.isUpdateTypeAllowed(IMMEDIATE)) -> {
            try {
              manager.startUpdateFlow(info, activity, AppUpdateOptions.newBuilder(IMMEDIATE).build())
                .addOnSuccessListener { promise.resolve("handled") }
                .addOnFailureListener { promise.resolve("unavailable") }
                .addOnCanceledListener { promise.resolve("handled") }
            } catch (_: Exception) {
              promise.resolve("unavailable")
            }
          }
          available && acceptedVersion == 0 -> promise.resolve(version.toString())
          else -> promise.resolve("unavailable")
        }
      }.addOnFailureListener { promise.resolve("unavailable") }
        .addOnCanceledListener { promise.resolve("unavailable") }
    }
  }
}
