package chat.agentes.pushfaces

import android.app.NotificationManager
import android.content.Context
import android.os.Build
import expo.modules.notifications.notifications.model.NotificationBehaviorRecord
import expo.modules.notifications.notifications.model.triggers.FirebaseNotificationTrigger
import expo.modules.notifications.service.NotificationsService
import expo.modules.notifications.service.delegates.ExpoPresentationDelegate
import expo.modules.notifications.service.interfaces.PresentationDelegate
import expo.modules.notifications.notifications.model.Notification as ExpoNotification

/**
 * expo-notifications' receiver with one change (ADR 0071, addendum of 2026-12-10): a push from someone is presented
 * as their conversation, with their face (`Conversations`). Declared in this module's manifest ahead of expo's own by
 * its intent filter's priority, so expo-notifications sends its work here; everything else (taps, buttons, categories,
 * scheduling, dismissing) is expo's, unchanged.
 */
class FacesNotificationsService : NotificationsService() {
  override fun getPresentationDelegate(context: Context): PresentationDelegate = FacesPresentationDelegate(context)
}

internal class FacesPresentationDelegate(context: Context) : ExpoPresentationDelegate(context) {
  override suspend fun createNotification(
    notification: ExpoNotification,
    notificationBehavior: NotificationBehaviorRecord?,
  ): android.app.Notification {
    val trigger = notification.notificationRequest.trigger as? FirebaseNotificationTrigger
    trigger?.let { onMessages(it) }
    val built = super.createNotification(notification, notificationBehavior)
    if (trigger == null) return built
    val from = Sender.of(trigger.remoteMessage) ?: return built
    // A face is never worth the push: anything that fails leaves expo's notification as it was.
    return runCatching { Conversations.dress(context, built, from, System.currentTimeMillis()) }.getOrDefault(built)
  }

  /**
   * A push names the app's first channel, `default`, made with no vibration, which Android never lets an app change. The
   * app has another in its place (`MESSAGES_CHANNEL`, apps/mobile/src/lib/push.ts): expo reads the channel's name from the
   * message, so it is changed there before expo builds the notification.
   */
  private fun onMessages(trigger: FirebaseNotificationTrigger) {
    if (Build.VERSION.SDK_INT < Build.VERSION_CODES.O) return
    runCatching {
      val data = trigger.remoteMessage.data
      if (data["channelId"] != "default") return
      val manager = context.getSystemService(NotificationManager::class.java)
      if (manager.getNotificationChannel("messages") != null) data["channelId"] = "messages"
    }
  }
}
