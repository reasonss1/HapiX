package app.hapi.companion.feature.updates

import android.content.Context
import android.content.Intent
import android.net.Uri
import android.provider.Settings
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.Spacer
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.height
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.verticalScroll
import androidx.compose.material3.AlertDialog
import androidx.compose.material3.LinearProgressIndicator
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.Text
import androidx.compose.material3.TextButton
import androidx.compose.runtime.Composable
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.collectAsState
import androidx.compose.runtime.getValue
import androidx.compose.runtime.key
import androidx.compose.runtime.mutableIntStateOf
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.rememberCoroutineScope
import androidx.compose.runtime.setValue
import androidx.compose.ui.Modifier
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.platform.testTag
import androidx.compose.ui.res.stringResource
import androidx.compose.ui.unit.dp
import androidx.lifecycle.Lifecycle
import androidx.lifecycle.compose.LocalLifecycleOwner
import app.hapi.companion.BuildConfig
import app.hapi.companion.R
import app.hapi.companion.di.HubGraph
import java.io.File
import kotlinx.coroutines.CancellationException
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.Job
import kotlinx.coroutines.launch
import kotlinx.coroutines.withContext
import okhttp3.HttpUrl.Companion.toHttpUrl

internal enum class UpdateStage { Hidden, Checking, Current, Disabled, Failed, Offer, Downloading, Invalid, Permission, Ready }

/** One host per visible destination. Home checks on resume, Settings only on explicit request. */
@Composable
internal fun PreviewUpdateHost(
    hub: HubGraph,
    automatic: Boolean,
    content: @Composable ((() -> Unit)?) -> Unit = {},
) {
    if (BuildConfig.APPLICATION_ID != PREVIEW_APP) {
        content(null)
        return
    }
    key(hub) {
        val context = LocalContext.current
        val origin = hub.hubUrl
        val prefs = remember { context.getSharedPreferences("preview-update-checks", Context.MODE_PRIVATE) }
        val feed = remember { PreviewFeed(origin.toHttpUrl(), hub.session.imageClient) }
        val directory = remember { File(context.cacheDir, "preview-updates") }
        val scope = rememberCoroutineScope()
        val lifecycle by LocalLifecycleOwner.current.lifecycle.currentStateFlow.collectAsState()
        var job by remember { mutableStateOf<Job?>(null) }
        var stage by remember { mutableStateOf(UpdateStage.Hidden) }
        var offer by remember { mutableStateOf<PreviewRelease?>(null) }
        var file by remember { mutableStateOf<File?>(null) }
        var progress by remember { mutableIntStateOf(0) }

        fun check(manual: Boolean) {
            if (job?.isActive == true) return
            val now = System.currentTimeMillis()
            if (!manual && !checkDue(now, prefs.getLong("check:$origin", 0), prefs.getLong("later:$origin", 0))) return
            if (manual) stage = UpdateStage.Checking
            job = scope.launch {
                try {
                    val release = feed.check()
                    prefs.edit().putLong("check:$origin", now).apply()
                    if (release != null && release.versionCode > BuildConfig.VERSION_CODE) {
                        offer = release
                        stage = UpdateStage.Offer
                    } else if (manual) stage = UpdateStage.Current
                } catch (cancelled: CancellationException) {
                    throw cancelled
                } catch (_: FeedUnavailable) {
                    prefs.edit().putLong("check:$origin", now).apply()
                    if (manual) stage = UpdateStage.Disabled
                } catch (_: Exception) {
                    if (manual) stage = UpdateStage.Failed
                    else prefs.edit().putLong("check:$origin", now - 5 * 3_600_000L).apply()
                }
            }
        }

        fun install() {
            val apk = file ?: return
            try {
                if (!context.packageManager.canRequestPackageInstalls()) {
                    stage = UpdateStage.Permission
                    return
                }
                openInstaller(context, apk)
                stage = UpdateStage.Hidden
            } catch (_: Exception) {
                stage = UpdateStage.Invalid
            }
        }

        fun download() {
            val release = offer ?: return
            if (job?.isActive == true) return
            progress = 0
            stage = UpdateStage.Downloading
            job = scope.launch {
                try {
                    withContext(Dispatchers.IO) {
                        directory.listFiles()?.filter { it.extension == "apk" || it.extension == "part" }
                            ?.forEach { it.delete() }
                    }
                    val apk = feed.download(release, directory) { progress = it }
                    withContext(Dispatchers.IO) { verifyPreview(context, apk, release) }
                    file = apk
                    stage = UpdateStage.Ready
                    if (lifecycle == Lifecycle.State.RESUMED) install()
                } catch (cancelled: CancellationException) {
                    throw cancelled
                } catch (_: Exception) {
                    stage = UpdateStage.Invalid
                }
            }
        }

        LaunchedEffect(lifecycle) {
            if (lifecycle != Lifecycle.State.RESUMED) return@LaunchedEffect
            if (stage == UpdateStage.Permission && context.packageManager.canRequestPackageInstalls()) {
                stage = UpdateStage.Ready
            }
            if (automatic && stage == UpdateStage.Hidden) check(false)
        }
        content { check(true) }
        if (stage != UpdateStage.Hidden) {
            UpdateDialog(stage, offer, origin, progress,
                dismiss = {
                    if (stage == UpdateStage.Offer) prefs.edit().putLong("later:$origin", System.currentTimeMillis()).apply()
                    job?.cancel()
                    stage = UpdateStage.Hidden
                },
                confirm = {
                    when (stage) {
                        UpdateStage.Offer -> download()
                        UpdateStage.Permission -> try {
                            context.startActivity(Intent(Settings.ACTION_MANAGE_UNKNOWN_APP_SOURCES,
                                Uri.parse("package:" + context.packageName)))
                        } catch (_: Exception) {
                            stage = UpdateStage.Invalid
                        }
                        UpdateStage.Ready -> install()
                        UpdateStage.Invalid, UpdateStage.Failed -> check(true)
                        else -> stage = UpdateStage.Hidden
                    }
                },
            )
        }
    }
}

