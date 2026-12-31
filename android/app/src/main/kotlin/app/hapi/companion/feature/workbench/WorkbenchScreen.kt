package app.hapi.companion.feature.workbench

import androidx.compose.foundation.clickable
import androidx.compose.foundation.layout.*
import androidx.compose.foundation.lazy.LazyColumn
import androidx.compose.foundation.lazy.items
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.verticalScroll
import androidx.compose.material3.*
import androidx.compose.runtime.*
import androidx.compose.runtime.saveable.rememberSaveable
import androidx.compose.ui.Modifier
import androidx.compose.ui.platform.testTag
import androidx.compose.ui.res.stringResource
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.dp
import androidx.lifecycle.Lifecycle
import androidx.lifecycle.compose.LocalLifecycleOwner
import androidx.lifecycle.repeatOnLifecycle
import app.hapi.companion.R
import app.hapi.companion.ui.components.PageBackButton
import app.hapi.companion.di.HubGraph
import app.hapi.companion.feature.sessions.SessionListViewModel
import app.hapi.companion.feature.sessions.SessionPresence
import app.hapi.companion.feature.sessions.articleGroup
import app.hapi.data.api.*
import app.hapi.protocol.wire.SessionSummary
import kotlinx.coroutines.CancellationException
import kotlinx.coroutines.launch

internal class DeskTopics(sessions: List<SessionSummary>) {
    private val ordered = sessions.sortedByDescending { it.updatedAt }
    val attention = ordered.filter { item ->
        item.pendingRequestsCount > 0 ||
            item.metadata?.lastModelError?.let { !it.recovered && it.acknowledgedAt == null } == true
    }
    val running = ordered.filter { SessionPresence.of(it).pulses }
    val articles = ordered.filter { articleGroup(it.metadata?.path) != null }
}

@OptIn(ExperimentalMaterial3Api::class)
@Composable
internal fun WorkbenchScreen(hub: HubGraph, back: () -> Unit, open: (String) -> Unit, devices: () -> Unit) = key(hub) {
    var tab by rememberSaveable { mutableIntStateOf(0) }
    Scaffold(topBar = {
        TopAppBar(
            title = { Text(stringResource(R.string.desk_title)) },
            navigationIcon = {
                PageBackButton(back, R.string.files_back)
            },
        )
    }) { padding ->
        Column(Modifier.fillMaxSize().padding(padding)) {
            TabRow(selectedTabIndex = tab) {
                listOf(R.string.desk_overview, R.string.home_articles, R.string.desk_tasks).forEachIndexed { index, res ->
                    Tab(selected = index == tab, onClick = { tab = index }, text = { Text(stringResource(res)) })
                }
            }
            if (tab == 2) Tasks(hub.session.api, open) else {
                val sessions by hub.sessionStore.sessions.collectAsState()
                val machines by hub.machineStore.machines.collectAsState()
                val topics = remember(sessions) { DeskTopics(sessions) }
                val owner = LocalLifecycleOwner.current
                var failed by remember { mutableStateOf(false) }
                var retry by remember { mutableIntStateOf(0) }
                LaunchedEffect(owner, retry) {
                    owner.lifecycle.repeatOnLifecycle(Lifecycle.State.RESUMED) {
                        failed = false
                        listOf<suspend () -> Unit>(hub.sessionStore::refresh, hub.machineStore::refresh).forEach { refresh ->
                            launch {
                                try {
                                    refresh()
                                } catch (e: CancellationException) {
                                    throw e
                                } catch (_: Exception) {
                                    failed = true
                                }
                            }
                        }
                    }
                }
                key(tab) {
                    LazyColumn(Modifier.fillMaxSize(), contentPadding = PaddingValues(22.dp)) {
                        if (failed) item { Failure { retry++ } }
                        if (tab == 0) {
                            item {
                                FilledTonalButton(onClick = devices, modifier = Modifier.fillMaxWidth()) {
                                    Text(stringResource(R.string.desk_online) + "   " + machines.count { it.active } + " / " + machines.size + "   ›")
                                }
                            }
                            item { Section(R.string.desk_attention, topics.attention.size) }
                            items(topics.attention, key = { "attention-" + it.id }) {
                                TopicRow(it, open, if (it.pendingRequestsCount == 0) R.string.desk_error else R.string.desk_review)
                            }
                            item { Section(R.string.desk_running, topics.running.size) }
                            items(topics.running, key = { "running-" + it.id }) { TopicRow(it, open) }
                        } else {
                            item { Text(stringResource(R.string.desk_articles), style = MaterialTheme.typography.bodySmall) }
                            item { Section(R.string.home_articles, topics.articles.size) }
                            items(topics.articles, key = { it.id }) { TopicRow(it, open) }
                        }
                    }
                }
            }
        }
    }
}

@Composable
private fun Section(label: Int, count: Int) {
    Text(stringResource(label) + " · " + count, Modifier.padding(top = 18.dp, bottom = 8.dp),
        style = MaterialTheme.typography.titleMedium)
    if (count == 0) Text(stringResource(R.string.desk_empty), color = MaterialTheme.colorScheme.onSurfaceVariant)
}

@Composable
private fun TopicRow(item: SessionSummary, open: (String) -> Unit, label: Int? = null) {
    Column(Modifier.fillMaxWidth().clickable { open(item.id) }.padding(vertical = 12.dp)) {
        Text(SessionListViewModel.sessionTitle(item), maxLines = 2, overflow = TextOverflow.Ellipsis)
        val progress = item.todoProgress
        val status = when {
            label != null -> stringResource(label)
            SessionPresence.of(item).pulses -> stringResource(R.string.desk_running)
            else -> ""
        }
        val details = listOfNotNull(
            status.takeIf { it.isNotEmpty() },
            item.pendingRequestsCount.takeIf { label != null && it > 0 }?.toString(),
            progress?.let { it.completed.toString() + " / " + it.total },
        )
        if (details.isNotEmpty()) Text(details.joinToString(" · "), color = MaterialTheme.colorScheme.primary,
            style = MaterialTheme.typography.labelMedium)
    }
    HorizontalDivider()
}

