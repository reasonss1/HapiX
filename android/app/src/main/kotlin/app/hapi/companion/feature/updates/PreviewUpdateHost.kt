package app.hapi.companion.feature.updates

import android.content.Context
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
import androidx.compose.runtime.saveable.rememberSaveable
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

internal enum class UpdateStage { Hidden, Checking, Current, Disabled, Failed, Offer, Downloading, Verifying, Invalid, Permission, Ready, InstallBlocked }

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
        PreviewUpdateFlow(
            origin = origin, automatic = automatic,
            directory = remember { File(context.cacheDir, "preview-updates") },
            isDue = { now -> checkDue(now, prefs.getLong("check:$origin", 0), prefs.getLong("later:$origin", 0)) },
            recordCheck = { prefs.edit().putLong("check:$origin", it).apply() },
            defer = { prefs.edit().putLong("later:$origin", System.currentTimeMillis()).apply() },
            fetch = feed::check,
            download = feed::download,
            verify = { apk, release -> verifyPreview(context, apk, release) },
            allowed = { canInstallPreview(context) },
            settings = { list -> openInstallSettings(context, list) },
            install = { openInstaller(context, it) },
            content = content,
        )
    }
}

@Composable
internal fun PreviewUpdateFlow(
    origin: String,
    automatic: Boolean,
    directory: File,
    isDue: (Long) -> Boolean,
    recordCheck: (Long) -> Unit,
    defer: () -> Unit,
    fetch: suspend () -> PreviewRelease?,
    download: suspend (PreviewRelease, File, (Int) -> Unit) -> File,
    verify: (File, PreviewRelease) -> Unit,
    allowed: () -> Boolean,
    settings: (Boolean) -> Unit,
    install: (File) -> Unit,
    content: @Composable ((() -> Unit)?) -> Unit,
) {
    val scope = rememberCoroutineScope()
    val lifecycle by LocalLifecycleOwner.current.lifecycle.currentStateFlow.collectAsState()
    var job by remember { mutableStateOf<Job?>(null) }
    var stage by remember { mutableStateOf(UpdateStage.Hidden) }
    var offer by remember { mutableStateOf<PreviewRelease?>(null) }
    var progress by remember { mutableIntStateOf(0) }
    // Never restore a path or installation consent. Recheck with this Hub after recreation.
    var resumeFor by rememberSaveable { mutableStateOf<String?>(null) }

    fun check(manual: Boolean) {
        if (job?.isActive == true) return
        val now = System.currentTimeMillis()
        if (!manual && !isDue(now)) return
        if (manual) stage = UpdateStage.Checking
        job = scope.launch {
            try {
                val release = fetch()
                recordCheck(now)
                if (release != null && release.versionCode > BuildConfig.VERSION_CODE) {
                    offer = release
                    resumeFor = origin
                    val cached = withContext(Dispatchers.IO) { release.cachedPackage(directory) }
                    stage = when {
                        cached == null -> UpdateStage.Offer
                        !allowed() -> UpdateStage.Permission
                        else -> UpdateStage.Ready
                    }
                } else {
                    resumeFor = null
                    if (manual) stage = UpdateStage.Current
                }
            } catch (cancelled: CancellationException) {
                throw cancelled
            } catch (_: FeedUnavailable) {
                recordCheck(now)
                if (manual) stage = UpdateStage.Disabled
            } catch (_: Exception) {
                if (manual) stage = UpdateStage.Failed else recordCheck(now - 5 * 3_600_000L)
            }
        }
    }

    fun proceed() {
        val release = offer ?: return
        if (job?.isActive == true) return
        if (!allowed()) {
            stage = UpdateStage.Permission
            return
        }
        val mayDownload = stage == UpdateStage.Offer
        progress = 0
        stage = if (mayDownload) UpdateStage.Downloading else UpdateStage.Verifying
        job = scope.launch {
            try {
                val cached = withContext(Dispatchers.IO) { release.cachedPackage(directory) }
                val apk = when {
                    cached != null -> cached
                    mayDownload -> download(release, directory) { progress = it }
                    else -> {
                        // Cache was evicted or corrupted. Ask before using mobile data again.
                        stage = UpdateStage.Offer
                        return@launch
                    }
                }
                stage = UpdateStage.Verifying
                withContext(Dispatchers.IO) {
                    verify(apk, release)
                    directory.listFiles()?.filter { it != apk && it.extension == "apk" }?.forEach { it.delete() }
                }
                stage = if (allowed()) UpdateStage.Ready else UpdateStage.Permission
                if (stage == UpdateStage.Ready && lifecycle == Lifecycle.State.RESUMED) {
                    // Stay ready if Android returns without installing (cancelled or interrupted).
                    try {
                        install(apk)
                    } catch (_: Exception) {
                        stage = if (allowed()) UpdateStage.InstallBlocked else UpdateStage.Permission
                    }
                }
            } catch (cancelled: CancellationException) {
                throw cancelled
            } catch (_: Exception) {
                stage = UpdateStage.Invalid
            }
        }
    }

    LaunchedEffect(lifecycle) {
        if (lifecycle != Lifecycle.State.RESUMED) return@LaunchedEffect
        when {
            stage == UpdateStage.Permission && allowed() -> check(true)
            stage == UpdateStage.Hidden && resumeFor == origin -> check(true)
            stage == UpdateStage.Hidden && automatic -> check(false)
        }
    }
    content { check(true) }
    if (stage != UpdateStage.Hidden) {
        UpdateDialog(
            stage, offer, origin, progress,
            dismiss = {
                if (stage == UpdateStage.Offer) defer()
                job?.cancel()
                resumeFor = null
                stage = UpdateStage.Hidden
            },
            confirm = {
                when (stage) {
                    UpdateStage.Offer, UpdateStage.Ready, UpdateStage.InstallBlocked -> proceed()
                    UpdateStage.Permission -> if (allowed()) check(true) else settings(false)
                    UpdateStage.Invalid, UpdateStage.Failed -> check(true)
                    else -> {
                        resumeFor = null
                        stage = UpdateStage.Hidden
                    }
                }
            },
            openList = { settings(true) },
        )
    }
}

