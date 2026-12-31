package app.hapi.companion.feature.share

import app.hapi.companion.feature.directorybrowser.RemoteDirectoryBrowserController
import app.hapi.companion.feature.directorybrowser.RemoteDirectoryPath
import app.hapi.data.api.HapiApi
import app.hapi.protocol.wire.Machine
import app.hapi.protocol.wire.MachineListDirectoryResponse
import app.hapi.protocol.wire.SendMessageRequest
import app.hapi.protocol.wire.Session
import app.hapi.protocol.wire.SessionSummary
import app.hapi.protocol.wire.SpawnSessionRequest
import java.util.concurrent.atomic.AtomicBoolean
import kotlin.coroutines.cancellation.CancellationException
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.async
import kotlinx.coroutines.awaitAll
import kotlinx.coroutines.coroutineScope
import kotlinx.coroutines.currentCoroutineContext
import kotlinx.coroutines.delay
import kotlinx.coroutines.ensureActive
import kotlinx.coroutines.flow.MutableStateFlow
import kotlinx.coroutines.flow.asStateFlow
import kotlinx.coroutines.flow.update
import kotlinx.coroutines.launch
import kotlinx.coroutines.sync.Semaphore
import kotlinx.coroutines.sync.withPermit
import kotlinx.coroutines.withTimeoutOrNull

interface ArticleGateway {
    suspend fun machines(): List<Machine>
    suspend fun sessions(): List<SessionSummary>
    suspend fun hasCodex(id: String): Boolean
    suspend fun browse(id: String, path: String, hidden: Boolean): MachineListDirectoryResponse
    suspend fun validDirectory(id: String, path: String, existingProject: Boolean): Boolean
    suspend fun spawn(id: String, request: SpawnSessionRequest): String
    suspend fun session(id: String): Session
    suspend fun received(id: String, localId: String): Boolean
    suspend fun send(id: String, request: SendMessageRequest)
}

class HubArticleGateway(private val api: HapiApi) : ArticleGateway {
    override suspend fun machines() = api.getMachines().machines
    override suspend fun sessions() = api.getSessions().sessions
    override suspend fun hasCodex(id: String) =
        api.getMachineAgentAvailability(id).agents.any { it.agent == "codex" && it.available }
    override suspend fun browse(id: String, path: String, hidden: Boolean) =
        api.listMachineDirectory(id, path, hidden)
    override suspend fun validDirectory(id: String, path: String, existingProject: Boolean): Boolean {
        val result = api.checkMachinePathsExist(id, listOf(path))
        return path !in result.outsideWorkspaceRoots.orEmpty() && result.exists[path] == existingProject
    }
    override suspend fun spawn(id: String, request: SpawnSessionRequest): String {
        val result = api.spawnSession(id, request)
        check(result.type == "success")
        return requireNotNull(result.sessionId?.takeIf { it.isNotBlank() })
    }
    override suspend fun session(id: String) = api.getSession(id).session
    override suspend fun received(id: String, localId: String) =
        api.getMessages(id, limit = 50).messages.any { it.localId == localId }
    override suspend fun send(id: String, request: SendMessageRequest) = api.sendMessage(id, request)
}

data class ArticleMachine(val machine: Machine, val busyCount: Int, val cpu: Int?) {
    val id get() = machine.id
    val label get() = machine.metadata?.displayName?.takeIf { it.isNotBlank() }
        ?: machine.metadata?.host?.takeIf { it.isNotBlank() } ?: id.take(8)
    val roots get() = RemoteDirectoryPath.browseRoots(machine)

    // A restricted workspace can be a real project. Never pick that project implicitly.
    fun scratch(batchId: String): String? {
        val home = machine.metadata?.homeDir?.takeIf { it.isNotBlank() } ?: return null
        if (!Regex("[a-zA-Z0-9-]+").matches(batchId)) return null
        val directory = RemoteDirectoryPath.join(RemoteDirectoryPath.join(home, ".hapix-articles"), batchId)
        return directory.takeIf { roots.any { root -> RemoteDirectoryPath.isWithinRoot(directory, root) } }
    }
}

enum class AnalysisError { Discovery, Unavailable, Spawn, Delivery }

data class AnalysisState(
    val loading: Boolean = false,
    val candidates: List<ArticleMachine> = emptyList(),
    val working: Boolean = false,
    val error: AnalysisError? = null,
) {
    fun automatic(batchId: String) = candidates.firstOrNull {
        it.machine.metadata?.platform == "linux" && it.scratch(batchId) != null
    }
}

private fun Machine.online() = active && runnerState?.status != "shutting-down" &&
    runnerState?.shutdownRequestedAt == null && metadata != null

