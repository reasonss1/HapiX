package app.hapi.companion.ui.components

import androidx.compose.material.icons.Icons
import androidx.compose.material.icons.filled.Settings
import androidx.compose.material3.Icon
import androidx.compose.runtime.Composable
import androidx.compose.ui.Modifier

@Composable
internal fun SettingsIcon(contentDescription: String? = null, modifier: Modifier = Modifier) {
    Icon(Icons.Filled.Settings, contentDescription = contentDescription, modifier = modifier)
}