@Composable
private fun Failure(retry: () -> Unit) {
    Text(stringResource(R.string.desk_failed))
    TextButton(onClick = retry) { Text(stringResource(R.string.chat_retry)) }
}

@Composable
internal fun Tasks(api: HapiApi, open: (String) -> Unit) {
    var lists by remember { mutableStateOf<List<DeskList>?>(null) }
    var selected by remember { mutableStateOf<DeskList?>(null) }
    var unavailable by remember { mutableStateOf(false) }
    var failed by remember { mutableStateOf(false) }
    var retry by remember { mutableIntStateOf(0) }
    var menu by remember { mutableStateOf(false) }
    LaunchedEffect(api, retry) {
        failed = false
        try {
            unavailable = !api.deskAvailability().available
            if (!unavailable) {
                val fetched = api.deskLists().lists
                lists = fetched
                selected = fetched.firstOrNull()
            }
        } catch (e: CancellationException) {
            throw e
        } catch (_: Exception) {
            failed = true
        }
    }
    Column(Modifier.fillMaxSize().padding(horizontal = 22.dp, vertical = 12.dp)) {
        when {
            unavailable -> Text(stringResource(R.string.desk_unavailable))
            failed -> Failure { retry++ }
            lists == null -> CircularProgressIndicator()
            selected == null -> Text(stringResource(R.string.desk_empty))
            else -> selected?.let { current ->
                Box {
                    OutlinedButton(onClick = { menu = true }, modifier = Modifier.testTag("task-list")) {
                        Text(current.displayName + " ▾", maxLines = 1)
                    }
                    DropdownMenu(expanded = menu, onDismissRequest = { menu = false }) {
                        lists.orEmpty().forEach { option ->
                            DropdownMenuItem(text = { Text(option.displayName) }, onClick = {
                                selected = option
                                menu = false
                            })
                        }
                    }
                }
                key(current.id) { TaskList(api, current.id, open) }
            }
        }
    }
}

@Composable
private fun TaskList(api: HapiApi, list: String, open: (String) -> Unit) {
    var tasks by remember { mutableStateOf(emptyList<DeskTask>()) }
    var next by remember { mutableStateOf<String?>(null) }
    var request by remember { mutableIntStateOf(0) }
    var failed by remember { mutableStateOf(false) }
    var loading by remember { mutableStateOf(true) }
    var selection by remember { mutableStateOf<DeskTask?>(null) }
    LaunchedEffect(request) {
        failed = false
        loading = true
        try {
            val page = api.deskPage(list, next)
            tasks = (tasks + page.tasks).distinctBy { it.id }
            next = page.nextCursor?.takeIf { it.isNotBlank() && it != next }
        } catch (e: CancellationException) {
            throw e
        } catch (_: Exception) {
            failed = true
        } finally {
            loading = false
        }
    }
    LazyColumn {
        items(tasks, key = { it.id }) { task ->
            Column(Modifier.fillMaxWidth().clickable { selection = task }.padding(vertical = 14.dp)) {
                Text(task.title)
                val progress = task.assignment?.progress
                val status = if (task.status == "completed") R.string.desk_finished else R.string.desk_pending
                val info = listOfNotNull(stringResource(status), task.dueDateTime?.dateTime?.take(10),
                    progress?.let { it.completed.toString() + "/" + it.total })
                Text(info.joinToString(" · "), style = MaterialTheme.typography.labelMedium, color = MaterialTheme.colorScheme.primary)
            }
            HorizontalDivider()
        }
        item {
            when {
                failed -> Failure { request++ }
                loading -> CircularProgressIndicator()
                next != null -> TextButton(onClick = { request++ }) { Text(stringResource(R.string.desk_more)) }
                tasks.isEmpty() -> Text(stringResource(R.string.desk_empty))
            }
        }
    }
    selection?.let { task ->
        var detail by remember(task) { mutableStateOf<DeskDetail?>(null) }
        var error by remember(task) { mutableStateOf(false) }
        LaunchedEffect(task) {
            try {
                detail = api.deskDetail(list, task.id)
            } catch (e: CancellationException) {
                throw e
            } catch (_: Exception) {
                error = true
            }
        }
        val full = detail?.task ?: task
        val assignment = full.assignment
        val target = assignment?.attentionSessionId ?: assignment?.sessionId
        AlertDialog(
            onDismissRequest = { selection = null },
            title = { Text(full.title, maxLines = 3, overflow = TextOverflow.Ellipsis) },
            text = {
                Column(Modifier.verticalScroll(rememberScrollState()), verticalArrangement = Arrangement.spacedBy(10.dp)) {
                    if (error) Text(stringResource(R.string.desk_failed)) else if (detail == null) LinearProgressIndicator()
                    full.body?.let { Text(it) }
                    full.checklist.forEach { Text((if (it.isChecked) "✓  " else "○  ") + it.displayName) }
                    assignment?.progress?.current?.let { Text(it) }
                    (listOfNotNull(assignment?.result) + detail?.results.orEmpty().map { it.text }).distinct().forEach { Text(it) }
                }
            },
            confirmButton = {
                if (!target.isNullOrBlank()) TextButton(onClick = { selection = null; open(target) }) {
                    Text(stringResource(R.string.desk_session))
                }
            },
            dismissButton = {
                TextButton(onClick = { selection = null }) { Text(stringResource(R.string.files_image_viewer_close)) }
            },
        )
    }
}
