package app.hapi.companion.feature.share

import android.net.Uri
import androidx.activity.compose.BackHandler
import androidx.annotation.StringRes
import androidx.compose.foundation.clickable
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.ExperimentalLayoutApi
import androidx.compose.foundation.layout.FlowRow
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.heightIn
import androidx.compose.foundation.layout.navigationBarsPadding
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.foundation.lazy.LazyColumn
import androidx.compose.foundation.lazy.items
import androidx.compose.material.icons.Icons
import androidx.compose.material.icons.automirrored.filled.ArrowBack
import androidx.compose.material.icons.filled.Check
import androidx.compose.material.icons.filled.Refresh
import androidx.compose.material3.AlertDialog
import androidx.compose.material3.Button
import androidx.compose.material3.CircularProgressIndicator
import androidx.compose.material3.DropdownMenu
import androidx.compose.material3.DropdownMenuItem
import androidx.compose.material3.ExperimentalMaterial3Api
import androidx.compose.material3.FilterChip
import androidx.compose.material3.HorizontalDivider
import androidx.compose.material3.Icon
import androidx.compose.material3.IconButton
import androidx.compose.material3.LinearProgressIndicator
import androidx.compose.material3.ListItem
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.OutlinedTextField
import androidx.compose.material3.Scaffold
import androidx.compose.material3.Text
import androidx.compose.material3.TextButton
import androidx.compose.material3.CenterAlignedTopAppBar
import androidx.compose.material3.Surface
import androidx.compose.runtime.Composable
import androidx.compose.runtime.DisposableEffect
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.collectAsState
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.saveable.rememberSaveable
import androidx.compose.runtime.setValue
import androidx.compose.ui.Modifier
import androidx.compose.ui.platform.testTag
import androidx.compose.ui.res.painterResource
import androidx.compose.ui.res.stringResource
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.dp
import app.hapi.companion.R
import app.hapi.companion.feature.directorybrowser.RemoteDirectoryBrowserSheet
import app.hapi.companion.feature.sessions.SessionListViewModel
import app.hapi.companion.ui.components.AgentFlavorIcon

private enum class ShareQuestion(@StringRes val label: Int, @StringRes val prompt: Int) {
    Verify(R.string.share_verify, R.string.share_verify_prompt),
    Apply(R.string.share_apply, R.string.share_apply_prompt),
}

