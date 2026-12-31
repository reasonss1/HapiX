package app.hapi.companion.feature.sessions

import android.content.Context
import androidx.compose.runtime.mutableStateOf
import androidx.compose.ui.geometry.Offset
import androidx.compose.ui.test.swipe
import androidx.compose.ui.test.junit4.createComposeRule
import androidx.compose.ui.test.assertContentDescriptionEquals
import androidx.compose.ui.test.assertIsDisplayed
import androidx.compose.ui.test.getUnclippedBoundsInRoot
import androidx.compose.ui.test.onNodeWithTag
import androidx.compose.ui.test.onNodeWithText
import androidx.compose.ui.test.longClick
import androidx.compose.ui.test.performTouchInput
import androidx.compose.ui.test.swipeLeft
import androidx.compose.ui.test.swipeRight
import androidx.compose.ui.test.performClick
import androidx.test.core.app.ApplicationProvider
import app.hapi.companion.R
import app.hapi.companion.ui.theme.HapiTheme
import app.hapi.protocol.wire.SessionSummary
import app.hapi.protocol.wire.SessionSummaryMetadata
import kotlin.test.assertEquals
import kotlin.test.assertTrue
import org.junit.Rule
import org.junit.Test
import org.junit.runner.RunWith
import org.robolectric.RobolectricTestRunner
import org.robolectric.annotation.Config
import org.robolectric.annotation.GraphicsMode

/**
 * Long-press sheet gating (web `SessionActionMenu`): Archive follows `canArchive`
 * (connected, or a CLI still owns the row by lifecycle); Reopen and Delete follow
 * `!sessionActive` on their own.
 */
@RunWith(RobolectricTestRunner::class)
@GraphicsMode(GraphicsMode.Mode.NATIVE)
@Config(sdk = [35], qualifiers = "en-w411dp-h890dp-xxhdpi")
class SessionActionsSheetTest {
    @get:Rule val compose = createComposeRule()

    private val context: Context = ApplicationProvider.getApplicationContext()
    private fun label(id: Int): String = context.getString(id)

    private val calls = mutableListOf<String>()
    private var dismissed = 0

    private fun row(active: Boolean, unread: Boolean = false, lifecycleState: String? = null): SessionRowUi = SessionRowUi(
        summary = SessionSummary(
            id = "s1",
            active = active,
            activeAt = 0,
            updatedAt = 0,
            hasConversationContent = true,
            metadata = lifecycleState?.let { SessionSummaryMetadata(path = "/repo", lifecycleState = it) },
        ),
        title = "Fixture sweep",
        subtitle = null,
        meta = null,
        flavor = "claude",
        unread = unread,
    )

    @Test fun pinUsesTheMenuColumnAndLeavesTheProjectLineAvailable() {
        val pinned = androidx.compose.runtime.mutableStateOf<Boolean?>(false)
        val item = row(active = true)
        compose.setContent {
            HapiTheme {
                SessionRow(item.copy(
                    summary = item.summary.copy(pinned = pinned.value != null, globalPinned = pinned.value == true,
                        pendingRequestsCount = 3, pendingRequestKinds = listOf("input")),
                    meta = "project/sample",
                ), onOpen = { calls += "open" }, onLongPress = { calls += "menu" })
            }
        }
        val pin = compose.onNodeWithTag("session-pin-s1", useUnmergedTree = true)
        val menu = compose.onNodeWithTag("session-menu-s1")
        pin.assertIsDisplayed().assertContentDescriptionEquals(label(R.string.sessions_action_pin_project))
        val pinBounds = pin.getUnclippedBoundsInRoot()
        val menuBounds = menu.getUnclippedBoundsInRoot()
        assertTrue(pinBounds.bottom <= menuBounds.top)
        // The rotated icon has a different bounding box. Compare projected centers.
        assertEquals(menu.fetchSemanticsNode().boundsInRoot.center.x, pin.fetchSemanticsNode().boundsInRoot.center.x, 0.5f)
        val project = compose.onNodeWithText("project/sample", useUnmergedTree = true)
        val width = project.assertIsDisplayed().getUnclippedBoundsInRoot().let { it.right - it.left }
        compose.onNodeWithText("3 · " + label(R.string.sessions_badge_needs_input), useUnmergedTree = true).assertIsDisplayed()
        compose.onNodeWithText(label(R.string.sessions_action_pin_project)).assertDoesNotExist()
        compose.runOnIdle { pinned.value = true }
        pin.assertContentDescriptionEquals(label(R.string.sessions_action_pin_global))
        menu.performClick()
        compose.runOnIdle { pinned.value = null }
        pin.assertDoesNotExist()
        assertEquals(width, project.getUnclippedBoundsInRoot().let { it.right - it.left })
        compose.runOnIdle { assertEquals(listOf("menu"), calls) }
    }

