package app.hapi.companion.feature.updates

import java.security.MessageDigest
import kotlin.test.assertEquals
import kotlin.test.assertFailsWith
import kotlin.test.assertFalse
import kotlin.test.assertTrue
import kotlinx.coroutines.runBlocking
import kotlinx.serialization.encodeToString
import kotlinx.serialization.json.Json
import okhttp3.OkHttpClient
import okhttp3.mockwebserver.MockResponse
import okhttp3.mockwebserver.MockWebServer
import org.junit.After
import org.junit.Rule
import org.junit.Test
import org.junit.rules.TemporaryFolder

class PreviewFeedTest {
    @get:Rule val folder = TemporaryFolder()
    private val server = MockWebServer()
    private val client = OkHttpClient.Builder().addInterceptor { chain ->
        chain.proceed(chain.request().newBuilder().header("Authorization", "Bearer fixture").build())
    }.build()
    private val feed = PreviewFeed(server.url("/"), client)
    private val bytes = "example-apk"
    private val digest = MessageDigest.getInstance("SHA-256").digest(bytes.toByteArray()).joinToString("") { "%02x".format(it) }
    private val release = PreviewRelease(PREVIEW_APP, 4, "0.37.31-preview", digest, bytes.length.toLong(), "New")
    private val installed = ApkIdentity(PREVIEW_APP, 3, "0.37.30-preview", setOf("a"), false)
    private val candidate = installed.copy(code = 4, name = release.versionName)

    @After fun close() {
        server.shutdown()
        client.connectionPool.evictAll()
        client.dispatcher.executorService.shutdownNow()
    }

    @Test fun onlySameSignerNewerMatchingPackagesCanProceed() {
        assertTrue(release.accepts(installed, candidate))
        for (bad in listOf(
            candidate.copy(packageName = "wrong"), candidate.copy(code = 2),
            candidate.copy(code = 5), candidate.copy(name = "mismatch"),
            candidate.copy(signers = setOf("b")), candidate.copy(signers = setOf("a", "b")),
            candidate.copy(debuggable = true),
        )) assertFalse(release.accepts(installed, bad))
        assertFalse(release.accepts(candidate, candidate))
        assertFalse(release.accepts(installed.copy(code = 5), candidate))
        assertFalse(release.accepts(installed.copy(signers = emptySet()), candidate.copy(signers = emptySet())))
    }

    @Test fun cacheOnlyReturnsMatchingBytesAndNeverTrustsTheFilename() {
        val file = java.io.File(folder.root, digest + ".apk")
        assertEquals(null, release.cachedPackage(folder.root))
        file.writeText(bytes)
        assertEquals(file, release.cachedPackage(folder.root))
        assertEquals(null, release.copy(sha256 = "f".repeat(64)).cachedPackage(folder.root))
        assertTrue(file.exists())
        for (bad in listOf("X" + bytes.drop(1), bytes.drop(1), bytes + "!")) {
            file.writeText(bad)
            assertEquals(null, release.cachedPackage(folder.root))
            assertFalse(file.exists())
        }
        assertFailsWith<IllegalArgumentException> { release.copy(sha256 = "../outside").cachedPackage(folder.root) }
        assertEquals(0, server.requestCount)
    }

    @Test fun suppressRepeatedChecksAndHonorLaterForOneDay() {
        val hour = 3600000L
        val now = 100 * hour
        assertTrue(checkDue(now, 0, 0))
        assertFalse(checkDue(now, now - hour, 0))
        assertTrue(checkDue(now, now - 6 * hour, 0))
        assertFalse(checkDue(now, now - 12 * hour, now - 23 * hour))
        assertTrue(checkDue(now, now - 24 * hour, now - 24 * hour))
        assertTrue(checkDue(now, now + hour, now + hour))
    }

    @Test fun onlyManifestBeforeConsentThenAuthenticatedPackageAndProgress() = runBlocking<Unit> {
        server.enqueue(MockResponse().setBody(Json.encodeToString(release)))
        assertEquals(release, feed.check())
        assertEquals(1, server.requestCount)
        val check = server.takeRequest()
        assertEquals(PREVIEW_PATH, check.path)
        assertEquals("Bearer fixture", check.getHeader("Authorization"))
        assertEquals(0, check.bodySize)
        server.enqueue(MockResponse().setChunkedBody(bytes, 2))
        val progress = mutableListOf<Int>()
        val file = feed.download(release, folder.root) { progress.add(it) }
        assertEquals(bytes, file.readText())
        assertEquals(100, progress.last())
        assertEquals(digest + ".apk", file.name)
        val request = server.takeRequest()
        assertEquals("Bearer fixture", request.getHeader("Authorization"))
        assertEquals(PREVIEW_PATH + "/" + digest, request.path)
    }

    @Test fun unsupportedHubIsDistinctFromNoNewVersion() = runBlocking<Unit> {
        for (status in listOf(403, 404)) {
            server.enqueue(MockResponse().setResponseCode(status))
            assertFailsWith<FeedUnavailable> { feed.check() }
        }
        server.enqueue(MockResponse().setResponseCode(204))
        assertEquals(null, feed.check())
    }

    @Test fun redirectsFailWithoutFollowingAnyLocation() = runBlocking<Unit> {
        repeat(2) {
            server.enqueue(MockResponse().setResponseCode(302).setHeader("Location", server.url("/outside")))
        }
        assertFailsWith<java.io.IOException> { feed.check() }
        assertFailsWith<IllegalArgumentException> { feed.download(release, folder.root) {} }
        assertEquals(2, server.requestCount)
        assertTrue(folder.root.listFiles().orEmpty().isEmpty())
    }

    @Test fun invalidMetadataCannotSelectAPackageOrUrl() = runBlocking<Unit> {
        for (invalid in listOf(
            release.copy(versionCode = 0), release.copy(versionName = "0.1"), release.copy(bytes = 0),
            release.copy(sha256 = "../other"), release.copy(bytes = 650000000),
            release.copy(notes = "a".repeat(1201)), release.copy(packageName = "unknown"),
        )) assertFailsWith<IllegalArgumentException> { invalid.validate() }
        server.enqueue(MockResponse().setBody(Json.encodeToString(release).dropLast(1) + ",\"url\":\"https://example.invalid\"}"))
        assertFailsWith<IllegalArgumentException> { feed.check() }
        server.enqueue(MockResponse().setBody("x".repeat(20_000)))
        assertFailsWith<IllegalArgumentException> { feed.check() }
    }

    @Test fun corruptShortOrOversizedFilesAreRemoved() = runBlocking<Unit> {
        for (bad in listOf("X" + bytes.drop(1), bytes.drop(1), bytes + "!")) {
            server.enqueue(MockResponse().setChunkedBody(bad, 2))
            assertFailsWith<IllegalArgumentException> { feed.download(release, folder.root) {} }
            assertTrue(folder.root.listFiles().orEmpty().isEmpty())
        }
    }
}