/** A destination picker; list management actions deliberately stay on Home. */
@OptIn(ExperimentalMaterial3Api::class, ExperimentalLayoutApi::class)
@Composable
fun ShareScreen(
    batch: PendingShare,
    hubUrl: String,
    pairedHubs: List<String>,
    sessions: SessionListViewModel,
    target: ShareTargetController,
    onSwitchHub: (String) -> Unit,
    onRetryFile: (String) -> Unit,
    onRemoveFile: (String) -> Unit,
    onCancel: () -> Unit,
    analysis: ShareAnalysis,
) {
    val list by sessions.uiState.collectAsState()
    val selection by target.state.collectAsState()
    var hubMenu by remember { mutableStateOf(false) }
    var question by rememberSaveable(batch.id, hubUrl) { mutableStateOf<ShareQuestion?>(null) }
    val prompt = question?.takeIf { batch.canAsk }?.let { stringResource(it.prompt) }
    val routing by analysis.state.collectAsState()
    val locked = routing.working || selection.busy || selection.resolvedSessionId != null || batch.target != null
    val ticket = batch.analysis
    var existing by rememberSaveable(batch.id, hubUrl) { mutableStateOf(false) }
    val showExisting = !batch.canAsk || (existing && ticket == null)
    var pinned by rememberSaveable(batch.id, hubUrl) { mutableStateOf<String?>(null) }
    var project by rememberSaveable(batch.id, hubUrl) { mutableStateOf<String?>(null) }
    val selectedMachine = if (pinned == null) routing.automatic(batch.id) else routing.candidates.find { it.id == pinned }
    val canStart = ticket != null || (selectedMachine != null && (project != null || selectedMachine.scratch(batch.id) != null))
    LaunchedEffect(analysis, batch.id, batch.canAsk) {
        if (batch.canAsk && ticket == null && routing.candidates.isEmpty() && !routing.working) analysis.refresh()
    }
    fun choose(sessionId: String, confirmReopen: Boolean = false) {
        target.select(sessionId, confirmReopen, question = prompt)
    }
    fun back() {
        if (!locked) {
            if (existing && batch.canAsk) existing = false else onCancel()
        }
    }
    BackHandler { back() }
    if (showExisting) DisposableEffect(sessions) {
        sessions.start()
        onDispose { sessions.stop() }
    }
    Scaffold(
        topBar = {
            CenterAlignedTopAppBar(
                title = {
                    Text(stringResource(if (batch.canAsk) R.string.article_title else R.string.share_title),
                        style = MaterialTheme.typography.titleMedium, maxLines = 1)
                },
                navigationIcon = { IconButton(onClick = { back() }, enabled = !locked) {
                    Icon(Icons.AutoMirrored.Filled.ArrowBack, stringResource(R.string.share_cancel))
                } },
                actions = {
                    Column {
                        IconButton(onClick = { hubMenu = true }, enabled = !locked && (ticket == null || ticket.hubUrl != hubUrl),
                            modifier = Modifier.testTag("share-hub")) {
                            Icon(painterResource(R.drawable.ic_hubs), stringResource(R.string.home_switch_hub))
                        }
                        DropdownMenu(expanded = hubMenu, onDismissRequest = { hubMenu = false }) {
                            pairedHubs.forEach { hub ->
                                DropdownMenuItem(
                                    text = { Text(Uri.parse(hub).authority ?: hub) },
                                    trailingIcon = { if (hub == hubUrl) Icon(Icons.Default.Check, null) },
                                    onClick = { hubMenu = false; onSwitchHub(hub) },
                                )
                            }
                        }
                    }
                },
            )
        },
        bottomBar = {
            if (!showExisting) {
                val instruction = prompt ?: stringResource(R.string.article_summary_prompt)
                val projectHint = stringResource(R.string.article_project_prompt)
                Surface(tonalElevation = 0.dp) {
                    Button(
                        onClick = {
                            val request = if (project == null) instruction else "$instruction\n$projectHint"
                            analysis.start(batch, selectedMachine, project, ticket?.prompt ?: request)
                        },
                        enabled = (ticket == null || ticket.hubUrl == hubUrl) && !locked && !routing.loading && canStart,
                        modifier = Modifier.fillMaxWidth().navigationBarsPadding()
                            .padding(horizontal = 20.dp, vertical = 12.dp).heightIn(min = 50.dp).testTag("article-start"),
                    ) {
                        Text(stringResource(when {
                            routing.working -> R.string.article_working
                            ticket != null -> R.string.article_resume
                            else -> R.string.article_start
                        }))
                    }
                }
            }
        },
    ) { padding ->
        LazyColumn(Modifier.fillMaxSize().padding(padding).testTag("share-picker")) {
            if (batch.text.isNotBlank()) item {
                var full by rememberSaveable(batch.id) { mutableStateOf(false) }
                Surface(
                    modifier = Modifier.fillMaxWidth().padding(horizontal = 16.dp, vertical = 12.dp),
                    color = MaterialTheme.colorScheme.surfaceContainerLow,
                    shape = RoundedCornerShape(16.dp),
                ) {
                    Column(Modifier.padding(16.dp), verticalArrangement = Arrangement.spacedBy(6.dp)) {
                        val host = Uri.parse(batch.text.trim().take(600)).host
                        if (!host.isNullOrBlank()) Text(host, style = MaterialTheme.typography.labelLarge,
                            color = MaterialTheme.colorScheme.primary, maxLines = 1, overflow = TextOverflow.Ellipsis)
                        Text(if (full) batch.text else batch.text.take(600),
                            style = MaterialTheme.typography.bodyMedium,
                            maxLines = if (full) Int.MAX_VALUE else 4, overflow = TextOverflow.Ellipsis)
                        if (batch.text.length > 120 || batch.text.count { it == '\n' } > 3) {
                            TextButton(onClick = { full = !full }) {
                                Text(stringResource(if (full) R.string.article_less else R.string.article_more))
                            }
                        }
                    }
                }
            }
            if (batch.canAsk && ticket == null) item {
                Column(Modifier.fillMaxWidth().padding(horizontal = 16.dp).padding(bottom = 12.dp)) {
                    FlowRow(horizontalArrangement = Arrangement.spacedBy(8.dp)) {
                        ShareQuestion.entries.forEach { option ->
                            val selected = question == option
                            FilterChip(
                                selected = selected,
                                shape = RoundedCornerShape(24.dp),
                                onClick = { question = if (selected) null else option },
                                enabled = !locked,
                                label = { Text(stringResource(option.label)) },
                                leadingIcon = if (selected) {
                                    { Icon(Icons.Default.Check, contentDescription = null) }
                                } else null,
                            )
                        }
                    }
                    Text(
                        when {
                            showExisting -> prompt ?: stringResource(R.string.share_question_hint)
                            question == ShareQuestion.Verify -> stringResource(R.string.article_verify_hint)
                            question == ShareQuestion.Apply -> stringResource(R.string.article_apply_hint)
                            else -> stringResource(R.string.article_summary_hint)
                        },
                        style = MaterialTheme.typography.bodySmall,
                        color = MaterialTheme.colorScheme.onSurfaceVariant,
                    )
                }
            }
            items(batch.files, key = { it.id }) { file ->
                ListItem(
                    headlineContent = { Text(file.filename, maxLines = 2, overflow = TextOverflow.Ellipsis) },
                    supportingContent = { Text(when (file.status) {
                        SharedFileStatus.Copying -> stringResource(R.string.share_copying)
                        SharedFileStatus.Ready -> "${file.size / 1024} KiB"
                        SharedFileStatus.TooLarge -> stringResource(R.string.share_too_large)
                        SharedFileStatus.Unreadable -> stringResource(R.string.share_unreadable)
                        SharedFileStatus.Interrupted -> stringResource(R.string.share_interrupted)
                    }) },
                    trailingContent = {
                        Row {
                            if (file.status !in setOf(SharedFileStatus.Ready, SharedFileStatus.Copying)) {
                                TextButton(onClick = { onRetryFile(file.id) }, enabled = !selection.busy) {
                                    Text(stringResource(R.string.share_retry))
                                }
                            }
                            TextButton(onClick = { onRemoveFile(file.id) }, enabled = !selection.busy) {
                                Text(stringResource(R.string.share_remove))
                            }
                        }
                    },
                )
            }
            if (batch.canAsk) item {
                if (!showExisting) {
                    ArticleLauncher(batch, hubUrl, analysis, routing, locked, pinned, selectedMachine,
                        project, canStart, onChoose = { id, path -> pinned = id; project = path })
                }
                if (ticket == null) {
                    TextButton(
                        onClick = { existing = !existing }, enabled = !locked,
                        modifier = Modifier.fillMaxWidth().testTag("share-existing"),
                    ) {
                        Text(stringResource(if (showExisting) R.string.article_back else R.string.article_existing))
                    }
                }
            }
            if (showExisting) {
                item {
                    if (batch.files.any { it.status == SharedFileStatus.Copying } || selection.busy) {
                        LinearProgressIndicator(Modifier.fillMaxWidth())
                    }
                    HorizontalDivider()
                    Row(Modifier.fillMaxWidth().padding(start = 16.dp), horizontalArrangement = Arrangement.SpaceBetween) {
                        Text(stringResource(R.string.share_choose_session), modifier = Modifier.padding(vertical = 14.dp))
                        IconButton(onClick = sessions::refresh) { Icon(Icons.Default.Refresh, stringResource(R.string.share_refresh)) }
                    }
                    OutlinedTextField(
                        value = list.searchQuery, onValueChange = sessions::setSearchQuery,
                        placeholder = { Text(stringResource(R.string.share_search_hint)) }, singleLine = true,
                        modifier = Modifier.fillMaxWidth().padding(horizontal = 16.dp, vertical = 4.dp).testTag("share-search"),
                    )
                    if (list.isOffline) Text(stringResource(R.string.share_offline),
                        color = MaterialTheme.colorScheme.error, modifier = Modifier.padding(16.dp))
                    if (selection.failedSessionId != null) {
                        Text(selection.error ?: stringResource(R.string.share_target_failed),
                            color = MaterialTheme.colorScheme.error, modifier = Modifier.padding(16.dp))
                        TextButton(onClick = { choose(selection.failedSessionId!!) }) {
                            Text(stringResource(R.string.share_retry))
                        }
                    }
                    if (list.isRefreshing && !list.hasLoaded) CircularProgressIndicator(Modifier.padding(16.dp))
                    else if (list.rows.isEmpty()) Text(stringResource(R.string.share_no_sessions), modifier = Modifier.padding(16.dp))
                }
                items(list.rows, key = { "session:${it.id}" }) { row ->
                    ListItem(
                        headlineContent = { Text(row.title, maxLines = 2, overflow = TextOverflow.Ellipsis) },
                        supportingContent = { Column {
                            listOfNotNull(row.meta, row.machine?.label).joinToString(" · ").takeIf { it.isNotBlank() }?.let {
                                Text(it, maxLines = 2, overflow = TextOverflow.Ellipsis)
                            }
                            if (!row.summary.active) Text(stringResource(R.string.share_restore_label))
                        } },
                        leadingContent = { AgentFlavorIcon(row.flavor) },
                        modifier = Modifier.clickable(enabled = batch.canImport && !locked) { choose(row.id) }
                            .testTag("share-session-${row.id}"),
                    )
                }
            }
        }
    }
    selection.confirmSessionId?.let { sessionId ->
        AlertDialog(
            onDismissRequest = target::dismissConfirmation,
            title = { Text(stringResource(R.string.share_restore_title)) },
            text = { Text(stringResource(R.string.share_restore_message)) },
            confirmButton = { TextButton(onClick = { choose(sessionId, confirmReopen = true) }) {
                Text(stringResource(R.string.share_restore_confirm))
            } },
            dismissButton = { TextButton(onClick = target::dismissConfirmation) { Text(stringResource(R.string.share_cancel)) } },
        )
    }
}

