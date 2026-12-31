package app.hapi.companion.feature.chat

import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.verticalScroll
import androidx.compose.runtime.CompositionLocalProvider
import androidx.compose.runtime.mutableStateOf
import androidx.compose.ui.Modifier
import androidx.compose.ui.semantics.SemanticsProperties
import androidx.compose.ui.test.SemanticsMatcher
import androidx.compose.ui.test.assert
import androidx.compose.ui.test.assertHasNoClickAction
import androidx.compose.ui.test.assertIsNotEnabled
import androidx.compose.ui.test.assertIsEnabled
import androidx.compose.ui.test.assertTextContains
import androidx.compose.ui.test.assertIsDisplayed
import androidx.compose.ui.test.assertIsFocused
import androidx.compose.ui.test.assertIsNotSelected
import androidx.compose.ui.test.assertIsSelected
import androidx.compose.ui.test.junit4.createComposeRule
import androidx.compose.ui.test.junit4.StateRestorationTester
import androidx.compose.ui.test.onAllNodesWithText
import androidx.compose.ui.test.onNodeWithTag
import androidx.compose.ui.test.onNodeWithText
import androidx.compose.ui.test.performClick
import androidx.compose.ui.test.performScrollTo
import androidx.compose.ui.test.performTextInput
import app.hapi.companion.feature.chat.blocks.PendingPermissionFooter
import app.hapi.companion.feature.chat.blocks.ToolCallBlockView
import app.hapi.companion.feature.chat.blocks.ToolCallBody
import app.hapi.companion.ui.theme.HapiTheme
import app.hapi.protocol.chat.ChatToolCall
import app.hapi.protocol.chat.ToolCallBlock
import app.hapi.protocol.chat.ToolPermission
import app.hapi.protocol.wire.HapiJson
import kotlinx.serialization.json.JsonPrimitive
import org.junit.Assert.assertEquals
import org.junit.Rule
import org.junit.Test

class QuestionDetailsTest {
    @get:Rule val compose = createComposeRule()
    private val input = HapiJson.parseToJsonElement("""{"questions":[{"id":"target","question":"部署到哪里？ **Choose a target**","prefill":"production","options":[{"label":"staging","description":"Safe for testing"},{"label":"production","description":"Live traffic"}]}]}""")
    private fun pending() = ChatToolCall(id = "question", name = "request_user_input", state = "running", input = input,
        createdAt = 0, description = null, permission = ToolPermission(id = "reply", status = "pending", presence = emptySet()))

    private fun otherTool(multiple: Boolean = false) = pending().copy(input = HapiJson.parseToJsonElement(
        """{"questions":[{"id":"target","question":"Choose","isOther":true,"multiple":$multiple,"options":[{"label":"Alpha"},{"label":"Beta"}]}]}""",
    ))

    @Test fun inlineDismissAndDetailsAreSeparateActions() {
        val tool = pending().copy(input = HapiJson.parseToJsonElement(
            """{"isBlocking":false,"questions":[{"id":"one","question":"Which?","options":[{"label":"A"}],"isOther":true}]}"""
        ))
        val block = ToolCallBlock("card", null, 0, null, tool = tool, children = emptyList(), meta = null)
        val actions = mutableListOf<Pair<String, PermissionAction>>()
        val opened = mutableListOf<String>()
        val inspection = object : ChatInspectionActions {
            override fun openTool(id: String) { opened += id }
            override fun openGroup(id: String) = error("unexpected")
            override fun openMessage(id: String) = error("unexpected")
        }
        compose.setContent {
            HapiTheme {
                CompositionLocalProvider(
                    LocalChatInspection provides inspection,
                    LocalChatInteractions provides ChatInteractions("codex", emptyMap(), { id, action ->
                        actions += id to action
                    }, {}),
                ) {
                    ToolCallBlockView(block, null)
                }
            }
        }
        compose.onNodeWithTag("question-details-reply").assertIsDisplayed().performClick()
        compose.runOnIdle { assertEquals(emptyList<Pair<String, PermissionAction>>(), actions) }
        compose.onNodeWithTag("question-dismiss").assertIsDisplayed().performClick()
        compose.runOnIdle {
            assertEquals(listOf("card"), opened)
            assertEquals(listOf("reply" to PermissionAction.Deny), actions)
        }
    }

