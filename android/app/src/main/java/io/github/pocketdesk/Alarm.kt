package io.github.pocketdesk

import android.app.Activity
import android.app.Notification
import android.app.NotificationChannel
import android.app.NotificationManager
import android.app.PendingIntent
import android.content.BroadcastReceiver
import android.content.Context
import android.content.Intent
import android.graphics.Color
import android.graphics.Typeface
import android.graphics.drawable.Icon
import android.media.AudioAttributes
import android.media.RingtoneManager
import android.os.Build
import android.os.Bundle
import android.view.Gravity
import android.view.WindowManager
import android.widget.Button
import android.widget.LinearLayout
import android.widget.TextView
import java.text.DateFormat
import java.util.Date
import org.json.JSONObject

/**
 * Ringing a reminder: a high-priority notification that keeps sounding (FLAG_INSISTENT) with the
 * alarm ringtone until it is stopped or snoozed. It opens [AlarmActivity] over the lock screen.
 */
object Alarm {
    const val ACTION_STOP = "io.github.pocketdesk.ALARM_STOP"
    const val ACTION_SNOOZE = "io.github.pocketdesk.ALARM_SNOOZE"
    private const val CHANNEL = "reminders"
    private const val SNOOZE_MS = 10 * 60_000L

    private fun nm(c: Context) = c.getSystemService(NotificationManager::class.java)

    private val audio: AudioAttributes =
        AudioAttributes.Builder()
            .setUsage(AudioAttributes.USAGE_ALARM)
            .setContentType(AudioAttributes.CONTENT_TYPE_SONIFICATION)
            .build()

    private fun sound() =
        RingtoneManager.getDefaultUri(RingtoneManager.TYPE_ALARM)
            ?: RingtoneManager.getDefaultUri(RingtoneManager.TYPE_RINGTONE)

    fun ensureChannel(c: Context) {
        if (Build.VERSION.SDK_INT < 26) return
        val ch = NotificationChannel(CHANNEL, "Reminders", NotificationManager.IMPORTANCE_HIGH).apply {
            description = "Alarms for your PocketDesk reminders"
            setSound(sound(), audio)
            enableVibration(true)
            vibrationPattern = longArrayOf(0, 700, 500, 700)
            lockscreenVisibility = Notification.VISIBILITY_PUBLIC
        }
        nm(c).createNotificationChannel(ch)
    }

    private fun action(c: Context, act: String, r: JSONObject): PendingIntent =
        PendingIntent.getBroadcast(
            c,
            (act + r.optString("id")).hashCode(),
            Intent(c, AlarmReceiver::class.java).setAction(act)
                .putExtra("id", r.optString("id"))
                .putExtra("text", r.optString("text")),
            PendingIntent.FLAG_UPDATE_CURRENT or PendingIntent.FLAG_IMMUTABLE,
        )

    fun ring(c: Context, r: JSONObject) {
        ensureChannel(c)
        val id = r.optString("id")
        val text = r.optString("text")
        val time = DateFormat.getTimeInstance(DateFormat.SHORT).format(Date(r.optLong("at")))
        val screen = PendingIntent.getActivity(
            c,
            id.hashCode(),
            Intent(c, AlarmActivity::class.java)
                .putExtra("id", id).putExtra("text", text).putExtra("time", time)
                .addFlags(Intent.FLAG_ACTIVITY_NEW_TASK or Intent.FLAG_ACTIVITY_NO_USER_ACTION),
            PendingIntent.FLAG_UPDATE_CURRENT or PendingIntent.FLAG_IMMUTABLE,
        )
        val b = if (Build.VERSION.SDK_INT >= 26) {
            Notification.Builder(c, CHANNEL)
        } else {
            @Suppress("DEPRECATION")
            Notification.Builder(c).setSound(sound(), audio).setPriority(Notification.PRIORITY_MAX)
                .setVibrate(longArrayOf(0, 700, 500, 700))
        }
        val icon = Icon.createWithResource(c, android.R.drawable.ic_lock_idle_alarm)
        val n = b.setSmallIcon(android.R.drawable.ic_lock_idle_alarm)
            .setContentTitle("⏰ $text")
            .setContentText(time)
            .setCategory(Notification.CATEGORY_ALARM)
            .setVisibility(Notification.VISIBILITY_PUBLIC)
            .setFullScreenIntent(screen, true)
            .setContentIntent(screen)
            .setOngoing(true)
            .setAutoCancel(false)
            .addAction(Notification.Action.Builder(icon, "Stop", action(c, ACTION_STOP, r)).build())
            .addAction(Notification.Action.Builder(icon, "Snooze 10 min", action(c, ACTION_SNOOZE, r)).build())
            .build()
        n.flags = n.flags or Notification.FLAG_INSISTENT // repeat the sound until stopped
        nm(c).notify(id.hashCode(), n)
    }