/** One instance per share and hub. Discovery never sends content to candidate machines. */
class ShareAnalysis(
    private val hubUrl: String,
    private val api: ArticleGateway,
    private val inbox: ShareInbox,
    private val scope: CoroutineScope,
    directoryError: String,
    private val currentHub: () -> Boolean,
    private val now: () -> Long = System::currentTimeMillis,
) {
    private val mutable = MutableStateFlow(AnalysisState())
    val state = mutable.asStateFlow()
    val browser = RemoteDirectoryBrowserController(scope, api::browse, directoryError)
    private val pending = AtomicBoolean(false)

    fun refresh() {
        if (!pending.compareAndSet(false, true)) return
        mutable.value = AnalysisState(loading = true)
        scope.launch {
            try {
                val usable = discover()
                mutable.value = AnalysisState(candidates = usable)
            } catch (cancelled: CancellationException) {
                throw cancelled
            } catch (_: Exception) {
                mutable.value = AnalysisState(error = AnalysisError.Discovery)
            } finally {
                pending.set(false)
            }
        }
    }

    private suspend fun discover(): List<ArticleMachine> = coroutineScope {
        val sessions = async { api.sessions() }
        val machines = api.machines().filter { it.online() }
        val busy = sessions.await().filter { it.active && (it.thinking || it.backgroundTaskCount > 0) }
            .mapNotNull { it.metadata?.machineId }.groupingBy { it }.eachCount()
        val probes = Semaphore(4)
        machines.map { machine ->
            async {
                val available = try {
                    probes.withPermit { withTimeoutOrNull(5000) { api.hasCodex(machine.id) } == true }
                } catch (cancelled: CancellationException) {
                    throw cancelled
                } catch (_: Exception) {
                    false
                }
                if (!available) return@async null
                val cpu = machine.health?.takeIf { now() - it.collectedAt in 0..120_000 }
                    ?.cpuPercent?.takeIf { it in 0.0..100.0 }?.toInt()
                ArticleMachine(machine, busy[machine.id] ?: 0, cpu)
            }
        }.awaitAll().filterNotNull().sortedWith(
            compareBy<ArticleMachine>({ it.busyCount }, { it.cpu ?: 101 }, { it.id }),
        )
    }

    /** Only called by an explicit tap. Never route a retry to a replacement machine. */
    fun start(batch: PendingShare, machine: ArticleMachine?, project: String?, prompt: String) {
        if (state.value.working || !batch.canAsk || batch.target != null || !currentHub() || prompt.isBlank()) return
        if (batch.analysis?.hubUrl?.let { it != hubUrl } == true) return
        if (!pending.compareAndSet(false, true)) return
        mutable.update { it.copy(working = true, error = null) }
        scope.launch {
            var failure = AnalysisError.Unavailable
            try {
                fun checkShare() {
                    check(currentHub() && inbox.batches.value.singleOrNull()?.id == batch.id)
                }
                checkShare()
                check(inbox.batches.value.singleOrNull() == batch)
                val ticket = batch.analysis ?: run {
                    val selected = requireNotNull(machine)
                    check(selected in state.value.candidates)
                    val fresh = api.machines().single { it.id == selected.id && it.online() }
                    val checked = selected.copy(machine = fresh)
                    val path = project ?: requireNotNull(selected.scratch(batch.id))
                    if (project == null) check(checked.scratch(batch.id) == path)
                    else check(checked.roots.any { RemoteDirectoryPath.isWithinRoot(path, it) })
                    check(api.hasCodex(selected.id) && api.validDirectory(selected.id, path, project != null))
                    checkShare()
                    failure = AnalysisError.Spawn
                    val sessionId = api.spawn(selected.id, SpawnSessionRequest(
                        directory = path, agent = "codex", permissionMode = "read-only",
                        yolo = false, sessionType = "simple", startingMode = "remote",
                    ))
                    AnalysisTicket(hubUrl, sessionId, selected.id, selected.label, path, prompt)
                }
                inbox.recordAnalysis(batch, ticket)
                failure = AnalysisError.Delivery
                checkShare()
                if (batch.analysis == null || !api.received(ticket.sessionId, batch.id)) {
                    // The runner may still be attaching to the Hub's reserved row.
                    val ready = withTimeoutOrNull(12_000) {
                        var session = api.session(ticket.sessionId)
                        while (!session.active || session.permissionMode != "read-only") {
                            delay(500)
                            session = api.session(ticket.sessionId)
                        }
                        session
                    }
                    check(ready != null && ready.id == ticket.sessionId && ready.metadata?.machineId == ticket.machineId &&
                        ready.metadata?.flavor == "codex" && !ready.hasConversationContent && ready.lastUserMessageAt == null)
                    val actual = requireNotNull(ready.metadata?.path)
                    check(RemoteDirectoryPath.isWithinRoot(actual, ticket.directory) &&
                        RemoteDirectoryPath.isWithinRoot(ticket.directory, actual))
                    currentCoroutineContext().ensureActive()
                    checkShare()
                    api.send(ticket.sessionId, SendMessageRequest(
                        text = ticket.prompt + "\n\n" + batch.text, localId = batch.id, deliveryMode = "queue",
                    ))
                }
                checkShare()
                inbox.setTarget(batch.id, ShareTarget(hubUrl, ticket.sessionId))
            } catch (cancelled: CancellationException) {
                throw cancelled
            } catch (_: Exception) {
                mutable.update { it.copy(working = false, error = failure) }
            } finally {
                pending.set(false)
            }
        }
    }
}
