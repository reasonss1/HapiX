package app.hapi.companion.feature.workbench

import androidx.compose.runtime.*
import androidx.compose.ui.geometry.Offset
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.material3.Text
import androidx.compose.material3.TextButton
import androidx.compose.ui.Modifier
import androidx.compose.ui.focus.FocusRequester
import androidx.compose.ui.test.*
import androidx.compose.ui.test.junit4.createComposeRule
import app.hapi.companion.feature.sessions.*
import app.hapi.companion.feature.chat.ChatMedia
import app.hapi.companion.feature.chat.LocalChatMedia
import app.hapi.companion.feature.chat.blocks.GeneratedImageBlockView
import app.hapi.companion.R
import app.hapi.protocol.chat.GeneratedImageBlock
import androidx.test.core.app.ApplicationProvider
import android.content.Context
import java.io.File
import app.hapi.companion.feature.terminal.*
import app.hapi.companion.ui.theme.HapiTheme
import app.hapi.data.api.*
import app.hapi.data.store.LastSeenStore
import app.hapi.protocol.wire.SessionSummary
import app.hapi.protocol.wire.SessionSummaryMetadata
import kotlin.test.assertEquals
import org.junit.Rule
import org.junit.Test
import org.junit.runner.RunWith
import org.robolectric.RobolectricTestRunner
import org.robolectric.annotation.Config
import org.robolectric.annotation.GraphicsMode

@RunWith(RobolectricTestRunner::class)
@GraphicsMode(GraphicsMode.Mode.NATIVE)
@Config(sdk = [35], qualifiers = "en-w411dp-h890dp-xxhdpi")
class MobileFlowTest {
    @get:Rule val compose = createComposeRule()
    private val writes = mutableListOf<String>()

    @Test fun htmlAttachmentWaitsForTapThenOpensInAppWithSourceAndSave() {
        val context = ApplicationProvider.getApplicationContext<Context>()
        val page = File.createTempFile("sample", ".html", context.cacheDir)
        try {
            page.writeText("<h1>Sample</h1>")
            val media = ChatMedia(null, { "https://example.invalid/sample" }, { _, _, _ -> writes += "fetch"; page })
            val block = GeneratedImageBlock(id = "g", localId = null, createdAt = 0, invokedAt = null,
                imageId = "i", fileName = "output.html", mimeType = null, source = null, meta = null)
            compose.setContent {
                HapiTheme { CompositionLocalProvider(LocalChatMedia provides media) { GeneratedImageBlockView(block) } }
            }
            assertEquals(emptyList(), writes)
            compose.onNodeWithText(context.getString(R.string.files_viewer_preview)).performClick()
            compose.waitUntil(5000L) {
                compose.onAllNodes(hasText(context.getString(R.string.files_viewer_source)) and isEnabled())
                    .fetchSemanticsNodes().isNotEmpty()
            }
            compose.onNodeWithText(context.getString(R.string.files_viewer_source)).performClick()
            compose.onNodeWithText("Sample", substring = true).assertExists()
            compose.onNodeWithText(context.getString(R.string.files_back)).performClick()
            compose.onNodeWithText(context.getString(R.string.media_save)).assertExists()
            assertEquals(listOf("fetch"), writes)
        } finally {
            page.delete()
        }
    }

    private fun terminal() {
        val state = TerminalUiState(
            status = TerminalStatus.Connected, session = TerminalSessionUi(active = true),
            snapshot = TerminalEmulator().snapshot(), fontSizeSp = 13,
        )
        compose.setContent {
            HapiTheme {
                TerminalInputArea(state, { writes.add(it) }, remember { FocusRequester() })
            }
        }
    }

    @Test fun templatesAreCollapsedAndDoNotSend() {
        terminal()
        val template = BASIC_COMMANDS.first()
        compose.onNodeWithText(template.label).assertDoesNotExist()
        compose.onNodeWithTag("terminal-more").performClick()
        compose.onNodeWithText(template.label).performClick()
        compose.onNodeWithTag("terminal-draft").assertTextContains(template.sequence!!)
        assertEquals(emptyList(), writes)
        compose.onNodeWithTag("terminal-send").performClick()
        assertEquals(listOf(buildTerminalCommandSequence(template.sequence!!)), writes)
    }

    @Test fun multilineDraftNeedsExplicitConfirmationAndSupportsCancel() {
        terminal()
        compose.onNodeWithTag("terminal-draft").performTextInput("echo a\necho b")
        compose.onNodeWithTag("terminal-send").performClick()
        compose.onNodeWithTag("terminal-cancel").performClick()
        assertEquals(emptyList(), writes)
        compose.onNodeWithTag("terminal-send").performClick()
        compose.onNodeWithTag("terminal-confirm").performClick()
        assertEquals(listOf("echo a\recho b\r"), writes)
    }

