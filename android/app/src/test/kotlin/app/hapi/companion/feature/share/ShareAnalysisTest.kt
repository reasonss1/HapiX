@file:OptIn(kotlinx.coroutines.ExperimentalCoroutinesApi::class)

package app.hapi.companion.feature.share

import app.hapi.protocol.wire.Machine
import app.hapi.protocol.wire.MachineHealth
import app.hapi.protocol.wire.MachineListDirectoryResponse
import app.hapi.protocol.wire.MachineMetadata
import app.hapi.protocol.wire.RunnerState
import app.hapi.protocol.wire.SendMessageRequest
import app.hapi.protocol.wire.Session
import app.hapi.protocol.wire.SessionMetadata
import app.hapi.protocol.wire.SessionSummary
import app.hapi.protocol.wire.SessionSummaryMetadata
import app.hapi.protocol.wire.SpawnSessionRequest
import java.io.File
import kotlin.test.Test
import kotlin.test.assertEquals
import kotlin.test.assertFalse
import kotlin.test.assertNull
import kotlin.test.assertTrue
import kotlinx.coroutines.CompletableDeferred
import kotlinx.coroutines.test.StandardTestDispatcher
import kotlinx.coroutines.test.TestScope
import kotlinx.coroutines.test.runTest
import org.junit.Rule
import org.junit.rules.TemporaryFolder

private const val HUB = "https://hub.example"
private const val CLOCK = 1_000_000L
private fun host(
    name: String,
    platform: String = "linux",
    cpu: Double = 5.0,
    roots: List<String>? = null,
) = Machine(name, "test", 0, 0, 0, true, 0,
    MachineMetadata(name, platform, "1", homeDir = "/home/test", workspaceRoots = roots),
    0, RunnerState("running"), 0, MachineHealth(CLOCK, cpuPercent = cpu))

private class ArticleFake : ArticleGateway {
    var hosts = listOf(host("server"))
    var tasks = emptyList<SessionSummary>()
    var disabled = emptySet<String>()
    var probes = mutableListOf<String>()
    var valid = true
    var failCreate = false
    var offline = false
    var failPost = false
    var acknowledged = false
    var mode = "read-only"
    var wrongDevice = false
    var busy = false
    var gate: CompletableDeferred<Unit>? = null
    val creations = mutableListOf<Pair<String, SpawnSessionRequest>>()
    val messages = mutableListOf<Pair<String, SendMessageRequest>>()
    val checks = mutableListOf<Pair<String, String>>()
    var project: Boolean? = null

    override suspend fun machines(): List<Machine> {
        if (offline) error("offline")
        return hosts
    }
    override suspend fun sessions() = tasks
    override suspend fun hasCodex(id: String): Boolean {
        probes.add(id)
        if (id == "broken") error("runner missing")
        return id !in disabled
    }
    override suspend fun browse(id: String, path: String, hidden: Boolean) = MachineListDirectoryResponse(true)
    override suspend fun validDirectory(id: String, path: String, existingProject: Boolean): Boolean {
        project = existingProject
        return valid
    }
    override suspend fun spawn(id: String, request: SpawnSessionRequest): String {
        creations.add(id to request)
        gate?.await()
        if (failCreate) error("no reply")
        return "created"
    }
    override suspend fun session(id: String) = Session(
        id = id, namespace = "test", seq = 0, createdAt = 1, updatedAt = 2, active = true,
        metadata = SessionMetadata(creations.single().second.directory, "server",
            machineId = if (wrongDevice) "wrong" else creations.single().first, flavor = "codex"),
        metadataVersion = 1, agentStateVersion = 1, thinking = false, thinkingAt = 0,
        permissionMode = mode, hasConversationContent = busy,
    )
    override suspend fun received(id: String, localId: String): Boolean {
        checks.add(id to localId)
        return acknowledged
    }
    override suspend fun send(id: String, request: SendMessageRequest) {
        messages.add(id to request)
        if (failPost) error("acknowledgment lost")
    }
}