@Composable
internal fun UpdateDialog(
    stage: UpdateStage, release: PreviewRelease?, origin: String, progress: Int,
    dismiss: () -> Unit, confirm: () -> Unit, openList: (() -> Unit)? = null,
) {
    val busy = stage == UpdateStage.Checking || stage == UpdateStage.Downloading || stage == UpdateStage.Verifying
    val action = when (stage) {
        UpdateStage.Offer -> R.string.update_now
        UpdateStage.Ready, UpdateStage.InstallBlocked -> R.string.update_install
        UpdateStage.Permission -> R.string.update_settings
        UpdateStage.Failed, UpdateStage.Invalid -> R.string.settings_retry
        else -> R.string.files_image_viewer_close
    }
    AlertDialog(
        onDismissRequest = dismiss,
        title = {
            Text(if (release != null && stage in listOf(UpdateStage.Offer, UpdateStage.Ready, UpdateStage.Permission, UpdateStage.InstallBlocked))
                stringResource(R.string.update_available, release.versionName)
            else stringResource(if (stage == UpdateStage.Permission) R.string.update_install_permission else R.string.update_check))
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
                        UpdateStage.InstallBlocked -> stringResource(R.string.update_install_blocked)
                        UpdateStage.Verifying -> stringResource(R.string.update_verifying)
                        UpdateStage.Downloading -> stringResource(R.string.update_progress, progress)
                        else -> stringResource(R.string.update_checking)
                    })
                    if (stage == UpdateStage.Permission && openList != null) {
                        TextButton(onClick = openList, modifier = Modifier.testTag("update-permission-list")) {
                            Text(stringResource(R.string.update_permission_list))
                        }
                    }
                    if (busy) {
                        Spacer(Modifier.height(12.dp))
                        if (stage != UpdateStage.Downloading) LinearProgressIndicator(Modifier.fillMaxWidth())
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
