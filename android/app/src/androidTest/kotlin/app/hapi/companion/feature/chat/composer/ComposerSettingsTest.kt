package app.hapi.companion.feature.chat.composer

import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.width
import androidx.compose.runtime.mutableStateOf
import androidx.compose.ui.Modifier
import androidx.compose.ui.test.*
import androidx.compose.ui.test.junit4.createComposeRule
import androidx.compose.ui.unit.dp
import androidx.test.platform.app.InstrumentationRegistry
import app.hapi.companion.R
import app.hapi.companion.feature.chat.ComposerUiState
import app.hapi.companion.feature.chat.SessionConfigSheet
import app.hapi.companion.feature.chat.SessionConfigUi
import app.hapi.companion.ui.theme.HapiTheme
import app.hapi.protocol.catalog.CatalogOption
import org.junit.Assert.assertEquals
import org.junit.Rule
import org.junit.Test

class ComposerSettingsTest {
    @get:Rule val compose = createComposeRule()

    @Test fun settingsBesideAttachmentOpenTheModelSheetAndPreserveDraftAndSend() {
        val context = InstrumentationRegistry.getInstrumentation().targetContext
        val draft = mutableStateOf("")
        val showConfig = mutableStateOf(false)
        val events = mutableListOf<String>()
        compose.setContent {
            HapiTheme {
                // 320dp device with the reading column's two 22dp margins.
                Box(Modifier.width(276.dp)) {
                    ChatComposer(
                        state = ComposerUiState(text = draft.value, isSending = false, canSteer = false),
                        onTextChange = { text, _, _ -> draft.value = text },
                        onAddAttachment = { events += "attach" },
                        onOpenSettings = { showConfig.value = true },
                        onSend = { events += "send" }, onSendSteer = {}, onAbort = {},
                        onToggleScratchlist = {}, dictation = DictationState.Idle,
                    )
                }
                if (showConfig.value) {
                    SessionConfigSheet(
                        config = SessionConfigUi(
                            flavor = "codex", active = true, controlledByUser = false,
                            permissionMode = null, permissionModes = emptyList(), model = null,
                            modelOptions = listOf(CatalogOption("demo", "Sample model")), modelOptionsLoading = false,
                            effort = null, effortOptions = listOf(CatalogOption("low", "Sample effort")),
                        ),
                        contextUsage = null,
                        onDismiss = { showConfig.value = false }, onSetPermissionMode = {},
                        onSetModel = { events += "model:$it"; showConfig.value = false },
                        onSetEffort = { events += "effort:$it"; showConfig.value = false },
                        onLoadModelOptions = {},
                    )
                }
            }
        }
        fun tool(id: Int) = compose.onNodeWithContentDescription(context.getString(id)).assertIsDisplayed()
        fun settings() = tool(R.string.chat_open_settings).assertWidthIsEqualTo(48.dp).assertHeightIsEqualTo(48.dp)
        fun checkPlacement() {
            val plus = tool(R.string.chat_composer_add_attachment).fetchSemanticsNode().boundsInRoot
            val gear = settings().fetchSemanticsNode().boundsInRoot
            check(plus.right <= gear.left && plus.center.y == gear.center.y)
        }
        checkPlacement()
        settings().performClick()
        compose.onNodeWithText("Sample model").assertIsDisplayed().performClick()
        compose.onNodeWithTag("chat-composer-input").performTextInput("unfinished")
        checkPlacement()
        settings().performClick()
        compose.onNodeWithText("Sample effort").performScrollTo().performClick()
        compose.onNodeWithTag("chat-composer-input").assertTextEquals("unfinished")
        assertEquals(listOf("model:demo", "effort:low"), events)
        tool(R.string.chat_composer_send).assertWidthIsEqualTo(48.dp).performClick()
        assertEquals(listOf("model:demo", "effort:low", "send"), events)
    }
}