private class ArticleCase(val scope: TestScope, root: File) {
    val api = ArticleFake()
    var current = true
    private val reader = object : ShareFileReader {
        override fun details(uri: String, mimeTypeHint: String?) = error("must not read files")
        override fun open(uri: String) = error("must not open files")
    }
    fun inbox(dir: File) = ShareInbox(dir, reader, scope.backgroundScope, StandardTestDispatcher(scope.testScheduler))
    val inbox = inbox(root)
    fun controller(storage: ShareInbox = inbox, hub: String = HUB) =
        ShareAnalysis(hub, api, storage, scope.backgroundScope, "error", { current }, { CLOCK })
    val analysis = controller()
    val batch get() = inbox.batches.value.single()
    val auto get() = analysis.state.value.automatic(batch.id)
    val text = "Article\nhttps://example.org/article?q=1\n" + "全文".repeat(900)
    suspend fun load() {
        inbox.receive(SharedInput(text, emptyList()))
        analysis.refresh()
        scope.testScheduler.runCurrent()
    }
    fun start() {
        analysis.start(batch, auto, null, "Check facts")
        scope.testScheduler.runCurrent()
    }
}

class ShareAnalysisTest {
    @get:Rule val tmp = TemporaryFolder()

    @Test fun ranksQuietLinuxRunnersAndSkipsStaleHealthWithoutSending() = runTest {
        with(ArticleCase(this, tmp.newFolder())) {
            api.hosts = listOf(
                host("coding", cpu = 0.0), host("offline").copy(active = false),
                host("disabled"), host("broken"), host("windows", "win32", 0.0),
                host("stale").copy(health = MachineHealth(100, cpuPercent = 0.0)),
                host("shutdown").copy(runnerState = RunnerState("shutting-down")),
                host("high", cpu = 87.0), host("quiet", cpu = 12.0),
            )
            api.tasks = listOf(SessionSummary("old", true, thinking = true,
                metadata = SessionSummaryMetadata(path = "/some-project", machineId = "coding")))
            api.disabled = setOf("disabled")
            load()
            assertEquals("quiet", auto?.id)
            assertEquals(listOf("windows", "quiet", "high", "stale", "coding"),
                analysis.state.value.candidates.map { it.id })
            assertFalse("offline" in api.probes || "shutdown" in api.probes)
            assertTrue(api.creations.isEmpty() && api.messages.isEmpty())
        }
    }

    @Test fun confirmationCreatesOneReadOnlyTopicAndSendsFullTextWithoutImportingDraft() = runTest {
        with(ArticleCase(this, tmp.newFolder())) {
            load()
            api.gate = CompletableDeferred()
            start()
            start()
            assertEquals(1, api.creations.size)
            api.gate!!.complete(Unit)
            testScheduler.runCurrent()
            val (id, request) = api.creations.single()
            assertEquals("server", id)
            assertEquals("/home/test/.hapix-articles/" + batch.id, request.directory)
            assertEquals(false, api.project)
            assertEquals("codex", request.agent)
            assertEquals("read-only", request.permissionMode)
            assertEquals(false, request.yolo)
            assertEquals("simple", request.sessionType)
            assertEquals("created" to SendMessageRequest("Check facts\n\n$text", batch.id, deliveryMode = "queue"),
                api.messages.single())
            assertEquals(ShareTarget(HUB, "created"), batch.target)
            assertEquals("created", batch.analysis?.sessionId)
            start()
            assertEquals(1, api.messages.size)
        }
    }

    @Test fun explicitProjectUsesOnlyThatDeviceAndNeverGuessesARestrictedDirectory() = runTest {
        with(ArticleCase(this, tmp.newFolder())) {
            api.hosts = listOf(host("project", roots = listOf("/workspace")), host("other", "win32"))
            load()
            assertNull(auto)
            val selected = analysis.state.value.candidates.single { it.id == "project" }
            analysis.start(batch, selected, "/outside", "Try")
            testScheduler.runCurrent()
            assertTrue(api.creations.isEmpty())
            analysis.start(batch, selected, "/workspace/tool", "Try")
            testScheduler.runCurrent()
            assertEquals("project", api.creations.single().first)
            assertEquals("/workspace/tool", api.creations.single().second.directory)
            assertEquals(true, api.project)
            assertEquals(1, api.messages.size)
        }
    }

