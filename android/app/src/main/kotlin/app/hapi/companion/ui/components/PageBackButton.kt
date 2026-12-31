package app.hapi.companion.ui.components

import androidx.compose.foundation.layout.size
import androidx.compose.material3.Icon
import androidx.compose.material3.IconButton
import androidx.compose.runtime.Composable
import androidx.compose.ui.Modifier
import androidx.compose.ui.platform.testTag
import androidx.compose.ui.res.painterResource
import androidx.compose.ui.res.stringResource
import androidx.compose.ui.unit.dp
import androidx.lifecycle.Lifecycle
import androidx.lifecycle.compose.LocalLifecycleOwner
import app.hapi.companion.R

/** Keep the compact chevron's touch target large. Ignore taps on a page already sliding out. */
@Composable
internal fun PageBackButton(onBack: () -> Unit, label: Int, enabled: Boolean = true) {
    val lifecycle = LocalLifecycleOwner.current.lifecycle
    IconButton(
        onClick = { if (lifecycle.currentState.isAtLeast(Lifecycle.State.RESUMED)) onBack() },
        enabled = enabled,
        modifier = Modifier.size(48.dp).testTag("page-back"),
    ) {
        Icon(painterResource(R.drawable.ic_page_back), contentDescription = stringResource(label))
    }
}
