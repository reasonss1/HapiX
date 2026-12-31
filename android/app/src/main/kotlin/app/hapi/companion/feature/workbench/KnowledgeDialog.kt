package app.hapi.companion.feature.workbench

import androidx.compose.foundation.horizontalScroll
import androidx.compose.foundation.layout.*
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.verticalScroll
import androidx.compose.material3.*
import androidx.compose.runtime.*
import androidx.compose.ui.Modifier
import androidx.compose.ui.platform.LocalUriHandler
import androidx.compose.ui.platform.testTag
import androidx.compose.ui.res.stringResource
import androidx.compose.ui.unit.dp
import androidx.lifecycle.Lifecycle
import androidx.lifecycle.compose.LocalLifecycleOwner
import androidx.lifecycle.repeatOnLifecycle
import app.hapi.companion.R
import app.hapi.companion.di.HubGraph
import kotlinx.coroutines.launch

@Composable
internal fun rememberKnowledgeDialog(hub: HubGraph): (String, String) -> Unit = key(hub) {
    var selected by remember { mutableStateOf<Pair<String, String>?>(null) }
    selected?.let { (id, title) ->
        val api = hub.session.api
        val controller = remember(id) {
            KnowledgeController({ api.knowledgeStatus(id) }, { api.saveKnowledge(id, it) })
        }
        key(id) { KnowledgeDialog(controller, title) { selected = null } }
    }
    val show: (String, String) -> Unit = { id, title -> selected = id to title }
    show
}

@Composable
internal fun KnowledgeDialog(controller: KnowledgeController, title: String, close: () -> Unit) {
    val form by controller.state.collectAsState()
    val status = form.status
    val scope = rememberCoroutineScope()
    val owner = LocalLifecycleOwner.current
    val handler = LocalUriHandler.current
    LaunchedEffect(owner, controller) {
        owner.lifecycle.repeatOnLifecycle(Lifecycle.State.RESUMED) { controller.observe() }
    }
    val request = form.request
    var confirming by remember(request, form.destination, status?.latest?.id) { mutableStateOf(false) }
    var choosing by remember { mutableStateOf(false) }
    val cancel = { if (confirming) confirming = false else if (!form.busy) close() }
    KnowledgePage(
        onDismissRequest = cancel,
        title = { Text(stringResource(R.string.knowledge_title)) },
        text = {
            Column(Modifier.verticalScroll(rememberScrollState()), verticalArrangement = Arrangement.spacedBy(8.dp)) {
                Text(title, style = MaterialTheme.typography.titleSmall, maxLines = 2)
                when {
                    form.error -> {
                        Text(stringResource(R.string.knowledge_error))
                        TextButton(onClick = { scope.launch { controller.refresh() } }) { Text(stringResource(R.string.chat_retry)) }
                    }
                    status == null -> CircularProgressIndicator()
                    confirming -> {
                        Text(form.destination?.name.orEmpty() + " → " + form.project.trim(), color = MaterialTheme.colorScheme.primary)
                        Text(stringResource(R.string.knowledge_info))
                    }
                    else -> {
                        status.latest?.let { receipt ->
                            val state = when (receipt.state) {
                                "writing" -> R.string.knowledge_writing
                                "offline" -> R.string.knowledge_offline
                                "done" -> R.string.knowledge_done
                                "failed" -> R.string.knowledge_failed
                                else -> R.string.knowledge_waiting
                            }
                            Text(stringResource(state) + " · " + receipt.project, style = MaterialTheme.typography.titleSmall)
                            receipt.links.filter { safeNoteLink(it.url) }.forEach { link ->
                                TextButton(onClick = { runCatching { handler.openUri(link.url) } }) { Text(link.title + " ↗") }
                            }
                        }
                        if (!status.available || status.readOnly || status.books.isEmpty() || status.revision.isNullOrBlank()) {
                            Text(stringResource(R.string.knowledge_unavailable))
                        } else if (!form.submitted && status.latest?.working != true) {
                            Box {
                                OutlinedButton(onClick = { choosing = true }, enabled = !form.busy) {
                                    Text((form.destination?.name ?: stringResource(R.string.knowledge_book)) + " ▾")
                                }
                                DropdownMenu(expanded = choosing, onDismissRequest = { choosing = false }) {
                                    status.books.forEach { book ->
                                        DropdownMenuItem(text = { Text(book.name) }, onClick = {
                                            controller.select(book.id)
                                            choosing = false
                                        })
                                    }
                                }
                            }
                            OutlinedTextField(
                                value = form.project, onValueChange = controller::edit, enabled = !form.busy,
                                label = { Text(stringResource(R.string.knowledge_project)) }, singleLine = true,
                                isError = form.project.isNotBlank() && !validProject(form.project),
                            )
                            Row(Modifier.horizontalScroll(rememberScrollState())) {
                                status.projects.filter(::validProject).take(10).forEach { project ->
                                    TextButton(onClick = { controller.edit(project) }) { Text(project) }
                                }
                            }
                            Text(stringResource(R.string.knowledge_info))
                        }
                        if (form.busy) LinearProgressIndicator()
                    }
                }
            }
        },
        confirmButton = {
            if (request != null) {
                Button(onClick = {
                    if (!confirming) confirming = true
                    else {
                        confirming = false
                        scope.launch { controller.submit(request) }
                    }
                }, modifier = Modifier.testTag(if (confirming) "knowledge-submit" else "knowledge-review")) {
                    Text(stringResource(if (confirming) R.string.knowledge_submit else R.string.knowledge_check))
                }
            }
        },
        dismissButton = {
            TextButton(onClick = cancel, enabled = !form.busy, modifier = Modifier.testTag("knowledge-cancel")) {
                Text(stringResource(if (confirming) R.string.chat_cancel else R.string.files_image_viewer_close))
            }
        },
    )
}

@Composable
private fun KnowledgePage(
    onDismissRequest: () -> Unit,
    title: @Composable () -> Unit,
    text: @Composable () -> Unit,
    confirmButton: @Composable () -> Unit,
    dismissButton: @Composable () -> Unit,
) {
    androidx.compose.ui.window.Dialog(onDismissRequest = onDismissRequest,
        properties = androidx.compose.ui.window.DialogProperties(usePlatformDefaultWidth = false)) {
        Surface(Modifier.fillMaxSize()) {
            Column(Modifier.fillMaxSize().safeDrawingPadding().imePadding().padding(horizontal = 22.dp, vertical = 12.dp)) {
                ProvideTextStyle(MaterialTheme.typography.titleLarge, title)
                Spacer(Modifier.height(18.dp))
                Box(Modifier.weight(1f).fillMaxWidth()) { text() }
                Row(Modifier.fillMaxWidth(), horizontalArrangement = Arrangement.SpaceBetween) {
                    dismissButton()
                    confirmButton()
                }
            }
        }
    }
}
