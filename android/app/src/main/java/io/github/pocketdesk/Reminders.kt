package io.github.pocketdesk

import android.annotation.SuppressLint
import android.app.AlarmManager
import android.app.PendingIntent
import android.content.Context
import android.content.Intent
import android.os.Build
import org.json.JSONArray
import org.json.JSONObject

/**
 * The phone's reminders, kept in SharedPreferences and scheduled with AlarmManager.
 * Each reminder is {id, at (ms), text, email}. A reminder is removed once it has rung.
 */
object Reminders {
    const val ACTION_FIRE = "io.github.pocketdesk.REMINDER_FIRE"
    private const val KEY = "reminders"

    private fun prefs(c: Context) = c.getSharedPreferences("pocketdesk", Context.MODE_PRIVATE)

    @Synchronized
    fun all(c: Context): List<JSONObject> {
        val arr = runCatching { JSONArray(prefs(c).getString(KEY, "[]")) }.getOrDefault(JSONArray())
        return (0 until arr.length()).map { arr.getJSONObject(it) }.sortedBy { it.optLong("at") }
    }

    @Synchronized
    private fun write(c: Context, list: List<JSONObject>) {
        prefs(c).edit().putString(KEY, JSONArray(list).toString()).apply()
    }

    fun get(c: Context, id: String): JSONObject? = all(c).firstOrNull { it.optString("id") == id }

    /** Add or replace a reminder and schedule its alarm. Returns an error message or "". */
    fun save(c: Context, r: JSONObject): String {
        val id = r.optString("id").take(40)
        val text = r.optString("text").trim().take(200)
        val at = r.optLong("at")
        if (id.isEmpty() || text.isEmpty()) return "The reminder needs a text"
        if (at < System.currentTimeMillis()) return "That time has already passed"
        val clean = JSONObject().put("id", id).put("text", text).put("at", at).put("email", r.optBoolean("email"))
        write(c, all(c).filter { it.optString("id") != id } + clean)
        schedule(c, clean)
        return ""
    }

    fun remove(c: Context, id: String) {
        cancel(c, id)
        write(c, all(c).filter { it.optString("id") != id })
    }

    /** After a reboot alarms are gone: set them again, and ring the ones missed while the phone was off. */
    fun rescheduleAll(c: Context) {
        val now = System.currentTimeMillis()
        for (r in all(c)) {
            if (r.optLong("at") < now) r.put("at", now + 5_000)
            schedule(c, r)
        }
    }

    private fun fireIntent(c: Context, id: String): PendingIntent =
        PendingIntent.getBroadcast(
            c,
            id.hashCode(),
            Intent(c, AlarmReceiver::class.java).setAction(ACTION_FIRE).putExtra("id", id),
            PendingIntent.FLAG_UPDATE_CURRENT or PendingIntent.FLAG_IMMUTABLE,
        )

    // exactAllowed() is checked right below; lint can't see through the helper.
    @SuppressLint("ScheduleExactAlarm", "MissingPermission")
    private fun schedule(c: Context, r: JSONObject) {
        val am = c.getSystemService(AlarmManager::class.java)
        val at = r.optLong("at")
        val fire = fireIntent(c, r.optString("id"))
        if (exactAllowed(c)) {
            // An alarm clock: exact, wakes the phone, and shows in the status bar like the clock app's alarms.
            val show = PendingIntent.getActivity(
                c, 0, Intent(c, MainActivity::class.java), PendingIntent.FLAG_IMMUTABLE,
            )
            am.setAlarmClock(AlarmManager.AlarmClockInfo(at, show), fire)
        } else {
            am.setAndAllowWhileIdle(AlarmManager.RTC_WAKEUP, at, fire)
        }
    }

    private fun cancel(c: Context, id: String) {
        c.getSystemService(AlarmManager::class.java).cancel(fireIntent(c, id))
    }

    fun exactAllowed(c: Context): Boolean =
        Build.VERSION.SDK_INT < 31 || c.getSystemService(AlarmManager::class.java).canScheduleExactAlarms()
}