    private fun mount(row: SessionRowUi) {
        compose.setContent {
            HapiTheme {
                SessionActionsSheet(
                    row = row,
                    onDismiss = { dismissed++ },
                    onSetPinMode = { calls += "pin:${it.wire}" },
                    onCopyReference = { calls += "copy:${row.id}" },
                    onArchive = { calls += "archive:${row.id}" },
                    onRename = { calls += "rename:${row.id}" },
                    onReopen = { calls += "reopen:${row.id}" },
                    onDelete = { calls += "delete:${row.id}" },
                    onMarkRead = { calls += "read:${row.id}" },
                )
            }
        }
        compose.waitForIdle()
    }

    @Test
    fun `a live session offers Archive and never Reopen or Delete`() {
        mount(row(active = true))
        compose.onNodeWithText(label(R.string.sessions_action_archive)).assertExists()
        compose.onNodeWithText(label(R.string.sessions_action_reopen)).assertDoesNotExist()
        compose.onNodeWithText(label(R.string.sessions_action_delete)).assertDoesNotExist()
    }

    @Test
    fun `an inactive session offers Reopen and Delete but not Archive`() {
        mount(row(active = false))
        compose.onNodeWithText(label(R.string.sessions_action_reopen)).assertExists()
        compose.onNodeWithText(label(R.string.sessions_action_delete)).assertExists()
        compose.onNodeWithText(label(R.string.sessions_action_archive)).assertDoesNotExist()
    }

    @Test
    fun `an inactive session whose agent is still running offers Archive beside Reopen and Delete`() {
        // Web `SessionList.tsx` canArchive = s.active || isLiveLifecycleState(lifecycleState),
        // while Reopen/Delete follow !sessionActive on their own; the hub's
        // POST /sessions/:id/archive takes these split-brain rows on purpose
        // (tiann/hapi#916, #1820). The row lost its socket but a CLI still owns it.
        mount(row(active = false, lifecycleState = "running"))
        compose.onNodeWithText(label(R.string.sessions_action_archive)).assertExists()
        compose.onNodeWithText(label(R.string.sessions_action_reopen)).assertExists()
        compose.onNodeWithText(label(R.string.sessions_action_delete)).assertExists()
    }

    @Test
    fun `an inactive session whose agent is idle offers Archive beside Reopen and Delete`() {
        // `idle` is a live lifecycle too (tiann/hapi#1820).
        mount(row(active = false, lifecycleState = "idle"))
        compose.onNodeWithText(label(R.string.sessions_action_archive)).assertExists()
        compose.onNodeWithText(label(R.string.sessions_action_reopen)).assertExists()
        compose.onNodeWithText(label(R.string.sessions_action_delete)).assertExists()
    }

    @Test
    fun `an archived inactive session offers no Archive`() {
        mount(row(active = false, lifecycleState = "archived"))
        compose.onNodeWithText(label(R.string.sessions_action_archive)).assertDoesNotExist()
        compose.onNodeWithText(label(R.string.sessions_action_reopen)).assertExists()
        compose.onNodeWithText(label(R.string.sessions_action_delete)).assertExists()
    }

    @Test
    fun `archive needs a second tap and cancellation does nothing`() {
        mount(row(active = true))
        compose.onNodeWithText(label(R.string.sessions_action_archive)).performClick()
        compose.onNodeWithText(context.getString(R.string.sessions_archive_message, "Fixture sweep")).assertExists()
        assertEquals(emptyList(), calls)
        compose.onNodeWithText(label(R.string.sessions_cancel)).performClick()
        compose.waitForIdle()
        assertEquals(emptyList(), calls)
        compose.onNodeWithText(label(R.string.sessions_action_archive)).performClick()
        compose.onNodeWithTag("session-confirm-archive").performClick()
        compose.waitForIdle()
        assertEquals(listOf("archive:s1"), calls)
        // The screen closes the sheet after wiring its action (B-M3ce pattern).
        assertEquals(0, dismissed)
    }

