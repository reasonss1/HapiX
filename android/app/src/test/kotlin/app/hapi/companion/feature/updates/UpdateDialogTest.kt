package app.hapi.companion.feature.updates

import android.content.Context
import androidx.compose.ui.test.junit4.createComposeRule
import androidx.compose.ui.test.onNodeWithTag
import androidx.compose.ui.test.onNodeWithText
import androidx.compose.ui.test.performClick
import androidx.test.core.app.ApplicationProvider
import app.hapi.companion.R
import app.hapi.companion.ui.theme.HapiTheme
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
class UpdateDialogTest {
    @get:Rule val compose = createComposeRule()
    private val context: Context = ApplicationProvider.getApplicationContext()
    private val release = PreviewRelease(PREVIEW_APP, 4, "0.37.31-preview", "a".repeat(64), 17500000, "Feature notes")
    private val events = mutableListOf<String>()

    private fun show(stage: UpdateStage) {
        compose.setContent {
            HapiTheme {
                UpdateDialog(stage, release, "https://hub.example", 33,
                    dismiss = { events.add("dismiss") }, confirm = { events.add("confirm") })
            }
        }
        compose.waitForIdle()
        assertEquals(emptyList(), events)
    }

    @Test fun offerShowsOriginNotesAndVersionAndCanBeDeferred() {
        show(UpdateStage.Offer)
        compose.onNodeWithText(context.getString(R.string.update_available, release.versionName)).assertExists()
        compose.onNodeWithText("https://hub.example").assertExists()
        compose.onNodeWithText(release.notes).assertExists()
        compose.onNodeWithText(context.getString(R.string.update_later)).performClick()
        assertEquals(listOf("dismiss"), events)
    }

    @Test fun onlyUpdateButtonGivesConsent() {
        show(UpdateStage.Offer)
        compose.onNodeWithText(context.getString(R.string.update_now)).performClick()
        assertEquals(listOf("confirm"), events)
    }

    @Test fun cancelDuringDownloadHasNoInstallButton() {
        show(UpdateStage.Downloading)
        compose.onNodeWithText(context.getString(R.string.update_progress, 33)).assertExists()
        compose.onNodeWithTag("update-confirm").assertDoesNotExist()
        compose.onNodeWithTag("update-dismiss").performClick()
        assertEquals(listOf("dismiss"), events)
    }

    @Test fun unknownSourcesPromptNeverOpensSettingsAutomatically() {
        show(UpdateStage.Permission)
        compose.onNodeWithText(context.getString(R.string.update_settings)).assertExists()
        compose.onNodeWithTag("update-dismiss").performClick()
        assertEquals(listOf("dismiss"), events)
    }

    @Test fun oldHubShowsUnavailableWithoutAnUpdateButton() {
        show(UpdateStage.Disabled)
        compose.onNodeWithText(context.getString(R.string.update_disabled)).assertExists()
        compose.onNodeWithText(context.getString(R.string.update_now)).assertDoesNotExist()
    }

    @Test fun failedChecksHaveNoInstallAction() {
        show(UpdateStage.Invalid)
        compose.onNodeWithText(context.getString(R.string.update_invalid)).assertExists()
        compose.onNodeWithText(context.getString(R.string.update_install)).assertDoesNotExist()
    }
}