    @Test fun dismissOptionalRequestWithoutAnswerAndKeepDraftOnFailure() {
        val question = pending().copy(input = HapiJson.parseToJsonElement(
            """{"isBlocking":false,"questions":[{"id":"one","question":"Which?","required":true}]}"""
        ))
        val actions = mutableListOf<Pair<String, PermissionAction>>()
        val override = mutableStateOf<PermissionRowOverride?>(null)
        compose.setContent {
            HapiTheme {
                PendingPermissionFooter(question, "reply", "codex", override.value, { id, action ->
                    actions += id to action
                    override.value = PermissionRowOverride.Resolving
                })
            }
        }
        compose.onNodeWithTag("question-submit").assertIsNotEnabled()
        compose.onNodeWithTag("question-dismiss").assertIsDisplayed().performClick()
        compose.onNodeWithTag("question-dismiss").assertIsNotEnabled()
        compose.runOnIdle {
            assertEquals(listOf("reply" to PermissionAction.Deny), actions)
            override.value = null
        }
        compose.onNodeWithTag("question-0-text").performTextInput("draft")
        compose.onNodeWithTag("question-dismiss").performClick()
        compose.onNodeWithTag("question-submit").assertIsNotEnabled()
        compose.runOnIdle { override.value = null }
        compose.onNodeWithTag("question-0-text").assertTextContains("draft")
        compose.onNodeWithTag("question-submit").assertIsEnabled()
        compose.runOnIdle {
            assertEquals(List(2) { "reply" to PermissionAction.Deny }, actions)
            override.value = PermissionRowOverride.AlreadyHandled
        }
        compose.onNodeWithTag("question-dismiss").assertDoesNotExist()
    }

    @Test fun noDismissOnBlockingOrMismatchedRequests() {
        val current = mutableStateOf(pending())
        compose.setContent {
            HapiTheme { PendingPermissionFooter(current.value, "reply", "codex", null, { _, _ -> error("unexpected") }) }
        }
        compose.onNodeWithTag("question-dismiss").assertDoesNotExist()
        compose.runOnIdle {
            current.value = pending().copy(
                input = HapiJson.parseToJsonElement("""{"isBlocking":false,"questions":[{"id":"one","question":"Test"}]}"""),
                permission = ToolPermission(id = "different", status = "pending", presence = emptySet()),
            )
        }
        compose.onNodeWithTag("question-dismiss").assertDoesNotExist()
    }

    @Test fun cursorQuestionOffersSkipAndOnlyAdvertisedOptions() {
        val question = pending().copy(name = "CursorAskQuestion", input = HapiJson.parseToJsonElement(
            """{"questions":[{"id":"target","prompt":"Which branch?","options":[{"id":"dev","label":"Development"}]}]}"""
        ))
        var action: PermissionAction? = null
        compose.setContent {
            HapiTheme { PendingPermissionFooter(tool = question, requestId = "reply", flavor = "cursor", override = null,
                onAction = { _, resolved -> action = resolved }) }
        }
        compose.onNodeWithTag("question-0-expand-text").assertDoesNotExist()
        compose.onNodeWithTag("question-skip").performClick()
        compose.runOnIdle { assertEquals(PermissionAction.Deny, action) }
    }

    @Test fun otherChoiceFocusesOptionalNotesAndSubmitsWithoutAnyNote() {
        val submitted = mutableListOf<Pair<String, PermissionAction>>()
        compose.setContent {
            HapiTheme { PendingPermissionFooter(tool = otherTool(), requestId = "reply", flavor = "codex", override = null,
                onAction = { id, action -> submitted += id to action }) }
        }
        compose.onNodeWithTag("question-0-choice-0").performClick()
        compose.onNodeWithTag("question-0-choice-2").performClick().assertIsSelected()
        compose.onNodeWithTag("question-0-choice-0").assertIsNotSelected()
        compose.onNodeWithTag("question-0-text").assertIsFocused()
        compose.runOnIdle { assertEquals(emptyList<Pair<String, PermissionAction>>(), submitted) }
        compose.onNodeWithTag("question-submit").performClick()
        compose.runOnIdle {
            assertEquals(listOf("reply" to PermissionAction.NestedAnswers(mapOf("target" to listOf("None of the above")))), submitted)
        }
    }

    @Test fun otherChoiceIsExclusiveAndRestoresNotesWithoutChangingWireValues() {
        val restoration = StateRestorationTester(compose)
        var submitted: PermissionAction? = null
        restoration.setContent {
            HapiTheme { PendingPermissionFooter(tool = otherTool(multiple = true), requestId = "reply", flavor = "codex", override = null,
                onAction = { _, action -> submitted = action }) }
        }
        compose.onNodeWithTag("question-0-choice-0").performClick()
        compose.onNodeWithTag("question-0-choice-1").performClick()
        compose.onNodeWithTag("question-0-choice-2").performClick()
        compose.onNodeWithTag("question-0-text").performTextInput("  自定义\n说明  ")
        compose.onNodeWithTag("question-0-choice-1").performClick().assertIsSelected()
        compose.onNodeWithTag("question-0-choice-2").assertIsNotSelected().performClick()
        compose.onNodeWithTag("question-0-choice-0").assertIsNotSelected()
        compose.onNodeWithTag("question-0-choice-1").assertIsNotSelected()
        restoration.emulateSavedInstanceStateRestore()
        compose.onNodeWithTag("question-0-choice-2").assertIsSelected()
        compose.onNodeWithTag("question-submit").performClick()
        compose.runOnIdle {
            assertEquals(PermissionAction.NestedAnswers(mapOf("target" to listOf("None of the above", "user_note: 自定义\n说明"))), submitted)
        }
    }

