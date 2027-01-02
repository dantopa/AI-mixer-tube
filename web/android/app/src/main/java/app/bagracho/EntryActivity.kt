package app.bagracho

import android.app.ActivityManager
import android.content.Context
import android.content.Intent
import android.net.Uri
import android.os.Bundle
import androidx.browser.customtabs.CustomTabsCallback
import androidx.core.content.edit
import androidx.core.splashscreen.SplashScreen.Companion.installSplashScreen
import com.google.androidbrowserhelper.trusted.LauncherActivity
import kotlin.time.Duration.Companion.seconds
import kotlinx.coroutines.MainScope
import kotlinx.coroutines.cancel
import kotlinx.coroutines.flow.first
import kotlinx.coroutines.launch
import kotlinx.coroutines.withTimeoutOrNull

/**
 * The icon, and "Sumar a Bagracho" in the other apps' share menu: wakes the fisherman up and opens Bagracho, which is a web
 * page, with nothing of the browser around it. Google's [LauncherActivity] does that part.
 */
class EntryActivity : LauncherActivity() {
    private val scope = MainScope()

    override fun onCreate(savedInstanceState: Bundle?) {
        // The fish stays until there is something else to see.
        installSplashScreen().setKeepOnScreenCondition { !isFinishing }
        super.onCreate(savedInstanceState)
        // Google's starts it again when it is not in a task of its own.
        if (isFinishing) return
        if (!beenHere(this)) {
            startActivity(Intent(this, FishermanActivity::class.java))
            finish()
            return
        }
        FishermanService.on(this)
        scope.launch {
            // He takes a second or two. If he takes longer, Bagracho finds him later: it has more music than his.
            val he =
                withTimeoutOrNull(if (isNew()) 30.seconds else 8.seconds) {
                    Fisherman.state.first { it is State.Awake || it is State.Fallen }
                    // Bagracho may have met him since the last time anybody asked.
                    Fisherman.look()
                }
            when {
                // Opening it again would load the page again, and stop the music.
                isBagrachoBelow() && !isNew() && shared() == null && (he as? State.Awake)?.toBeAdded != true -> finish()
                // Why he does not get up is said there; and Bagracho can be opened without him.
                he is State.Fallen && !intent.hasExtra(ANYWAY) -> {
                    startActivity(Intent(this@EntryActivity, FishermanActivity::class.java))
                    finish()
                }
                else -> {
                    launchTwa()
                    memory(this@EntryActivity).edit { putInt("opened", BuildConfig.VERSION_CODE) }
                }
            }
        }
    }

    /** Whether the page is already open, and this is on top of it. The browser shows it from within this app's task. */
    private fun isBagrachoBelow() =
        getSystemService(ActivityManager::class.java).appTasks.mapNotNull { it.taskInfo }.any { task ->
            task.numActivities > 0 && task.baseActivity?.let { it.packageName != packageName } == true
        }

    /** Whether this version of the app has yet to open Bagracho: then the page is brought up to date too. */
    private fun isNew() = memory(this).getInt("opened", 0) != BuildConfig.VERSION_CODE

    private fun shared(): String? = intent.takeIf { it.action == Intent.ACTION_SEND }?.getStringExtra(Intent.EXTRA_TEXT)

    override fun onDestroy() {
        scope.cancel()
        super.onDestroy()
    }

    override fun shouldLaunchImmediately() = false

    override fun getLaunchingUrl(): Uri {
        val shared = shared()
        val he = Fisherman.state.value as? State.Awake
        val address = Fisherman.address(this)
        return when {
            shared != null -> Uri.parse(BuildConfig.PAGE).buildUpon().path("/").appendQueryParameter("text", shared).build()
            // That page brings Bagracho up to date first: the copy the browser keeps may not know about these links.
            he?.toBeAdded == true -> Uri.parse("${BuildConfig.PAGE}/sumar.html#sumar=${Uri.encode(he.plugin)}&app=${BuildConfig.VERSION_NAME}")
            address != null && isNew() -> Uri.parse("${BuildConfig.PAGE}/sumar.html#sumar=${Uri.encode(address)}&falta=1&app=${BuildConfig.VERSION_NAME}")
            // The page may have lost him, and only he knows his address: it asks for him again just in that case.
            address != null -> Uri.parse("${BuildConfig.PAGE}/#sumar=${Uri.encode(address)}&falta=1&app=${BuildConfig.VERSION_NAME}")
            else -> Uri.parse("${BuildConfig.PAGE}/")
        }
    }

    /** Google's makes the app crash when the page does not load, and this one works without a connection. */
    override fun getCustomTabsCallback() = CustomTabsCallback()

    companion object {
        /** Opens Bagracho whatever happened to the fisherman. */
        const val ANYWAY = "anyway"

        private fun memory(context: Context) = context.getSharedPreferences("app", Context.MODE_PRIVATE)

        /** Whether the person has seen what this is about (see [FishermanActivity]). */
        fun beenHere(context: Context) = memory(context).getBoolean("been-here", false)

        fun remember(context: Context) = memory(context).edit { putBoolean("been-here", true) }
    }
}
