package app.hapi.companion.feature.share

import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.setValue
import androidx.compose.ui.test.assertIsDisplayed
import androidx.compose.ui.test.assertIsEnabled
import androidx.compose.ui.test.assertIsNotEnabled
import androidx.compose.ui.test.hasTestTag
import androidx.compose.ui.test.junit4.createComposeRule
import androidx.compose.ui.test.onNodeWithTag
import androidx.compose.ui.test.onNodeWithText
import androidx.compose.ui.test.performClick
import androidx.compose.ui.test.performScrollToNode
import androidx.compose.ui.test.performTextInput
import androidx.test.platform.app.InstrumentationRegistry
import app.hapi.companion.R
import app.hapi.companion.feature.sessions.SessionListViewModel
import app.hapi.companion.feature.sessions.InMemorySessionListOrderStore
import app.hapi.companion.ui.theme.HapiTheme
import app.hapi.data.sse.SseSubscriptionKey
import app.hapi.data.store.LastSeenStore
import app.hapi.data.store.MachineListStore
import app.hapi.data.store.SessionListStore
import app.hapi.protocol.wire.Machine
import app.hapi.protocol.wire.MachineMetadata
import app.hapi.protocol.wire.MachineListDirectoryResponse
import app.hapi.protocol.wire.SpawnSessionRequest
import app.hapi.protocol.wire.SendMessageRequest
import app.hapi.protocol.wire.ReopenSessionResponse
import app.hapi.protocol.wire.SessionSummary
import app.hapi.protocol.wire.SessionSummaryMetadata
import app.hapi.protocol.wire.SyncEvent
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.SupervisorJob
import kotlinx.coroutines.cancel
import kotlinx.coroutines.flow.MutableStateFlow
import org.junit.After
import org.junit.Assert.assertEquals
import org.junit.Rule
import org.junit.Test
import org.junit.rules.TemporaryFolder

private class PickerSessions : SessionListStore {
    override val sessions = MutableStateFlow(listOf(
        SessionSummary("active", true, hasConversationContent = true,
            metadata = SessionSummaryMetadata(name = "Active target", path = "/repo/active")),
        SessionSummary("stopped", false, hasConversationContent = true,
            metadata = SessionSummaryMetadata(name = "Stopped target", path = "/repo/stopped")),
    ))
    override suspend fun refresh() {}
    override fun scheduleRefresh() {}
    override suspend fun fullResync() {}
    override fun applySessionEvent(scope: SseSubscriptionKey, event: SyncEvent) {}
    override suspend fun setPinMode(sessionId: String, mode: String): Unit = error("not a picker action")
    override suspend fun archiveSession(sessionId: String): Unit = error("not a picker action")
    override suspend fun renameSession(sessionId: String, name: String): Unit = error("not a picker action")
    override suspend fun deleteSession(sessionId: String): Unit = error("not a picker action")
    override suspend fun reopenSession(sessionId: String): ReopenSessionResponse = error("use the gateway")
    override suspend fun updateSessionSummary(sessionId: String, text: String): Unit = error("not a picker action")
    override suspend fun suggestSessionTitle(sessionId: String): String = error("not a picker action")
    override suspend fun titleSuggestionAvailable(): Boolean = false
}

private class PickerMachines : MachineListStore {
    override val machines = MutableStateFlow<List<Machine>>(emptyList())
    override suspend fun refresh() {}
    override fun scheduleRefresh() {}
    override fun applyMachineEvent(event: SyncEvent.MachineUpdated) {}
}

class SharePickerTest {
    @get:Rule val compose = createComposeRule()
    private val scope = CoroutineScope(SupervisorJob() + Dispatchers.Default)
    private val context = InstrumentationRegistry.getInstrumentation().targetContext
    private var reopens = 0
    private var switched: String? = null
    private val controller = ShareTargetController(object : ShareSessionGateway {
        override suspend fun isActive(sessionId: String) = sessionId == "active"
        override suspend fun reopen(sessionId: String): String { reopens++; return "replacement" }
    }, scope)
    private val sessions = SessionListViewModel(PickerSessions(), PickerMachines(), LastSeenStore(scope), scope,
        orderStore = InMemorySessionListOrderStore.forSharePicker())
    private var batch by mutableStateOf(PendingShare("batch", 1, "shared caption", emptyList()))

    @get:Rule val tmp = TemporaryFolder()
    private val analysis by lazy {
        val inbox = ShareInbox(tmp.newFolder(), object : ShareFileReader {
            override fun details(uri: String, mimeTypeHint: String?) = error("unexpected file")
            override fun open(uri: String) = error("unexpected file")
        }, scope)
        val api = object : ArticleGateway {
            override suspend fun machines() = listOf(Machine(
                "runner", "test", 0, 0, 0, true, 0,
                MachineMetadata("host", "linux", "1", homeDir = "/home/test"), 0, null, 0,
            ))
            override suspend fun sessions() = emptyList<SessionSummary>()
            override suspend fun hasCodex(id: String) = true
            override suspend fun browse(id: String, path: String, hidden: Boolean) = MachineListDirectoryResponse(true)
            override suspend fun validDirectory(id: String, path: String, existingProject: Boolean) = true
            override suspend fun spawn(id: String, request: SpawnSessionRequest) = error("unexpected spawn")
            override suspend fun session(id: String) = error("unexpected session")
            override suspend fun received(id: String, localId: String) = error("unexpected retry")
            override suspend fun send(id: String, request: SendMessageRequest) = error("unexpected send")
        }
        ShareAnalysis("https://first.example", api, inbox, scope, "error", { true })
    }