    @Test fun recordedOtherAnswerIsSelectedReadOnlyAndKeepsItsNote() {
        val tool = otherTool().copy(state = "completed", result = HapiJson.parseToJsonElement(
            """{"answers":{"target":{"answers":["None of the above","user_note: recorded note"]}}}""",
        ))
        compose.setContent {
            HapiTheme { Column(Modifier.verticalScroll(rememberScrollState())) { ToolCallBody(tool, basePath = null) } }
        }
        compose.waitUntil(10_000) { compose.onAllNodesWithText("None of the above").fetchSemanticsNodes().isNotEmpty() }
        compose.onNodeWithTag("question-0-option-2").assertIsSelected().assertHasNoClickAction()
        compose.onNodeWithText("recorded note").performScrollTo().assertIsDisplayed()
    }

    @Test fun detailsFollowLiveAnswersWithoutActionsAndKeepSourceAndErrorsAccessible() {
        val tool = mutableStateOf(pending())
        compose.setContent {
            HapiTheme { Column(Modifier.verticalScroll(rememberScrollState())) { ToolCallBody(tool.value, basePath = null) } }
        }
        compose.waitUntil(10_000) { compose.onAllNodesWithText("staging").fetchSemanticsNodes().isNotEmpty() }
        compose.onNodeWithTag("question-0-option-1").assert(SemanticsMatcher.keyNotDefined(SemanticsProperties.Selected))
        compose.onNodeWithTag("question-submit").assertDoesNotExist()
        compose.runOnIdle {
            tool.value = tool.value.copy(state = "completed", result = JsonPrimitive("duplicate result"),
                permission = ToolPermission(id = "reply", status = "approved", presence = emptySet(),
                    answers = HapiJson.parseToJsonElement("""{"target":{"answers":["staging","user_note: after tests"]}}""")))
        }
        compose.waitUntil(10_000) { compose.onAllNodesWithText("Questions & Answers").fetchSemanticsNodes().isNotEmpty() }
        compose.onNodeWithTag("question-0-option-0").assertIsSelected().assertHasNoClickAction()
        compose.onNodeWithTag("question-0-option-1").assertIsNotSelected().assertHasNoClickAction()
        compose.onNodeWithText("after tests").performScrollTo().assertIsDisplayed()
        compose.onNodeWithText("duplicate result").assertDoesNotExist()
        compose.onNodeWithText("Source").performScrollTo().performClick()
        // Source JSON prepares off-main; wait for the content above Answers
        // to acquire its final height before checking scroll-to visibility.
        compose.waitUntil(10_000) { compose.onAllNodesWithText("\"questions\"", substring = true).fetchSemanticsNodes().isNotEmpty() }
        compose.onNodeWithText("Answers").performScrollTo().assertIsDisplayed()
        compose.onNodeWithText("Source").performScrollTo().performClick()
        compose.runOnIdle { tool.value = tool.value.copy(state = "error", result = JsonPrimitive("answer delivery failed")) }
        compose.waitUntil(10_000) { compose.onAllNodesWithText("answer delivery failed", substring = true).fetchSemanticsNodes().isNotEmpty() }
        compose.onNodeWithText("answer delivery failed", substring = true).performScrollTo().assertIsDisplayed()
        compose.onNodeWithTag("question-submit").assertDoesNotExist()
    }

    @Test fun existingPendingAnswerFormStillSubmitsNestedAnswers() {
        var resolved: Pair<String, PermissionAction>? = null
        compose.setContent {
            HapiTheme {
                PendingPermissionFooter(tool = pending(), requestId = "reply", flavor = "codex", override = null,
                    onAction = { id, action -> resolved = id to action })
            }
        }
        compose.onNodeWithText("staging").performClick()
        compose.onNodeWithTag("question-0-choice-2").assertDoesNotExist()
        compose.onNodeWithTag("question-submit").performClick()
        compose.runOnIdle {
            assertEquals("reply" to PermissionAction.NestedAnswers(mapOf("target" to listOf("staging", "user_note: production"))), resolved)
        }
    }
}