    @Test
    fun `left swipe asks first and cancellation preserves a pinned row and the menu`() {
        val sample = row(active = true)
        val pinned = sample.copy(summary = sample.summary.copy(globalPinned = true))
        compose.setContent {
            HapiTheme {
                SessionRow(pinned, { calls += "open" }, { calls += "menu" }, { calls += "archive:$it" })
            }
        }
        compose.onNodeWithTag("session-pin-s1", useUnmergedTree = true).assertIsDisplayed()
            .assertContentDescriptionEquals(label(R.string.sessions_action_pin_global))
        compose.onNodeWithText(label(R.string.sessions_action_pin_global)).assertDoesNotExist()
        compose.onNodeWithTag("session-row-s1").performTouchInput { swipeLeft() }
        compose.onNodeWithText(context.getString(R.string.sessions_archive_message, pinned.title)).assertIsDisplayed()
        assertEquals(emptyList(), calls)
        compose.onNodeWithText(label(R.string.sessions_cancel)).performClick()
        compose.onNodeWithTag("session-row-s1").performTouchInput { swipeRight() }
        compose.onNodeWithTag("session-confirm-archive").assertDoesNotExist()
        compose.waitForIdle()
        assertEquals(emptyList(), calls)
        compose.onNodeWithTag("session-menu-s1").performClick()
        compose.waitForIdle()
        assertEquals(listOf("menu"), calls)
        compose.onNodeWithTag("session-row-s1").performClick()
        compose.onNodeWithTag("session-row-s1").performTouchInput { longClick() }
        compose.waitForIdle()
        assertEquals(listOf("menu", "open", "menu"), calls)
    }

    @Test fun leftSwipeWaitsForReleaseAndConfirmationAndIgnoresOtherGestures() {
        val sample = row(active = true)
        compose.setContent {
            HapiTheme {
                SessionRow(sample, { calls += "open" }, { calls += "menu" }, { calls += "archive:$it" })
            }
        }
        val topic = compose.onNodeWithTag("session-row-s1")
        val confirm = compose.onNodeWithTag("session-confirm-archive")
        topic.performTouchInput { swipe(center, center - Offset(width * 0.08f, 0f)) }
        confirm.assertDoesNotExist()
        topic.performTouchInput { swipe(center, center - Offset(width * 0.3f, width * 0.23f)) }
        confirm.assertDoesNotExist()
        topic.performTouchInput {
            down(center)
            moveBy(Offset(-width * 0.38f, 0f))
            moveBy(Offset(width * 0.35f, 0f))
            up()
        }
        confirm.assertDoesNotExist()
        topic.performTouchInput {
            down(center)
            moveBy(Offset(-width * 0.4f, 0f))
            cancel()
        }
        confirm.assertDoesNotExist()
        topic.performTouchInput {
            down(center)
            moveBy(Offset(-width * 0.4f, 0f))
        }
        confirm.assertDoesNotExist()
        topic.performTouchInput { up() }
        confirm.assertIsDisplayed()
        compose.runOnIdle { assertEquals(emptyList(), calls) }
        confirm.performClick()
        confirm.assertDoesNotExist()
        compose.runOnIdle { assertEquals(listOf("archive:s1"), calls) }
    }

    @Test fun archivedRowsStayPutAndLosingEligibilityClosesAnOpenConfirmation() {
        val item = mutableStateOf(row(active = false, lifecycleState = "archived"))
        compose.setContent {
            HapiTheme {
                SessionRow(item.value, { calls += "open" }, { calls += "menu" }, { calls += "archive:$it" })
            }
        }
        val topic = compose.onNodeWithTag("session-row-s1")
        val confirm = compose.onNodeWithTag("session-confirm-archive")
        topic.performTouchInput { swipeLeft() }
        confirm.assertDoesNotExist()
        compose.runOnIdle { item.value = row(active = false, lifecycleState = "running") }
        topic.performTouchInput { swipeLeft() }
        confirm.assertIsDisplayed()
        compose.runOnIdle { item.value = row(active = false, lifecycleState = "archived") }
        confirm.assertDoesNotExist()
        compose.runOnIdle { assertEquals(emptyList(), calls) }
    }

    @Test
    fun `copy reference hands the row to the caller and leaves closing to the caller`() {
        mount(row(active = false))
        compose.onNodeWithText(label(R.string.sessions_action_copy_reference)).performClick()
        compose.waitForIdle()
        assertEquals(listOf("copy:s1"), calls)
        assertEquals(0, dismissed)
    }

    @Test
    fun `mark read is offered on an unread row`() {
        mount(row(active = false, unread = true))
        compose.onNodeWithText(label(R.string.sessions_action_mark_read)).assertExists()
    }

    @Test
    fun `mark read is absent on a read row`() {
        mount(row(active = false, unread = false))
        compose.onNodeWithText(label(R.string.sessions_action_mark_read)).assertDoesNotExist()
    }
}
