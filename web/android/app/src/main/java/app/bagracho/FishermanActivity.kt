package app.bagracho

import android.content.Intent
import android.graphics.Color.TRANSPARENT
import android.os.Build
import android.os.Bundle
import androidx.activity.ComponentActivity
import androidx.activity.SystemBarStyle
import androidx.activity.compose.setContent
import androidx.activity.enableEdgeToEdge
import androidx.compose.foundation.Image
import androidx.compose.foundation.background
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.Spacer
import androidx.compose.foundation.layout.WindowInsets
import androidx.compose.foundation.layout.asPaddingValues
import androidx.compose.foundation.layout.calculateEndPadding
import androidx.compose.foundation.layout.calculateStartPadding
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.heightIn
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.safeDrawing
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.layout.width
import androidx.compose.foundation.layout.widthIn
import androidx.compose.foundation.lazy.LazyColumn
import androidx.compose.foundation.lazy.items
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.selection.toggleable
import androidx.compose.foundation.shape.CircleShape
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.foundation.text.selection.SelectionContainer
import androidx.compose.foundation.verticalScroll
import androidx.compose.material3.Button
import androidx.compose.material3.ButtonDefaults
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.OutlinedButton
import androidx.compose.material3.Surface
import androidx.compose.material3.Switch
import androidx.compose.material3.SwitchDefaults
import androidx.compose.material3.Text
import androidx.compose.material3.darkColorScheme
import androidx.compose.runtime.Composable
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.rememberCoroutineScope
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.platform.LocalLayoutDirection
import androidx.compose.ui.res.painterResource
import androidx.compose.ui.semantics.Role
import androidx.compose.ui.semantics.heading
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.style.TextAlign
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.sp
import androidx.lifecycle.Lifecycle
import androidx.lifecycle.compose.LocalLifecycleOwner
import androidx.lifecycle.compose.collectAsStateWithLifecycle
import androidx.lifecycle.repeatOnLifecycle
import kotlin.time.Duration.Companion.seconds
import kotlinx.coroutines.delay
import kotlinx.coroutines.launch

/** What the app is, the first time; after that, how the fisherman is. Bagracho itself is somewhere else: a page of its own. */
class FishermanActivity : ComponentActivity() {
    override fun onCreate(savedInstanceState: Bundle?) {
        super.onCreate(savedInstanceState)
        enableEdgeToEdge(SystemBarStyle.dark(TRANSPARENT), SystemBarStyle.dark(TRANSPARENT))
        // Whoever comes here because he does not answer finds him awake.
        if (savedInstanceState == null && EntryActivity.beenHere(this)) FishermanService.on(this)
        setContent {
            MaterialTheme(
                colorScheme =
                    darkColorScheme(
                        primary = Orange,
                        onPrimary = Night,
                        background = Night,
                        onBackground = Cream,
                        surface = Raised,
                        onSurface = Cream,
                        onSurfaceVariant = Muted,
                        outline = Slate,
                    ),
            ) {
                val beenHere = remember { EntryActivity.beenHere(this) }
                Surface(Modifier.fillMaxSize(), color = Night) {
                    if (beenHere) {
                        Board(::openBagracho)
                    } else {
                        Hello {
                            EntryActivity.remember(this)
                            openBagracho()
                            finishAndRemoveTask()
                        }
                    }
                }
            }
        }
    }

    private fun openBagracho() {
        startActivity(Intent(this, EntryActivity::class.java).addFlags(Intent.FLAG_ACTIVITY_NEW_TASK).putExtra(EntryActivity.ANYWAY, true))
    }
}