    @Test fun directImePasteIsNotSentOnCancelAndCtrlIsConsumedOnce() {
        terminal()
        compose.onNodeWithTag("terminal-mode").performClick()
        compose.onNode(hasSetTextAction()).performTextInput("a\nb")
        compose.onNodeWithTag("terminal-cancel").performClick()
        assertEquals(emptyList(), writes)
        compose.onNodeWithText("Ctrl").performClick()
        compose.onNode(hasSetTextAction()).performTextInput("c")
        compose.onNode(hasSetTextAction()).performTextInput("z")
        assertEquals(listOf("\u0003", "z"), writes)
    }

    @Test fun homeSwipeDoesNotRefreshAndDockNavigates() {
        val sessions = FakeSessionStore()
        sessions.set(SessionSummary("abc", active = true, hasConversationContent = true,
            metadata = SessionSummaryMetadata(name = "Sample", path = "/repo")))
        compose.setContent {
            val scope = rememberCoroutineScope()
            val model = remember { SessionListViewModel(sessions, FakeMachineStore(), LastSeenStore(scope), scope) }
            HapiTheme {
                SessionListScreen(model, onOpenSession = { writes += it }, onNewSession = { writes += "new" },
                    onWorkbench = { writes += "desk" }, onDevices = { writes += "devices" })
            }
        }
        compose.onNodeWithText("Sample").assertExists()
        val before = sessions.calls.value
        compose.onRoot().performTouchInput { swipeDown() }
        compose.waitForIdle()
        assertEquals(before, sessions.calls.value)
        assertEquals(emptyList(), writes)
        compose.onNodeWithTag("home-desk").performClick()
        compose.onNodeWithTag("home-devices").performClick()
        assertEquals(listOf("desk", "devices"), writes)
    }

    @Test fun swipeInTheHomeListArchivesOnlyTheNamedTopicAfterConfirmation() {
        val sessions = FakeSessionStore()
        fun item(id: String) = SessionSummary(id, active = true, hasConversationContent = true,
            metadata = SessionSummaryMetadata(name = id, path = "/repo"))
        sessions.set(item("Alpha"), item("Beta"))
        compose.setContent {
            val scope = rememberCoroutineScope()
            val model = remember { SessionListViewModel(sessions, FakeMachineStore(), LastSeenStore(scope), scope) }
            HapiTheme { SessionListScreen(model, onOpenSession = { writes += it }) }
        }
        val context = ApplicationProvider.getApplicationContext<Context>()
        val topic = compose.onNodeWithTag("session-row-Beta")
        topic.performTouchInput { swipe(center, center - Offset(width * 0.04f, height * 1.2f)) }
        compose.onNodeWithTag("session-confirm-archive").assertDoesNotExist()
        topic.performTouchInput { swipeLeft() }
        compose.onNodeWithText(context.getString(R.string.sessions_archive_message, "Beta")).assertIsDisplayed()
        compose.runOnIdle { assertEquals(emptyList(), sessions.calls.value.filter { it.startsWith("archive:") }) }
        compose.onNodeWithTag("session-confirm-archive").performClick()
        compose.waitForIdle()
        assertEquals(listOf("archive:Beta"), sessions.calls.value.filter { it.startsWith("archive:") })
        assertEquals(emptyList(), writes)
    }

    @Test fun onlyFinalConfirmationCreatesAKnowledgeReceipt() {
        val controller = KnowledgeController(
            read = { KnowledgeStatus(true, books = listOf(KnowledgeBook("book", "Library")),
                project = "Notes", revision = "r") },
            save = { writes.add(it.book); KnowledgeReceipt("r", "pending", "Notes", "book") },
        )
        compose.setContent {
            HapiTheme {
                var show by remember { mutableStateOf(false) }
                Box(Modifier.fillMaxSize()) {
                    TextButton(onClick = { show = true }) { Text("Open topic menu") }
                    if (show) KnowledgeDialog(controller, "Topic") { show = false }
                }
            }
        }
        compose.onNodeWithText("Open topic menu").performClick()
        compose.onNodeWithTag("knowledge-review").performClick()
        assertEquals(emptyList(), writes)
        compose.onNodeWithText("Library → Notes").assertExists()
        compose.onNodeWithTag("knowledge-cancel").performClick()
        compose.onNodeWithTag("knowledge-review").performClick()
        assertEquals(emptyList(), writes)
        compose.onNodeWithTag("knowledge-submit").performClick()
        compose.waitForIdle()
        assertEquals(listOf("book"), writes)
    }
}