    fun stop(c: Context, id: String) {
        nm(c).cancel(id.hashCode())
    }

    fun snooze(c: Context, id: String, text: String) {
        stop(c, id)
        val r = JSONObject()
            .put("id", "s" + System.currentTimeMillis().toString(36))
            .put("text", text)
            .put("at", System.currentTimeMillis() + SNOOZE_MS)
            .put("email", false) // the email already went out the first time
        Reminders.save(c, r)
    }
}

/** Puts alarms back after a reboot or an app update (both clear them). */
class BootReceiver : BroadcastReceiver() {
    override fun onReceive(c: Context, intent: Intent) {
        if (intent.action == Intent.ACTION_BOOT_COMPLETED || intent.action == Intent.ACTION_MY_PACKAGE_REPLACED) {
            Reminders.rescheduleAll(c)
            Mailer.retryLater(c)
        }
    }
}

/** Fires reminders and handles Stop / Snooze. Not exported: only our own PendingIntents reach it. */
class AlarmReceiver : BroadcastReceiver() {
    override fun onReceive(c: Context, intent: Intent) {
        val id = intent.getStringExtra("id") ?: ""
        when (intent.action) {
            Reminders.ACTION_FIRE -> {
                val r = Reminders.get(c, id) ?: return
                Reminders.remove(c, id)
                Alarm.ring(c, r)
                if (r.optBoolean("email")) Mailer.queue(c, r)
            }
            Alarm.ACTION_STOP -> Alarm.stop(c, id)
            Alarm.ACTION_SNOOZE -> Alarm.snooze(c, id, intent.getStringExtra("text") ?: "")
        }
    }
}

/** Full-screen alarm, shown over the lock screen: the reminder text with Stop and Snooze. */
class AlarmActivity : Activity() {
    override fun onCreate(savedInstanceState: Bundle?) {
        super.onCreate(savedInstanceState)
        if (Build.VERSION.SDK_INT >= 27) {
            setShowWhenLocked(true)
            setTurnScreenOn(true)
        } else {
            @Suppress("DEPRECATION")
            window.addFlags(
                WindowManager.LayoutParams.FLAG_SHOW_WHEN_LOCKED or WindowManager.LayoutParams.FLAG_TURN_SCREEN_ON,
            )
        }
        window.addFlags(WindowManager.LayoutParams.FLAG_KEEP_SCREEN_ON)

        val id = intent.getStringExtra("id") ?: ""
        val text = intent.getStringExtra("text") ?: ""
        val dp = resources.displayMetrics.density
        fun label(s: String, size: Float, color: Int, bold: Boolean = false) = TextView(this).apply {
            this.text = s
            textSize = size
            setTextColor(color)
            gravity = Gravity.CENTER
            if (bold) typeface = Typeface.DEFAULT_BOLD
            setPadding(0, (8 * dp).toInt(), 0, (8 * dp).toInt())
        }
        fun button(s: String, bg: Int, onClick: () -> Unit) = Button(this).apply {
            this.text = s
            textSize = 20f
            setTextColor(Color.WHITE)
            setBackgroundColor(bg)
            setOnClickListener { onClick(); finish() }
            layoutParams = LinearLayout.LayoutParams(LinearLayout.LayoutParams.MATCH_PARENT, (64 * dp).toInt()).apply {
                topMargin = (14 * dp).toInt()
            }
        }
        val root = LinearLayout(this).apply {
            orientation = LinearLayout.VERTICAL
            gravity = Gravity.CENTER
            setBackgroundColor(0xFF0B0D12.toInt())
            val pad = (28 * dp).toInt()
            setPadding(pad, pad, pad, pad)
            addView(label("⏰", 64f, Color.WHITE))
            addView(label(intent.getStringExtra("time") ?: "", 22f, 0xFF8A93A6.toInt()))
            addView(label(text, 30f, Color.WHITE, bold = true))
            addView(button("Stop", 0xFF6D5DFC.toInt()) { Alarm.stop(this@AlarmActivity, id) })
            addView(button("Snooze 10 min", 0xFF262C3B.toInt()) { Alarm.snooze(this@AlarmActivity, id, text) })
        }
        setContentView(root)
    }
}