@Composable
private fun Hello(onStart: () -> Unit) {
    Column(
        Modifier
            .verticalScroll(rememberScrollState())
            .padding(WindowInsets.safeDrawing.asPaddingValues())
            .padding(horizontal = 24.dp, vertical = 32.dp),
        horizontalAlignment = Alignment.CenterHorizontally,
        verticalArrangement = Arrangement.spacedBy(20.dp),
    ) {
        Column(Modifier.widthIn(max = 480.dp), verticalArrangement = Arrangement.spacedBy(20.dp)) {
            Image(painterResource(R.drawable.fish), null, Modifier.size(144.dp).align(Alignment.CenterHorizontally))
            Title("Bagracho, con todo YouTube Music", TextAlign.Center)
            Text(
                "Buscás un tema, esta app lo trae a tu teléfono y Bagracho lo engancha. No usa tu cuenta.",
                Modifier.fillMaxWidth(),
                color = Muted,
                textAlign = TextAlign.Center,
            )
            Text("La primera vez te van a preguntar dos cosas. A las dos, que sí:", fontWeight = FontWeight.SemiBold)
            Step(1, "Bagracho, si sumás YouTube Music. Tocá «Ver qué pide» y después «Sumarla».")
            Step(2, "El navegador, si Bagracho puede hablar con otras apps del teléfono. La otra app es esta.")
            BigButton("Empezar", onStart)
            Text(
                "Es para uso tuyo: bajar audio va contra los términos de YouTube.",
                Modifier.fillMaxWidth(),
                color = Muted,
                fontSize = 13.sp,
                textAlign = TextAlign.Center,
            )
        }
    }
}

@Composable
private fun Step(
    number: Int,
    text: String,
) {
    Row(horizontalArrangement = Arrangement.spacedBy(14.dp)) {
        Box(Modifier.size(28.dp).background(Raised, CircleShape), Alignment.Center) { Text("$number", color = Orange, fontWeight = FontWeight.Bold) }
        Text(text, Modifier.weight(1f).padding(top = 2.dp))
    }
}

@Composable
private fun Board(onOpen: () -> Unit) {
    val context = LocalContext.current
    val scope = rememberCoroutineScope()
    val state by Fisherman.state.collectAsStateWithLifecycle()
    val said by Fisherman.said.collectAsStateWithLifecycle()
    var checking by remember { mutableStateOf(false) }

    val owner = LocalLifecycleOwner.current
    LaunchedEffect(owner) {
        owner.repeatOnLifecycle(Lifecycle.State.STARTED) {
            while (true) {
                Fisherman.look()
                delay(1.seconds)
            }
        }
    }

    val safe = WindowInsets.safeDrawing.asPaddingValues()
    val way = LocalLayoutDirection.current
    LazyColumn(
        Modifier.fillMaxSize().padding(start = safe.calculateStartPadding(way), end = safe.calculateEndPadding(way)),
        contentPadding =
            androidx.compose.foundation.layout.PaddingValues(
                start = 20.dp,
                top = safe.calculateTopPadding() + 20.dp,
                end = 20.dp,
                bottom = safe.calculateBottomPadding() + 24.dp,
            ),
        horizontalAlignment = Alignment.CenterHorizontally,
    ) {
        item {
            Column(Modifier.widthIn(max = 560.dp), verticalArrangement = Arrangement.spacedBy(14.dp)) {
                Row(verticalAlignment = Alignment.CenterVertically, horizontalArrangement = Arrangement.spacedBy(14.dp)) {
                    Image(painterResource(R.drawable.fish), null, Modifier.size(72.dp))
                    Column {
                        Title("El pescador")
                        Text("Trae de YouTube Music lo que le pide Bagracho.", color = Muted)
                    }
                }
                HowHeIs(state)
                BigButton("Abrir Bagracho", onOpen)
                Row(horizontalArrangement = Arrangement.spacedBy(10.dp)) {
                    SmallButton(if (checking) "Probando…" else "Probar que ande", Modifier.weight(1f), enabled = !checking) {
                        checking = true
                        scope.launch {
                            Fisherman.check(context)
                            checking = false
                        }
                    }
                    SmallButton("Mandar lo que anotó", Modifier.weight(1f)) {
                        scope.launch {
                            val about = "Bagracho ${BuildConfig.VERSION_NAME}, Android ${Build.VERSION.RELEASE}, ${Build.MANUFACTURER} ${Build.MODEL}"
                            // What fits in a message: the end is the part that matters.
                            val notes = Fisherman.notebook(context).takeLast(60_000).substringAfter('\n')
                            val send = Intent(Intent.ACTION_SEND).setType("text/plain").putExtra(Intent.EXTRA_TEXT, "$about\n\n$notes")
                            context.startActivity(Intent.createChooser(send, null))
                        }
                    }
                }
                Text(
                    "Lo que fue haciendo",
                    Modifier.padding(top = 10.dp, bottom = 4.dp).semantics { heading() },
                    fontWeight = FontWeight.Bold,
                )
            }
        }
        if (said.isEmpty()) item { Text("Todavía nada.", Modifier.widthIn(max = 560.dp).fillMaxWidth(), color = Muted) }
        items(said.asReversed()) { line ->
            SelectionContainer { Text(line, Modifier.widthIn(max = 560.dp).fillMaxWidth().padding(vertical = 3.dp), Muted, fontSize = 13.sp) }
        }
        item {
            val version = (state as? State.Awake)?.let { ", yt-dlp ${it.version}" }.orEmpty()
            Text("Versión ${BuildConfig.VERSION_NAME}$version", Modifier.padding(top = 20.dp), Slate, fontSize = 12.sp)
        }
    }
}

