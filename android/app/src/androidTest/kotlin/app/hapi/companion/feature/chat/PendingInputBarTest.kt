package app.hapi.companion.feature.chat

import androidx.compose.runtime.mutableStateOf
import androidx.compose.ui.test.*
import androidx.compose.ui.test.junit4.createComposeRule
import app.hapi.companion.ui.theme.HapiTheme
import app.hapi.protocol.wire.AgentState
import app.hapi.protocol.wire.AgentStateRequest
import app.hapi.protocol.wire.HapiJson
import org.junit.Assert.assertEquals
import org.junit.Rule
import org.junit.Test

class PendingInputBarTest {
    @get:Rule val compose = createComposeRule()
    private val actions = mutableListOf<Pair<String, PermissionAction>>()
    private val interactions = ChatInteractions("codex", emptyMap(), { id, action -> actions += id to action }, {})
    private fun question(text: String, blocking: Boolean = false) = AgentStateRequest(
        "request_user_input",
        HapiJson.parseToJsonElement(
            """{"isBlocking":$blocking,"questions":[{"id":"answer","question":"$text","required":true}]}""",
        ),
    )
    private val requests = mutableStateOf(mapOf(
        "three" to question("Required?", true).copy(createdAt = 3),
        "one" to question("First?").copy(createdAt = 1),
        "two" to question("Second?").copy(createdAt = 2),
    ))

    @Test fun navigateCloseAndReopenKeepSeparateDraftsAndUseOnlyTheSelectedRequest() {
        val session = mutableStateOf("session")
        compose.setContent {
            HapiTheme {
                PendingInputBar(session.value, pendingInputs(AgentState(requests = requests.value), emptyMap()), interactions, null)
            }
        }
        compose.onNodeWithTag("pending-input-bar").assertTextContains("3", substring = true).performClick()
        compose.onNodeWithText("1/3").assertIsDisplayed()
        compose.onNodeWithTag("question-0-text").performTextInput("first draft")
        compose.onNodeWithTag("pending-input-next").performClick()
        compose.onNodeWithTag("question-dismiss").assertIsDisplayed()
        compose.onNodeWithTag("question-0-text").performTextInput("second draft")
        compose.onNodeWithTag("pending-input-close").performClick()
        compose.onNodeWithTag("pending-input-bar").performClick()
        compose.onNodeWithTag("question-0-text").assertTextContains("second draft")
        compose.onNodeWithTag("pending-input-previous").performClick()
        compose.onNodeWithTag("question-0-text").assertTextContains("first draft")
        compose.runOnIdle { assertEquals(0, actions.size) }
        compose.onNodeWithTag("question-dismiss").assertIsDisplayed().performClick()
        compose.runOnIdle {
            assertEquals(listOf("one" to PermissionAction.Deny), actions)
            requests.value = requests.value - "one"
        }
        compose.onNodeWithText("1/2").assertIsDisplayed()
        compose.onNodeWithTag("question-0-text").assertTextContains("second draft")
        compose.onNodeWithTag("question-submit").performScrollTo().performClick()
        compose.runOnIdle {
            assertEquals("two" to PermissionAction.NestedAnswers(mapOf("answer" to listOf("user_note: second draft"))), actions.last())
            requests.value = requests.value - "two"
        }
        compose.onNodeWithTag("question-dismiss").assertDoesNotExist()
        compose.onNodeWithTag("question-0-text").performTextInput("isolated draft")
        compose.runOnIdle { session.value = "another" }
        compose.onNodeWithTag("question-0-text").assertDoesNotExist()
        compose.onNodeWithTag("pending-input-bar").performClick()
        compose.onNodeWithText("isolated draft").assertDoesNotExist()
        compose.runOnIdle { requests.value = emptyMap() }
        compose.onNodeWithTag("pending-input-bar").assertDoesNotExist()
        compose.onNodeWithTag("question-0-text").assertDoesNotExist()
        compose.runOnIdle { assertEquals(2, actions.size) }
    }
}
