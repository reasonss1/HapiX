package app.hapi.companion.feature.sessions

import androidx.compose.animation.core.animateFloatAsState
import androidx.compose.animation.core.snap
import androidx.compose.animation.core.tween
import androidx.compose.foundation.background
import androidx.compose.foundation.gestures.detectHorizontalDragGestures
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.width
import androidx.compose.material3.AlertDialog
import androidx.compose.material3.Icon
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.Text
import androidx.compose.material3.TextButton
import androidx.compose.runtime.Composable
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableFloatStateOf
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clipToBounds
import androidx.compose.ui.graphics.graphicsLayer
import androidx.compose.ui.input.pointer.pointerInput
import androidx.compose.ui.platform.LocalDensity
import androidx.compose.ui.platform.testTag
import androidx.compose.ui.res.painterResource
import androidx.compose.ui.res.stringResource
import androidx.compose.ui.unit.dp
import app.hapi.companion.R
import kotlin.math.abs

/** Only a deliberate left drag can request confirmation. The row never dismisses itself. */
@Composable
internal fun SwipeArchiveRow(row: SessionRowUi, onArchive: ((String) -> Unit)?, content: @Composable () -> Unit) {
    val enabled = onArchive != null && row.summary.canArchiveTopic()
    var confirming by remember(row.id, enabled) { mutableStateOf(false) }
    var reveal by remember(row.id, enabled) { mutableFloatStateOf(0f) }
    val threshold = with(LocalDensity.current) { 72.dp.toPx() }
    val offset by animateFloatAsState(
        reveal, animationSpec = if (reveal == 0f) tween(155) else snap(), label = "archive-swipe",
    )
    Box(
        Modifier.fillMaxWidth().clipToBounds().pointerInput(row.id, enabled, threshold) {
            var originY = 0f
            var vertical = 0f
            var travel = 0f
            detectHorizontalDragGestures(
                onDragStart = {
                    originY = it.y
                    vertical = 0f
                    travel = 0f
                },
                onHorizontalDrag = { change, dx ->
                    // Also consume right drags so lifting inside the row cannot open it.
                    change.consume()
                    travel -= dx
                    vertical = maxOf(vertical, abs(change.position.y - originY))
                    if (enabled) reveal = travel.coerceIn(0f, threshold)
                },
                onDragCancel = { reveal = 0f },
                onDragEnd = {
                    reveal = 0f
                    if (enabled && travel >= threshold && travel >= 2 * vertical) confirming = true
                },
            )
        },
    ) {
        Box(Modifier.graphicsLayer { translationX = -offset }) { content() }
        if (enabled && offset > 0f) {
            Box(
                Modifier.matchParentSize().graphicsLayer { translationX = size.width - offset }
                    .background(if (reveal >= threshold) MaterialTheme.colorScheme.primary else MaterialTheme.colorScheme.surfaceVariant),
                contentAlignment = Alignment.CenterStart,
            ) {
                Box(Modifier.width(72.dp), contentAlignment = Alignment.Center) {
                    Icon(
                        painterResource(R.drawable.ic_archive), null,
                        tint = if (reveal >= threshold) MaterialTheme.colorScheme.onPrimary else MaterialTheme.colorScheme.onSurfaceVariant,
                    )
                }
            }
        }
    }
    if (confirming && enabled) {
        ArchiveConfirmation(
            title = row.title,
            dismiss = { confirming = false },
            confirm = {
                if (confirming) {
                    confirming = false
                    onArchive?.invoke(row.id)
                }
            },
        )
    }
}

@Composable
internal fun ArchiveConfirmation(title: String, dismiss: () -> Unit, confirm: () -> Unit) {
    AlertDialog(
        onDismissRequest = dismiss,
        title = { Text(stringResource(R.string.sessions_archive_title)) },
        text = { Text(stringResource(R.string.sessions_archive_message, title)) },
        dismissButton = { TextButton(onClick = dismiss) { Text(stringResource(R.string.sessions_cancel)) } },
        confirmButton = {
            TextButton(onClick = confirm, modifier = Modifier.testTag("session-confirm-archive")) {
                Text(stringResource(R.string.sessions_action_archive), color = MaterialTheme.colorScheme.error)
            }
        },
    )
}