@Composable
private fun ArticleLauncher(
    batch: PendingShare,
    hubUrl: String,
    analysis: ShareAnalysis,
    state: AnalysisState,
    locked: Boolean,
    pinned: String?,
    selected: ArticleMachine?,
    project: String?,
    canStart: Boolean,
    onChoose: (String?, String?) -> Unit,
) {
    var expanded by rememberSaveable(batch.id, hubUrl) { mutableStateOf(false) }
    val ticket = batch.analysis
    val browser by analysis.browser.state.collectAsState()
    val activeHub = ticket == null || ticket.hubUrl == hubUrl
    Column(Modifier.fillMaxWidth().padding(horizontal = 16.dp), verticalArrangement = Arrangement.spacedBy(8.dp)) {
        HorizontalDivider()
        Row(Modifier.fillMaxWidth(), horizontalArrangement = Arrangement.SpaceBetween) {
            Text(stringResource(R.string.article_new), style = MaterialTheme.typography.titleMedium,
                modifier = Modifier.padding(vertical = 12.dp))
            if (ticket == null) {
                TextButton(onClick = { expanded = !expanded }, enabled = !locked && !state.loading,
                    modifier = Modifier.testTag("article-change")) {
                    Text(stringResource(if (expanded) R.string.article_close else R.string.article_change))
                }
            }
        }
        if (state.loading || state.working) LinearProgressIndicator(Modifier.fillMaxWidth())
        if (ticket != null) {
            Text(ticket.label, style = MaterialTheme.typography.bodyLarge)
            if (!activeHub) Text(stringResource(R.string.article_wrong_hub), color = MaterialTheme.colorScheme.error)
        } else if (!state.loading) {
            if (selected != null) {
                val label = if (pinned == null) R.string.article_auto else R.string.article_selected
                Text(stringResource(label, selected.label), maxLines = 2, overflow = TextOverflow.Ellipsis)
                val load = stringResource(R.string.article_load, selected.busyCount)
                val hub = Uri.parse(hubUrl).authority
                Text(listOfNotNull(hub, load, selected.cpu?.let { "CPU $it%" }).joinToString(" · "),
                    style = MaterialTheme.typography.bodySmall, color = MaterialTheme.colorScheme.onSurfaceVariant)
                Text(project ?: stringResource(if (canStart) R.string.article_scratch else R.string.article_need_project),
                    style = MaterialTheme.typography.bodySmall, maxLines = 3, overflow = TextOverflow.Ellipsis)
            } else if (state.error == null) {
                Text(stringResource(if (pinned != null) R.string.article_unavailable else R.string.article_no_auto))
            }
            if (expanded) {
                Column {
                    DropdownMenuItem(
                        text = { Text(stringResource(R.string.article_auto_option)) },
                        onClick = { onChoose(null, null); expanded = false }, enabled = !locked,
                        trailingIcon = { if (pinned == null) Icon(Icons.Default.Check, null) },
                    )
                    state.candidates.forEach { candidate ->
                        DropdownMenuItem(
                            text = { Text(candidate.label, maxLines = 2, overflow = TextOverflow.Ellipsis) },
                            enabled = !locked,
                            onClick = { onChoose(candidate.id, null) },
                            trailingIcon = { if (pinned == candidate.id) Icon(Icons.Default.Check, null) },
                            modifier = Modifier.testTag("article-machine-" + candidate.id),
                        )
                    }
                    if (selected != null && selected.roots.isNotEmpty()) {
                        TextButton(onClick = {
                            analysis.browser.open(selected.id, selected.roots, project)
                        }, enabled = !locked, modifier = Modifier.testTag("article-project")) {
                            Text(stringResource(R.string.article_project, selected.label))
                        }
                    }
                }
            }
            if (expanded || selected == null || state.error != null) {
                TextButton(onClick = analysis::refresh, enabled = !locked) {
                    Text(stringResource(R.string.article_refresh))
                }
            }
        }
        val issue = when {
            ticket != null && !locked && activeHub -> R.string.article_delivery
            state.error == AnalysisError.Discovery -> R.string.article_discovery
            state.error == AnalysisError.Unavailable -> R.string.article_unavailable
            state.error == AnalysisError.Spawn -> R.string.article_spawn
            else -> null
        }
        if (issue != null) Text(stringResource(issue), color = MaterialTheme.colorScheme.error)
    }
    if (browser.open) RemoteDirectoryBrowserSheet(
        state = browser,
        onDismiss = analysis.browser::close,
        onNavigate = analysis.browser::navigate,
        onNavigateEntry = analysis.browser::navigateEntry,
        onNavigateUp = analysis.browser::navigateUp,
        onRefresh = analysis.browser::refresh,
        onIncludeHiddenChange = analysis.browser::setIncludeHidden,
        onSelect = {
            onChoose(selected?.id, it)
            expanded = false
            analysis.browser.close()
        },
    )
}