    @Test fun offlineOrUnavailableAtConfirmationNeverFallsBackToAnotherDevice() = runTest {
        with(ArticleCase(this, tmp.newFolder())) {
            api.hosts = listOf(host("a"), host("b"))
            load()
            api.hosts = listOf(host("b"))
            start()
            assertEquals(AnalysisError.Unavailable, analysis.state.value.error)
            api.hosts = listOf(host("a"), host("b"))
            api.disabled = setOf("a")
            start()
            api.disabled = emptySet()
            api.valid = false
            start()
            assertTrue(api.creations.isEmpty() && api.messages.isEmpty())
            assertNull(batch.target)
        }
    }

    @Test fun lostAcknowledgmentRestoresTicketAndChecksOriginalMessageWithoutResending() = runTest {
        val root = tmp.newFolder()
        with(ArticleCase(this, root)) {
            load()
            api.failPost = true
            start()
            assertEquals(AnalysisError.Delivery, analysis.state.value.error)
            assertNull(batch.target)
            val restored = inbox(root)
            restored.load()
            val saved = restored.batches.value.single()
            assertEquals("Check facts", saved.analysis?.prompt)
            api.acknowledged = true
            val foreign = controller(restored, "https://other.example")
            foreign.start(saved, null, null, "different")
            testScheduler.runCurrent()
            assertTrue(api.checks.isEmpty())
            controller(restored).start(saved, null, null, "different")
            testScheduler.runCurrent()
            assertEquals("created" to saved.id, api.checks.single())
            assertEquals(1, api.messages.size)
            assertEquals(1, api.creations.size)
            assertEquals(ShareTarget(HUB, "created"), restored.batches.value.single().target)
        }
    }

    @Test fun failedDeliveryRetriesWithSamePromptLocalIdAndSession() = runTest {
        with(ArticleCase(this, tmp.newFolder())) {
            load()
            api.failPost = true
            start()
            api.failPost = false
            analysis.start(batch, null, "/unrelated", "changed")
            testScheduler.runCurrent()
            assertEquals(1, api.creations.size)
            assertEquals(2, api.messages.size)
            assertEquals(api.messages.first(), api.messages.last())
        }
    }

    @Test fun hubSwitchDuringCreationStopsDelivery() = runTest {
        with(ArticleCase(this, tmp.newFolder())) {
            load()
            api.gate = CompletableDeferred()
            start()
            current = false
            api.gate!!.complete(Unit)
            testScheduler.runCurrent()
            assertTrue(api.messages.isEmpty())
            assertNull(batch.target)
        }
    }

    @Test fun replacedShareCannotPostToSpawnedSession() = runTest {
        with(ArticleCase(this, tmp.newFolder())) {
            load()
            api.gate = CompletableDeferred()
            start()
            val id = inbox.receive(SharedInput("second", emptyList()))
            inbox.keepOnly(id)
            api.gate!!.complete(Unit)
            testScheduler.runCurrent()
            assertTrue(api.messages.isEmpty())
            assertNull(batch.analysis)
        }
    }

    @Test fun unconfirmedSpawnPreservesTextAndNeverPosts() = runTest {
        with(ArticleCase(this, tmp.newFolder())) {
            load()
            api.failCreate = true
            start()
            assertEquals(AnalysisError.Spawn, analysis.state.value.error)
            assertEquals(text, batch.text)
            assertNull(batch.analysis)
            assertTrue(api.messages.isEmpty())
        }
    }

    @Test fun rejectsWrongMachineExistingContentAndUnconfirmedPermissions() = runTest {
        with(ArticleCase(this, tmp.newFolder())) {
            load()
            api.wrongDevice = true
            start()
            api.wrongDevice = false
            api.busy = true
            start()
            api.busy = false
            api.mode = "yolo"
            start()
            testScheduler.advanceTimeBy(13_000)
            testScheduler.runCurrent()
            assertTrue(api.messages.isEmpty())
            assertEquals(AnalysisError.Delivery, analysis.state.value.error)
            assertEquals(1, api.creations.size)
        }
    }

    @Test fun offlineDiscoveryAndFileSharesNeverSpawnOrSend() = runTest {
        with(ArticleCase(this, tmp.newFolder())) {
            api.offline = true
            load()
            assertEquals(AnalysisError.Discovery, analysis.state.value.error)
            api.offline = false
            analysis.refresh()
            testScheduler.runCurrent()
            analysis.start(batch.copy(files = listOf(SharedFile("x", "file", "caption"))), auto, null, "text")
            testScheduler.runCurrent()
            assertTrue(api.creations.isEmpty() && api.messages.isEmpty())
        }
    }
}