/** The switch, and beside it what he is at. */
@Composable
private fun HowHeIs(state: State) {
    val context = LocalContext.current
    val on = state is State.Awake || state is State.WakingUp
    val (title, detail) =
        when (state) {
            State.Asleep -> "Está apagado" to "Sin él, Bagracho no llega a YouTube Music."
            State.WakingUp -> "Se está despertando" to "Un segundo."
            is State.Fallen -> "Se cayó" to state.why
            is State.Awake -> "Está atento" to doing(state)
        }
    Row(
        Modifier
            .fillMaxWidth()
            .background(Raised, RoundedCornerShape(18.dp))
            .toggleable(on, role = Role.Switch) { if (it) FishermanService.on(context) else FishermanService.off(context) }
            .padding(horizontal = 18.dp, vertical = 16.dp),
        verticalAlignment = Alignment.CenterVertically,
    ) {
        Column(Modifier.weight(1f)) {
            Text(title, fontWeight = FontWeight.Bold, fontSize = 18.sp)
            Text(detail, color = Muted)
        }
        Spacer(Modifier.width(14.dp))
        Switch(
            on,
            onCheckedChange = null,
            colors = SwitchDefaults.colors(checkedTrackColor = Orange, checkedThumbColor = Night, uncheckedTrackColor = Night),
        )
    }
}

private fun doing(he: State.Awake): String {
    val coming = he.coming.firstOrNull()
    return when {
        coming != null -> "Trayendo ${coming.first?.let { "«$it»" } ?: "un tema"}${coming.second?.let { ", $it %" }.orEmpty()}"
        he.restingSec > 0 -> "YouTube pidió un respiro. Sigue en ${he.restingSec} s."
        he.toBeAdded -> "Falta que Bagracho lo sume: abrilo y tocá «Ver qué pide»."
        else -> "Espera que Bagracho le pida algo."
    }
}

@Composable
private fun Title(
    text: String,
    align: TextAlign = TextAlign.Start,
) = Text(text, Modifier.semantics { heading() }, fontSize = 26.sp, lineHeight = 30.sp, fontWeight = FontWeight.ExtraBold, textAlign = align)

@Composable
private fun BigButton(
    text: String,
    onClick: () -> Unit,
) = Button(onClick, Modifier.fillMaxWidth().heightIn(min = 56.dp), shape = RoundedCornerShape(18.dp)) {
    Text(text, fontSize = 18.sp, fontWeight = FontWeight.Bold)
}

@Composable
private fun SmallButton(
    text: String,
    modifier: Modifier,
    enabled: Boolean = true,
    onClick: () -> Unit,
) = OutlinedButton(
    onClick,
    modifier.heightIn(min = 48.dp),
    enabled,
    shape = RoundedCornerShape(14.dp),
    colors = ButtonDefaults.outlinedButtonColors(contentColor = Cream),
) { Text(text, textAlign = TextAlign.Center, lineHeight = 18.sp) }

// The same as the page's.
private val Night = Color(0xFF06060D)
private val Raised = Color(0xFF101624)
private val Slate = Color(0xFF39485E)
private val Muted = Color(0xFF9AA7BB)
private val Cream = Color(0xFFFCF4EA)
private val Orange = Color(0xFFFF7D1C)