    private fun mount() {
        compose.setContent {
            HapiTheme {
                ShareScreen(batch, "https://first.example", listOf("https://first.example", "https://second.example"),
                    sessions, controller, onSwitchHub = { switched = it }, onRetryFile = {},
                    onRemoveFile = { id -> batch = batch.copy(files = batch.files.filterNot { it.id == id }) }, onCancel = {},
                    analysis = analysis)
            }
        }
        if (!batch.canAsk) compose.waitUntil(45_000) { sessions.uiState.value.rows.size == 2 }
    }

    @After fun cleanup() { scope.cancel() }

    private fun existing() {
        compose.onNodeWithTag("share-picker").performScrollToNode(hasTestTag("share-existing"))
        compose.onNodeWithTag("share-existing").performClick()
        compose.waitUntil(45_000) { sessions.uiState.value.rows.size == 2 }
    }

    @Test fun textStartsOnOneNewTopicWithoutSearchingOldConversations() {
        mount()
        compose.waitUntil(45_000) { analysis.state.value.candidates.isNotEmpty() }
        compose.onNodeWithTag("share-search").assertDoesNotExist()
        compose.onNodeWithText(context.getString(R.string.article_summary_hint)).assertIsDisplayed()
        compose.onNodeWithTag("article-start").assertIsEnabled()
        compose.onNodeWithTag("article-change").performClick()
        compose.onNodeWithTag("share-picker").performScrollToNode(hasTestTag("article-machine-runner"))
        compose.onNodeWithTag("article-machine-runner").performClick()
        compose.onNodeWithTag("share-picker").performScrollToNode(hasTestTag("article-project"))
        compose.onNodeWithTag("article-project").assertIsEnabled()
        assertEquals(null, controller.state.value.resolvedSessionId)
    }

    private fun selectSession(id: String) {
        val tag = "share-session-$id"
        compose.onNodeWithTag("share-picker").performScrollToNode(hasTestTag(tag))
        compose.onNodeWithTag(tag).performClick()
    }

    @Test fun onlyTheLastQuestionIsCarriedIntoTheChosenSession() {
        mount()
        existing()
        compose.onNodeWithText(context.getString(R.string.share_question_hint)).assertIsDisplayed()
        compose.onNodeWithText(context.getString(R.string.share_verify)).performClick()
        compose.onNodeWithText(context.getString(R.string.share_verify_prompt)).assertIsDisplayed()
        compose.onNodeWithText(context.getString(R.string.share_apply)).performClick()
        compose.onNodeWithText(context.getString(R.string.share_verify_prompt)).assertDoesNotExist()
        val prompt = context.getString(R.string.share_apply_prompt)
        compose.onNodeWithText(prompt).assertIsDisplayed()
        assertEquals(null, controller.state.value.resolvedSessionId)
        selectSession("active")
        compose.waitUntil(45_000) { controller.state.value.resolvedSessionId != null }
        assertEquals(prompt, controller.state.value.resolvedQuestion)
    }

    @Test fun tappingTheSameQuestionTwiceKeepsTheOriginalShare() {
        mount()
        existing()
        repeat(2) { compose.onNodeWithText(context.getString(R.string.share_verify)).performClick() }
        compose.onNodeWithText(context.getString(R.string.share_question_hint)).assertIsDisplayed()
        selectSession("active")
        compose.waitUntil(45_000) { controller.state.value.resolvedSessionId != null }
        assertEquals(null, controller.state.value.resolvedQuestion)
    }

    @Test fun stoppedTargetNeedsExplicitConfirmationAndUsesTheReturnedId() {
        mount()
        existing()
        compose.onNodeWithText(context.getString(R.string.share_verify)).performClick()
        selectSession("stopped")
        compose.waitUntil(45_000) { controller.state.value.confirmSessionId != null }
        compose.onNodeWithText(context.getString(R.string.share_restore_message)).assertIsDisplayed()
        assertEquals(0, reopens)
        compose.onNodeWithText(context.getString(R.string.share_restore_confirm)).performClick()
        compose.waitUntil(45_000) { controller.state.value.resolvedSessionId != null }
        assertEquals("replacement", controller.state.value.resolvedSessionId)
        assertEquals(context.getString(R.string.share_verify_prompt), controller.state.value.resolvedQuestion)
        assertEquals(1, reopens)
    }

    @Test fun failedFileBlocksSelectionUntilTheUserRemovesIt() {
        batch = batch.copy(files = listOf(SharedFile("file", "content://source", "bad.pdf", status = SharedFileStatus.Unreadable)))
        mount()
        compose.onNodeWithText(context.getString(R.string.share_verify)).assertDoesNotExist()
        compose.onNodeWithTag("share-session-active").assertIsNotEnabled()
        compose.onNodeWithText(context.getString(R.string.share_remove)).performClick()
        existing()
        selectSession("active")
        compose.waitUntil(45_000) { controller.state.value.resolvedSessionId != null }
        assertEquals("active", controller.state.value.resolvedSessionId)
        assertEquals(0, reopens)
    }

    @Test fun pickerOffersPairedHubsAndExistingSessionSearch() {
        mount()
        compose.onNodeWithTag("share-hub").performClick()
        compose.onNodeWithText("second.example").performClick()
        compose.runOnIdle { assertEquals("https://second.example", switched) }
        existing()
        compose.onNodeWithTag("share-picker").performScrollToNode(hasTestTag("share-search"))
        compose.onNodeWithTag("share-search").performTextInput("Stopped")
        compose.waitUntil(45_000) { sessions.uiState.value.rows.size == 1 }
        compose.onNodeWithTag("share-picker").performScrollToNode(hasTestTag("share-session-stopped"))
        compose.onNodeWithTag("share-session-stopped").assertIsDisplayed()
        assertEquals("stopped", sessions.uiState.value.rows.single().id)
    }
}
