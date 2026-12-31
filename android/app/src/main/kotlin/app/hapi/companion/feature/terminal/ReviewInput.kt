package app.hapi.companion.feature.terminal

import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.heightIn
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.verticalScroll
import androidx.compose.material3.*
import androidx.compose.runtime.Composable
import androidx.compose.ui.Modifier
import androidx.compose.ui.platform.testTag
import androidx.compose.ui.res.stringResource
import androidx.compose.ui.text.font.FontFamily
import androidx.compose.ui.unit.dp
import app.hapi.companion.R

@Composable
internal fun ReviewInput(text: String, cancel: () -> Unit, confirm: () -> Unit) {
    AlertDialog(
        onDismissRequest = cancel,
        title = { Text(stringResource(R.string.terminal_review)) },
        text = {
            Column {
                Text(stringResource(R.string.terminal_review_body))
                Text(
                    visibleTerminalText(text), Modifier.heightIn(max = 230.dp).verticalScroll(rememberScrollState()),
                    fontFamily = FontFamily.Monospace,
                )
            }
        },
        confirmButton = {
            TextButton(onClick = confirm, modifier = Modifier.testTag("terminal-confirm")) {
                Text(stringResource(R.string.terminal_command_run))
            }
        },
        dismissButton = {
            TextButton(onClick = cancel, modifier = Modifier.testTag("terminal-cancel")) {
                Text(stringResource(R.string.chat_cancel))
            }
        },
    )
}
