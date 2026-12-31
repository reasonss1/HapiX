package app.hapi.companion.feature.updates

import java.io.File
import java.io.IOException
import java.security.MessageDigest
import java.util.concurrent.TimeUnit
import kotlin.coroutines.resume
import kotlin.coroutines.resumeWithException
import kotlinx.coroutines.suspendCancellableCoroutine
import kotlinx.serialization.Serializable
import kotlinx.serialization.json.Json
import okhttp3.Call
import okhttp3.Callback
import okhttp3.HttpUrl
import okhttp3.OkHttpClient
import okhttp3.Request
import okhttp3.Response

internal const val PREVIEW_APP = "run.hapi.companion.hapix.preview"
internal const val PREVIEW_PATH = "/api/android-updates/preview"
private const val MAX_APK = 64L * 1024 * 1024

@Serializable
internal data class PreviewRelease(
    val packageName: String,
    val versionCode: Int,
    val versionName: String,
    val sha256: String,
    val bytes: Long,
    val notes: String,
) {
    fun validate() {
        require(packageName == PREVIEW_APP && versionCode > 0)
        require(versionName.matches(Regex("[0-9]{1,6}\\.[0-9]{1,6}\\.[0-9]{1,6}-preview")))
        require(sha256.matches(Regex("[a-f0-9]{64}")) && bytes in 1..MAX_APK)
        require(notes.length <= 1200)
    }

    fun accepts(installed: ApkIdentity, candidate: ApkIdentity): Boolean =
        installed.packageName == PREVIEW_APP && candidate.packageName == installed.packageName &&
            versionCode.toLong() == candidate.code && candidate.code > installed.code &&
            versionName == candidate.name && !candidate.debuggable &&
            installed.signers.isNotEmpty() && installed.signers == candidate.signers
}

internal data class ApkIdentity(
    val packageName: String,
    val code: Long,
    val name: String?,
    val signers: Set<String>,
    val debuggable: Boolean,
)

internal fun checkDue(now: Long, last: Long, later: Long): Boolean {
    fun elapsed(timestamp: Long, hours: Int) =
        timestamp <= 0 || timestamp > now || now - timestamp >= hours * 3_600_000L
    return elapsed(last, 6) && elapsed(later, 24)
}

internal class FeedUnavailable : IOException()

/** Only reuse the exact release from the current authenticated manifest.
 * The caller also checks Android package identity and signing certificates. */
internal fun PreviewRelease.cachedPackage(directory: File): File? {
    validate()
    val apk = File(directory, "$sha256.apk")
    if (!apk.isFile) return null
    if (apk.length() == bytes) {
        val digest = MessageDigest.getInstance("SHA-256")
        apk.inputStream().buffered().use { input ->
            val buffer = ByteArray(65536)
            var total = 0L
            while (total <= bytes) {
                val count = input.read(buffer)
                if (count < 0) break
                total += count
                digest.update(buffer, 0, count)
            }
            if (total == bytes && digest.digest().joinToString("") { "%02x".format(it) } == sha256) return apk
        }
    }
    apk.delete()
    return null
}

// Both requests are relative to the selected authenticated Hub. A manifest
// cannot provide a URL, choose a file name, or redirect the authenticated client.
internal class PreviewFeed(origin: HttpUrl, client: OkHttpClient) {
    private val url = origin.newBuilder().encodedPath(PREVIEW_PATH).query(null).fragment(null).build()
    private val http = client.newBuilder().cache(null)
        .followRedirects(false).followSslRedirects(false).build()

    suspend fun check(): PreviewRelease? = get(url, 15) { response ->
        when (response.code) {
            204 -> null
            403, 404 -> throw FeedUnavailable()
            200 -> {
                val source = requireNotNull(response.body).source()
                require(!source.request(16_385))
                Json.decodeFromString<PreviewRelease>(source.readUtf8()).also { it.validate() }
            }
            else -> throw IOException()
        }
    }

    suspend fun download(release: PreviewRelease, directory: File, progress: (Int) -> Unit): File {
        release.validate()
        return get(url.newBuilder().addPathSegment(release.sha256).build(), 300) { response ->
            require(response.code == 200)
            val size = requireNotNull(response.body).contentLength()
            require(size < 0 || size == release.bytes)
            check(directory.isDirectory || directory.mkdirs())
            val partial = File.createTempFile("download-", ".part", directory)
            try {
                val digest = MessageDigest.getInstance("SHA-256")
                var total = 0L
                var last = -1
                partial.outputStream().use { output ->
                    val stream = requireNotNull(response.body).byteStream()
                    val buffer = ByteArray(65536)
                    while (true) {
                        val n = stream.read(buffer)
                        if (n == -1) break
                        total += n
                        require(total <= release.bytes)
                        output.write(buffer, 0, n)
                        digest.update(buffer, 0, n)
                        val percent = (total * 100 / release.bytes).toInt()
                        if (percent != last) progress(percent)
                        last = percent
                    }
                }
                require(total == release.bytes && digest.digest().joinToString("") { "%02x".format(it) } == release.sha256)
                val verified = File(directory, release.sha256 + ".apk")
                check(partial.renameTo(verified))
                verified
            } finally {
                partial.delete()
            }
        }
    }

    private suspend fun <T> get(target: HttpUrl, timeout: Long, read: (Response) -> T): T =
        suspendCancellableCoroutine { continuation ->
            val call = http.newCall(Request.Builder().url(target).header("Cache-Control", "no-store").build())
            call.timeout().timeout(timeout, TimeUnit.SECONDS)
            continuation.invokeOnCancellation { call.cancel() }
            call.enqueue(object : Callback {
                override fun onFailure(call: Call, e: IOException) = continuation.resumeWithException(e)
                override fun onResponse(call: Call, response: Response) {
                    try {
                        val value = response.use(read)
                        continuation.resume(value)
                    } catch (e: Exception) {
                        continuation.resumeWithException(e)
                    }
                }
            })
        }
}
