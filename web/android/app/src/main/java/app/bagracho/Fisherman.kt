package app.bagracho

import android.content.Context
import android.util.Log
import com.chaquo.python.PyException
import com.chaquo.python.PyObject
import com.chaquo.python.Python
import com.chaquo.python.android.AndroidPlatform
import java.io.File
import java.util.concurrent.Executors
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.SupervisorJob
import kotlinx.coroutines.asCoroutineDispatcher
import kotlinx.coroutines.flow.MutableStateFlow
import kotlinx.coroutines.flow.StateFlow
import kotlinx.coroutines.flow.asStateFlow
import kotlinx.coroutines.flow.update
import kotlinx.coroutines.launch
import kotlinx.coroutines.withContext
import org.json.JSONObject

/** What he says while he works, from threads of his own. */
interface Ears {
    fun line(text: String)

    fun fell(why: String)
}

/** How he is. */
sealed interface State {
    data object Asleep : State

    data object WakingUp : State

    /** As of the last time he was asked: see [Fisherman.look]. */
    data class Awake(
        /** The address of his plugin, for Bagracho. */
        val plugin: String,
        /** Bagracho does not know him yet, or knows the one he was before an update. */
        val toBeAdded: Boolean,
        /** The songs on their way, each one with how much of it is here. */
        val coming: List<Pair<String?, Int?>>,
        /** Seconds since Bagracho last asked for something. */
        val quietSec: Int,
        /** Seconds to go of the break YouTube asked for. */
        val restingSec: Int,
        /** Of yt-dlp. */
        val version: String,
    ) : State

    /** Each time he falls is another one, also when the reason is the same. */
    class Fallen(val why: String) : State
}

/**
 * The fisherman (pescador.py), who lives in Python inside this app. There is only one: Python is started once in the life of
 * the app, and from then on he falls asleep and wakes up.
 */
object Fisherman {
    private const val PORT = 8765

    /** For Bagracho, when nobody answers it: what to say, next to a button, and what the button opens ([WakeActivity]). */
    private const val AGAIN = "tocá «Prender»"
    private const val LINK = "bagracho-pescador://prender"

    /** He is spoken to from a single thread: nobody wakes him up twice. */
    private val thread = Executors.newSingleThreadExecutor { Thread(it, "fisherman") }.asCoroutineDispatcher()
    private val scope = CoroutineScope(SupervisorJob() + thread)
    private var inside: PyObject? = null

    private val _state = MutableStateFlow<State>(State.Asleep)
    val state: StateFlow<State> = _state.asStateFlow()

    private val _said = MutableStateFlow(emptyList<String>())

    /** The latest things he said, the last one at the end. */
    val said: StateFlow<List<String>> = _said.asStateFlow()

    private val ears =
        object : Ears {
            override fun line(text: String) {
                Log.i("Pescador", text)
                _said.update { (it + text).takeLast(200) }
            }

            override fun fell(why: String) {
                _state.value = State.Fallen(why)
            }
        }

    /** The address of his plugin, which is known before he is up: his key is the same every day. Null until he has one. */
    fun address(context: Context): String? =
        runCatching { File(context.filesDir, "pescador/llave").readText().trim() }
            .getOrNull()
            ?.takeIf { it.isNotEmpty() }
            ?.let { "http://127.0.0.1:$PORT/$it/plugin.json" }

    fun wake(context: Context) {
        scope.launch {
            if (_state.value is State.Awake) return@launch
            _state.value = State.WakingUp
            _state.value =
                try {
                    val he = born(context.applicationContext)
                    he.callAttr("wake", PORT, AGAIN, LINK)
                    howIs(he)
                } catch (e: PyException) {
                    val why = e.message.orEmpty()
                    ears.line(why)
                    State.Fallen(if ("Address already in use" in why) "El puerto $PORT está ocupado. ¿Hay otro pescador andando, en Termux?" else why)
                }
        }
    }

    fun sleep() {
        scope.launch {
            inside?.callAttr("sleep")
            _state.value = State.Asleep
        }
    }

    /** Asks him how he is now. */
    suspend fun look(): State =
        withContext(thread) {
            val he = inside
            if (he != null && _state.value is State.Awake) _state.value = howIs(he)
            _state.value
        }

    /** Has him try every step of bringing a song, telling how each one went. */
    suspend fun check(context: Context) =
        withContext(Dispatchers.IO) {
            runCatching { born(context.applicationContext).callAttr("check") }.onFailure { ears.line("no pudo probar: ${it.message}") }
            Unit
        }

    /** All he wrote down, for whoever has to find out what went wrong. */
    suspend fun notebook(context: Context): String =
        withContext(Dispatchers.IO) { runCatching { born(context.applicationContext).callAttr("pages").toString() }.getOrElse { it.stackTraceToString() } }

    @Synchronized
    private fun born(context: Context): PyObject {
        inside?.let { return it }
        if (!Python.isStarted()) Python.start(AndroidPlatform(context))
        val javascript = File(context.applicationInfo.nativeLibraryDir, "libqjs.so").path
        val house = File(context.filesDir, "pescador").path
        return Python.getInstance().getModule("adentro").callAttr("Inside", house, javascript, ears, arrayOf(PipePipeNet(), BraveNet())).also { inside = it }
    }

    private fun howIs(he: PyObject): State {
        val news = he.callAttr("news").toString().takeIf { it != "null" } ?: return State.Asleep
        return JSONObject(news).run {
            val coming = getJSONArray("coming")
            State.Awake(
                plugin = getString("plugin"),
                toBeAdded = getBoolean("toBeAdded"),
                coming =
                    List(coming.length()) { n ->
                        coming.getJSONObject(n).run { (if (isNull("title")) null else getString("title")) to (if (isNull("percent")) null else getInt("percent")) }
                    },
                quietSec = getInt("quiet"),
                restingSec = getInt("resting"),
                version = getString("version"),
            )
        }
    }
}
