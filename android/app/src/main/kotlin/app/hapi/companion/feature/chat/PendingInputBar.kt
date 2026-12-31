package app.hapi.companion.feature.chat

import androidx.compose.foundation.clickable
import androidx.compose.foundation.layout.*
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.foundation.verticalScroll
import androidx.compose.material.icons.Icons
import androidx.compose.material.icons.automirrored.filled.KeyboardArrowLeft
import androidx.compose.material.icons.automirrored.filled.KeyboardArrowRight
import androidx.compose.material.icons.filled.Close
import androidx.compose.material.icons.filled.KeyboardArrowUp
import androidx.compose.material3.*
import androidx.compose.runtime.*
import androidx.compose.runtime.saveable.rememberSaveable
import androidx.compose.runtime.saveable.rememberSaveableStateHolder
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.platform.testTag
import androidx.compose.ui.res.painterResource
import androidx.compose.ui.res.stringResource
import androidx.compose.ui.semantics.Role
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.dp
import app.hapi.companion.R
import app.hapi.companion.feature.chat.blocks.PendingPermissionFooter
import app.hapi.companion.feature.chat.blocks.ToolCallBody
import app.hapi.companion.feature.chat.blocks.isPlanProposalTool
import app.hapi.companion.feature.chat.blocks.isQuestionDetailsTool
import app.hapi.companion.feature.chat.blocks.questionToolDetails
import app.hapi.companion.feature.chat.blocks.toolPresentationName
import app.hapi.protocol.chat.ChatToolCall
import app.hapi.protocol.chat.ToolPermission
import app.hapi.protocol.chat.ToolState
import app.hapi.protocol.wire.AgentState

/** Session summaries are capped. Use the live request map, keyed by the approval route id. */
internal fun pendingInputs(
    state: AgentState?,
    overrides: Map<String, PermissionRowOverride>,
): List<ChatToolCall> = state?.requests.orEmpty().mapNotNull { (id, request) ->
    if (id.isBlank() || state?.completedRequests?.containsKey(id) == true ||
        overrides[id] == PermissionRowOverride.AlreadyHandled
    ) return@mapNotNull null
    val name = when (val tool = toolPresentationName(request.tool)) {
        "cursor_ask_question" -> "CursorAskQuestion"
        else -> tool
    }
    if (!isQuestionDetailsTool(name) && !isPlanProposalTool(name)) return@mapNotNull null
    ChatToolCall(
        id = id, name = name, state = ToolState.PENDING, input = request.arguments,
        createdAt = request.createdAt ?: 0, description = null,
        permission = ToolPermission(id, "pending", createdAt = request.createdAt, presence = ToolPermission.PENDING_KEYS),
    )
}.sortedWith(compareBy({ it.createdAt }, { it.id }))

/** Always reachable above the composer. Opening or closing the sheet never resolves a request. */
@OptIn(ExperimentalMaterial3Api::class)
@Composable
internal fun PendingInputBar(
    sessionId: String,
    requests: List<ChatToolCall>,
    interactions: ChatInteractions,
    basePath: String?,
) {
    if (requests.isEmpty()) return
    key(sessionId) {
        var expanded by rememberSaveable { mutableStateOf(false) }
        var selectedId by rememberSaveable { mutableStateOf(requests.first().id) }
        val index = requests.indexOfFirst { it.id == selectedId }.coerceAtLeast(0)
        val current = requests[index]
        val holder = rememberSaveableStateHolder()
        val ids = requests.map { it.id }
        var lastIds by rememberSaveable { mutableStateOf(arrayListOf<String>()) }
        LaunchedEffect(ids) {
            (lastIds - ids.toSet()).forEach(holder::removeState)
            lastIds = ArrayList(ids)
            if (selectedId !in ids) selectedId = ids.first()
        }
        val title = stringResource(R.string.sessions_badge_needs_input)
        val preview = remember(current) {
            questionToolDetails(current).questions.firstOrNull()?.question?.trim()?.replace('\n', ' ')
        }
        Surface(
            color = MaterialTheme.colorScheme.tertiaryContainer,
            contentColor = MaterialTheme.colorScheme.onTertiaryContainer,
            shape = RoundedCornerShape(14.dp),
            modifier = Modifier.fillMaxWidth().padding(horizontal = 14.dp, vertical = 3.dp),
        ) {
            Row(
                Modifier.fillMaxWidth().testTag("pending-input-bar")
                    .clickable(role = Role.Button) { expanded = true }
                    .heightIn(min = 48.dp).padding(horizontal = 12.dp),
                verticalAlignment = Alignment.CenterVertically,
                horizontalArrangement = Arrangement.spacedBy(8.dp),
            ) {
                Icon(painterResource(R.drawable.ic_help_outline), null, Modifier.size(18.dp))
                Text("$title · ${requests.size}", style = MaterialTheme.typography.labelLarge)
                Text(
                    preview?.takeIf { it.isNotBlank() } ?: stringResource(
                        if (isPlanProposalTool(current.name)) R.string.tool_plan_proposal else R.string.chat_question_awaiting,
                    ),
                    modifier = Modifier.weight(1f), style = MaterialTheme.typography.bodySmall,
                    maxLines = 1, overflow = TextOverflow.Ellipsis,
                )
                Icon(Icons.Filled.KeyboardArrowUp, null)
            }
        }
        if (expanded) {
            ModalBottomSheet(
                onDismissRequest = { expanded = false },
                sheetState = rememberModalBottomSheetState(skipPartiallyExpanded = true),
            ) {
                Row(
                    Modifier.fillMaxWidth().padding(start = 16.dp, end = 6.dp),
                    verticalAlignment = Alignment.CenterVertically,
                ) {
                    Text(title, Modifier.weight(1f), style = MaterialTheme.typography.titleMedium)
                    if (requests.size > 1) {
                        IconButton(
                            enabled = index > 0, onClick = { selectedId = requests[index - 1].id },
                            modifier = Modifier.testTag("pending-input-previous"),
                        ) {
                            Icon(Icons.AutoMirrored.Filled.KeyboardArrowLeft, stringResource(R.string.chat_question_previous))
                        }
                        Text("${index + 1}/${requests.size}", style = MaterialTheme.typography.labelLarge)
                        IconButton(
                            enabled = index < requests.lastIndex, onClick = { selectedId = requests[index + 1].id },
                            modifier = Modifier.testTag("pending-input-next"),
                        ) {
                            Icon(Icons.AutoMirrored.Filled.KeyboardArrowRight, stringResource(R.string.chat_question_next))
                        }
                    }
                    IconButton(onClick = { expanded = false }, modifier = Modifier.testTag("pending-input-close")) {
                        Icon(Icons.Filled.Close, stringResource(R.string.chat_message_details_close))
                    }
                }
                HorizontalDivider()
                holder.SaveableStateProvider(current.id) {
                    Column(
                        Modifier.fillMaxWidth().weight(1f, fill = false)
                            .imePadding().verticalScroll(rememberScrollState()).padding(bottom = 12.dp),
                    ) {
                        // A plan must show the proposal with its own approval controls.
                        val plan = isPlanProposalTool(current.name)
                        if (plan) ToolCallBody(current, basePath, Modifier.padding(16.dp))
                        PendingPermissionFooter(
                            tool = current, requestId = current.id, flavor = interactions.flavor,
                            override = interactions.permissionOverrides[current.id],
                            onAction = interactions.resolvePermission,
                            modifier = if (plan) Modifier.padding(horizontal = 16.dp) else Modifier,
                        )
                    }
                }
            }
        }
    }
}
