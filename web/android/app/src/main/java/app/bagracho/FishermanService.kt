package app.bagracho

import android.app.ActivityManager
import android.app.Notification
import android.app.NotificationChannel
import android.app.NotificationManager
import android.app.PendingIntent
import android.app.Service
import android.content.Context
import android.content.Intent
import android.content.pm.ServiceInfo
import android.os.Build
import android.os.IBinder
import android.util.Log
import kotlin.time.Duration.Companion.hours
import kotlin.time.Duration.Companion.minutes
import kotlinx.coroutines.MainScope
import kotlinx.coroutines.cancel
import kotlinx.coroutines.delay
import kotlinx.coroutines.flow.drop
import kotlinx.coroutines.launch

/**
 * Keeps the fisherman awake while Bagracho plays, with the screen off too. Bagracho runs in the browser, which is another app:
 * to Android this one is doing nothing, and without a service it would be put away in a minute.
 */
class FishermanService : Service() {
    private val scope = MainScope()

    override fun onCreate() {
        super.onCreate()
        // From now on: the last time he may have fallen, and this is to put him back on his feet.
        scope.launch { Fisherman.state.drop(1).collect { if (it is State.Fallen) leave() } }
        scope.launch {
            while (true) {
                delay(1.minutes)
                Fisherman.look()
                val awake = Fisherman.state.value as? State.Awake ?: continue
                // With Bagracho open he waits for as long as a set may last; once it is closed, a while in case it is in a tab.
                if (awake.quietSec > (if (isOpen()) 6.hours else 10.minutes).inWholeSeconds) {
                    Log.i(TAG, "nobody has asked for anything in ${awake.quietSec} s")
                    turnOff()
                }
            }
        }
    }

    override fun onStartCommand(
        intent: Intent?,
        flags: Int,
        startId: Int,
    ): Int {
        if (intent?.action == OFF) {
            turnOff()
            return START_NOT_STICKY
        }
        try {
            if (Build.VERSION.SDK_INT >= 34) {
                startForeground(1, notification(), ServiceInfo.FOREGROUND_SERVICE_TYPE_SPECIAL_USE)
            } else {
                startForeground(1, notification())
            }
        } catch (e: IllegalStateException) {
            // Android brought the service back by itself, with nobody looking, and does not let it stay.
            Log.w(TAG, "not allowed to stay", e)
            stopSelf()
            return START_NOT_STICKY
        }
        Fisherman.wake(this)
        return START_STICKY
    }

    private fun turnOff() {
        Fisherman.sleep()
        leave()
    }

    private fun leave() {
        stopForeground(STOP_FOREGROUND_REMOVE)
        stopSelf()
    }

    /** Whether Bagracho, or anything else of this app, is still among the open apps. */
    private fun isOpen() = getSystemService(ActivityManager::class.java).appTasks.any { (it.taskInfo?.numActivities ?: 0) > 0 }

    private fun notification(): Notification {
        val manager = getSystemService(NotificationManager::class.java)
        val channel = NotificationChannel(CHANNEL, getString(R.string.fisherman), NotificationManager.IMPORTANCE_LOW)
        channel.description = "Mientras está atento a lo que le pide Bagracho"
        channel.setShowBadge(false)
        manager.createNotificationChannel(channel)
        val look = PendingIntent.getActivity(this, 0, Intent(this, FishermanActivity::class.java), PendingIntent.FLAG_IMMUTABLE)
        val off = PendingIntent.getService(this, 0, Intent(this, FishermanService::class.java).setAction(OFF), PendingIntent.FLAG_IMMUTABLE)
        return Notification
            .Builder(this, CHANNEL)
            .setSmallIcon(R.drawable.fish_small)
            .setContentTitle("El pescador está atento")
            .setContentText("Trae los temas que le pide Bagracho")
            .setContentIntent(look)
            .addAction(Notification.Action.Builder(null, "Apagar", off).build())
            .setOngoing(true)
            .build()
    }

    override fun onDestroy() {
        scope.cancel()
        super.onDestroy()
    }

    override fun onBind(intent: Intent?): IBinder? = null

    companion object {
        private const val TAG = "FishermanService"
        private const val CHANNEL = "fisherman"
        private const val OFF = "off"

        /** Wakes him up and keeps him so. From something the person is looking at. */
        fun on(context: Context) {
            context.startForegroundService(Intent(context, FishermanService::class.java))
        }

        fun off(context: Context) {
            context.startService(Intent(context, FishermanService::class.java).setAction(OFF))
        }
    }
}
