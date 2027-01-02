package app.bagracho

import android.net.Uri
import dev.maxrave.pipepipe.extractor.NewPipe as PipePipe
import dev.maxrave.pipepipe.extractor.ServiceList as PipePipeServices
import dev.maxrave.pipepipe.extractor.downloader.CancellableCall
import dev.maxrave.pipepipe.extractor.downloader.Downloader as PipePipeLine
import dev.maxrave.pipepipe.extractor.downloader.Request as PipePipeRequest
import dev.maxrave.pipepipe.extractor.downloader.Response as PipePipeResponse
import dev.maxrave.pipepipe.extractor.stream.StreamInfo as PipePipeInfo
import java.io.IOException
import okhttp3.Call
import okhttp3.Callback
import okhttp3.OkHttpClient
import okhttp3.Request
import okhttp3.RequestBody.Companion.toRequestBody
import okhttp3.Response
import org.json.JSONObject
import org.schabi.newpipe.extractor.NewPipe as Brave
import org.schabi.newpipe.extractor.ServiceList as BraveServices
import org.schabi.newpipe.extractor.downloader.Downloader as BraveLine
import org.schabi.newpipe.extractor.downloader.Request as BraveRequest
import org.schabi.newpipe.extractor.downloader.Response as BraveResponse
import org.schabi.newpipe.extractor.stream.StreamInfo as BraveInfo

/**
 * Somebody else than yt-dlp who knows where the sound of a song is, for the day YouTube closes the door on it. They are the
 * two that the Android app before this one used, and they go about it in ways of their own. Called from Python (`OtherNet` in
 * adentro.py), which is who brings the file.
 */
interface Net {
    /** For the fisherman's notebook. */
    val name: String

    /** JSON: `url`, `ext`, `headers` to ask for it with and, if it is known, `title`. Throws when it does not find it. */
    fun find(video: String): String
}

/** PipePipe's. The puzzles of YouTube it sends to a server of its author, api.pipepipe.dev, with nothing else in them. */
class PipePipeNet : Net {
    override val name = "con PipePipe"

    override fun find(video: String): String {
        PipePipe.init(Line)
        val info = PipePipeInfo.getInfo(PipePipeServices.YouTube, page(video))
        return best(info.name, info.audioStreams.filter { it.isUrl }.map { Offer(it.itag, it.content) })
    }

    private object Line : PipePipeLine() {
        override fun execute(request: PipePipeRequest): PipePipeResponse = line.newCall(of(request)).execute().use(::of)

        override fun executeAsync(
            request: PipePipeRequest,
            callback: AsyncCallback?,
        ): CancellableCall {
            val call = line.newCall(of(request))
            val mine = CancellableCall(call)
            call.enqueue(
                object : Callback {
                    override fun onFailure(
                        call: Call,
                        e: IOException,
                    ) {
                        mine.setFinished()
                        callback?.onError(e)
                    }

                    override fun onResponse(
                        call: Call,
                        response: Response,
                    ) {
                        try {
                            callback?.onSuccess(response.use(::of))
                        } catch (e: Exception) {
                            callback?.onError(e)
                        } finally {
                            mine.setFinished()
                        }
                    }
                },
            )
            return mine
        }

        private fun of(r: PipePipeRequest) = request(r.url(), r.httpMethod(), r.headers(), r.dataToSend())

        private fun of(r: Response): PipePipeResponse {
            val bytes = r.body.bytes()
            return PipePipeResponse(r.code, r.message, r.headers.toMultimap(), bytes.decodeToString(), bytes, r.request.url.toString())
        }
    }
}

/** BravePipe's, which solves the puzzles here, with a JavaScript engine of its own. */
class BraveNet : Net {
    override val name = "con BravePipe"

    override fun find(video: String): String {
        Brave.init(Line)
        val info = BraveInfo.getInfo(BraveServices.YouTube, page(video))
        return best(info.name, info.audioStreams.filter { it.isUrl }.map { Offer(it.itag, it.content) })
    }

    private object Line : BraveLine() {
        override fun execute(request: BraveRequest): BraveResponse =
            line.newCall(request(request.url(), request.httpMethod(), request.headers(), request.dataToSend())).execute().use {
                BraveResponse(it.code, it.message, it.headers.toMultimap(), it.body.string(), it.request.url.toString())
            }
    }
}

private val line = OkHttpClient()

private const val BROWSER = "Mozilla/5.0 (Windows NT 10.0; Win64; x64; rv:140.0) Gecko/20100101 Firefox/140.0"

private fun page(video: String) = "https://www.youtube.com/watch?v=$video"

private fun request(
    url: String,
    method: String,
    headers: Map<String, List<String>>,
    data: ByteArray?,
): Request {
    val request = Request.Builder().url(url).method(method, data?.toRequestBody()).header("User-Agent", BROWSER)
    for ((name, values) in headers) {
        request.removeHeader(name)
        for (value in values) request.addHeader(name, value)
    }
    return request.build()
}

/** A file with the sound of the song: YouTube has several, known by a number. */
private class Offer(
    val itag: Int,
    val url: String,
) {
    /** What is not the song as it was recorded goes last: another voice on top, or compressed to be listened to quietly. */
    val strangeness: Int
        get() {
            val tags = Uri.parse(url).getQueryParameter("xtags").orEmpty()
            return (if ("acont=" in tags && "acont=original" !in tags) 2 else 0) + (if ("drc=1" in tags) 1 else 0)
        }
}

/** Opus first and AAC after, the best of each: the same as is asked of yt-dlp (`FORMAT` in pescador.py). */
private val KNOWN = linkedMapOf(774 to "webm", 251 to "webm", 250 to "webm", 249 to "webm", 141 to "m4a", 140 to "m4a", 139 to "m4a")

private fun best(
    title: String?,
    offers: List<Offer>,
): String {
    val order = KNOWN.keys.toList()
    val chosen =
        offers.filter { it.itag in KNOWN }.minWithOrNull(compareBy({ it.strangeness }, { order.indexOf(it.itag) }))
            ?: throw IOException("no sound among ${offers.map { it.itag }}")
    return JSONObject()
        .put("url", chosen.url)
        .put("ext", KNOWN[chosen.itag])
        .put("title", title)
        .put("headers", JSONObject().put("User-Agent", BROWSER))
        .toString()
}