@Composable
internal fun UpdateDialog(
    stage: UpdateStage, release: PreviewRelease?, origin: String, progress: Int,
    dismiss: () -> Unit, confirm: () -> Unit,
) {
    val busy = stage == UpdateStage.Checking || stage == UpdateStage.Downloading
    val action = when (stage) {
        UpdateStage.Offer -> R.string.update_now
        UpdateStage.Ready -> R.string.update_install
        UpdateStage.Permission -> R.string.update_settings
        UpdateStage.Failed, UpdateStage.Invalid -> R.string.settings_retry
        else -> R.string.files_image_viewer_close
    }
    AlertDialog(
        onDismissRequest = dismiss,
        title = {
            Text(if (stage == UpdateStage.Offer && release != null)
                stringResource(R.string.update_available, release.versionName) else stringResource(R.string.update_check))
        },
        text = {
            Column(Modifier.verticalScroll(rememberScrollState())) {
                if (stage == UpdateStage.Offer && release != null) {
                    Text(stringResource(R.string.update_size, BuildConfig.VERSION_NAME, release.bytes / 1_000_000.0))
                    Spacer(Modifier.height(12.dp))
                    Text(release.notes)
                    Spacer(Modifier.height(12.dp))
                    Text(origin, style = MaterialTheme.typography.bodySmall)
                } else {
                    Text(when (stage) {
                        UpdateStage.Current -> stringResource(R.string.update_current, BuildConfig.VERSION_NAME)
                        UpdateStage.Disabled -> stringResource(R.string.update_disabled)
                        UpdateStage.Failed -> stringResource(R.string.update_failed)
                        UpdateStage.Invalid -> stringResource(R.string.update_invalid)
                        UpdateStage.Permission -> stringResource(R.string.update_permission)
                        UpdateStage.Ready -> stringResource(R.string.update_verified)
                        UpdateStage.Downloading -> stringResource(R.string.update_progress, progress)
                        else -> stringResource(R.string.update_checking)
                    })
                    if (busy) {
                        Spacer(Modifier.height(12.dp))
                        if (stage == UpdateStage.Checking) LinearProgressIndicator(Modifier.fillMaxWidth())
                        else LinearProgressIndicator(progress = { progress / 100f }, modifier = Modifier.fillMaxWidth())
                    }
                }
            }
        },
        confirmButton = {
            if (!busy) TextButton(onClick = confirm, modifier = Modifier.testTag("update-confirm")) {
                Text(stringResource(action))
            }
        },
        dismissButton = {
            if (action != R.string.files_image_viewer_close || busy) {
                TextButton(onClick = dismiss, modifier = Modifier.testTag("update-dismiss")) {
                    Text(stringResource(if (stage == UpdateStage.Offer) R.string.update_later else R.string.sessions_cancel))
                }
            }
        },
    )
}
