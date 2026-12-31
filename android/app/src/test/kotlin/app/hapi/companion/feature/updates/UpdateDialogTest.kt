package app.hapi.companion.feature.updates

import android.content.Context
import android.content.Intent
import android.provider.Settings
import androidx.compose.material3.Text
import androidx.compose.material3.TextButton
import androidx.compose.runtime.CompositionLocalProvider
import androidx.compose.ui.Modifier
import androidx.compose.ui.platform.testTag
import androidx.compose.ui.test.junit4.StateRestorationTester
import androidx.compose.ui.test.onAllNodesWithText
import androidx.lifecycle.Lifecycle
import androidx.lifecycle.LifecycleOwner
import androidx.lifecycle.LifecycleRegistry
import androidx.lifecycle.compose.LocalLifecycleOwner
import java.io.File
import java.security.MessageDigest
import kotlin.test.assertTrue
import kotlin.test.assertFalse
import org.junit.rules.TemporaryFolder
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

    @get:Rule val folder = TemporaryFolder()
    private val fixture = "signed fixture"
    private val candidate = release.copy(
        versionCode = 1000, versionName = "0.48.0-preview", bytes = fixture.length.toLong(),
        sha256 = MessageDigest.getInstance("SHA-256").digest(fixture.toByteArray()).joinToString("") { "%02x".format(it) },
    )
    private var grant = false
    private var blocked = false
    private var invalidSigner = false
    private var current: PreviewRelease? = candidate
    private val owner = object : LifecycleOwner {
        override val lifecycle = LifecycleRegistry(this)
    }

    private fun showFlow(): StateRestorationTester {
        compose.runOnUiThread { owner.lifecycle.currentState = Lifecycle.State.RESUMED }
        val restoration = StateRestorationTester(compose)
        restoration.setContent {
            HapiTheme {
                CompositionLocalProvider(LocalLifecycleOwner provides owner) {
                    PreviewUpdateFlow(
                        origin = "https://hub.example", automatic = false, directory = folder.root,
                        isDue = { false }, recordCheck = {}, defer = {}, fetch = { events.add("check"); current },
                        download = { update, dir, progress ->
                            events.add("download")
                            progress(100)
                            File(dir, update.sha256 + ".apk").also { it.writeText(fixture) }
                        },
                        verify = { file, update ->
                            check(file.readText() == fixture && update == candidate)
                            check(!invalidSigner)
                        },
                        allowed = { grant },
                        settings = { list -> events.add(if (list) "list" else "settings") },
                        install = {
                            events.add("installer")
                            if (blocked) throw android.content.ActivityNotFoundException()
                        },
                    ) { check ->
                        TextButton(onClick = check!!, modifier = Modifier.testTag("check")) { Text("check") }
                    }
                }
            }
        }
        return restoration
    }

    private fun tap(tag: String = "update-confirm") = compose.onNodeWithTag(tag).performClick()
    private fun awaitLabel(id: Int) {
        val label = context.getString(id)
        compose.waitUntil(10_000) { compose.onAllNodesWithText(label).fetchSemanticsNodes().isNotEmpty() }
    }

    @Test fun permissionBeforeDownloadWithListFallbackAndResumedGrant() {
        showFlow()
        tap("check")
        awaitLabel(R.string.update_now)
        tap()
        awaitLabel(R.string.update_permission)
        assertEquals(listOf("check"), events)
        tap()
        tap("update-permission-list")
        assertEquals(listOf("check", "settings", "list"), events)
        compose.runOnIdle { owner.lifecycle.currentState = Lifecycle.State.STARTED }
        compose.runOnIdle {
            grant = true
            owner.lifecycle.currentState = Lifecycle.State.RESUMED
        }
        awaitLabel(R.string.update_now)
        assertEquals(listOf("check", "settings", "list", "check"), events)
        tap()
        awaitLabel(R.string.update_verified)
        assertEquals(listOf("download", "installer"), events.takeLast(2))
    }

    @Test fun cancellingInstallerAndRecreatingSettingsReuseAPackageWithoutAutoInstall() {
        grant = true
        val restoration = showFlow()
        tap("check")
        awaitLabel(R.string.update_now)
        tap()
        awaitLabel(R.string.update_verified)
        tap("update-dismiss")
        tap("check")
        awaitLabel(R.string.update_verified)
        restoration.emulateSavedInstanceStateRestore()
        awaitLabel(R.string.update_verified)
        assertEquals(listOf("check", "download", "installer", "check", "check"), events)
        tap()
        awaitLabel(R.string.update_verified)
        assertEquals(2, events.count { it == "installer" })
        assertEquals(1, events.count { it == "download" })
    }

    @Test fun storageChangeOrRevocationCannotInstallAnOldCachedPackage() {
        grant = true
        val file = File(folder.root, candidate.sha256 + ".apk").also { it.writeText(fixture) }
        showFlow()
        tap("check")
        awaitLabel(R.string.update_verified)
        file.writeText("X" + fixture.drop(1))
        tap()
        awaitLabel(R.string.update_now)
        assertEquals(listOf("check"), events)
        assertFalse(file.exists())
        tap("update-dismiss")
        file.writeText(fixture)
        current = null
        tap("check")
        compose.waitForIdle()
        compose.onNodeWithText(context.getString(R.string.update_install)).assertDoesNotExist()
        assertEquals(listOf("check", "check"), events)
    }

    @Test fun blockedInstallerCanRetryWithoutRedownloadAndRequiresValidSigner() {
        grant = true
        blocked = true
        showFlow()
        tap("check")
        awaitLabel(R.string.update_now)
        tap()
        awaitLabel(R.string.update_install_blocked)
        invalidSigner = true
        tap()
        awaitLabel(R.string.update_invalid)
        assertEquals(listOf("check", "download", "installer"), events)
        invalidSigner = false
        blocked = false
        tap()
        awaitLabel(R.string.update_verified)
        tap()
        awaitLabel(R.string.update_verified)
        assertEquals(listOf("check", "download", "installer", "check", "installer"), events)
    }

    @Test fun installSettingsTargetOnlyHapiXThenListAndSystemSettings() {
        val attempts = mutableListOf<Intent>()
        assertTrue(launchInstallSettings(PREVIEW_APP, false) {
            attempts.add(it)
            if (attempts.size == 1) throw android.content.ActivityNotFoundException()
        })
        assertEquals("package:$PREVIEW_APP", attempts.first().dataString)
        assertEquals(null, attempts.last().data)
        assertEquals(List(2) { Settings.ACTION_MANAGE_UNKNOWN_APP_SOURCES }, attempts.map { it.action })
        attempts.clear()
        assertFalse(launchInstallSettings(PREVIEW_APP, true) {
            attempts.add(it)
            throw SecurityException()
        })
        assertEquals(listOf(Settings.ACTION_MANAGE_UNKNOWN_APP_SOURCES, Settings.ACTION_SETTINGS), attempts.map { it.action })
        assertTrue(attempts.all { it.data == null })
    }
}
