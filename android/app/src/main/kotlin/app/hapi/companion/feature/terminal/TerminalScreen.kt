package app.hapi.companion.feature.terminal

import androidx.compose.foundation.background
import androidx.compose.foundation.horizontalScroll
import androidx.compose.foundation.verticalScroll
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.gestures.detectTapGestures
import androidx.compose.ui.focus.FocusRequester
import androidx.compose.ui.focus.focusRequester
import androidx.compose.ui.input.pointer.pointerInput
import androidx.compose.ui.platform.LocalSoftwareKeyboardController
import androidx.compose.ui.platform.testTag
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.PaddingValues
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.height
import androidx.compose.foundation.layout.heightIn
import androidx.compose.foundation.layout.imePadding
import androidx.compose.foundation.layout.navigationBarsPadding
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.lazy.LazyColumn
import androidx.compose.foundation.lazy.rememberLazyListState
import androidx.compose.foundation.shape.CircleShape
import androidx.compose.foundation.text.KeyboardActions
import androidx.compose.foundation.text.KeyboardOptions
import androidx.compose.material.icons.Icons
import androidx.compose.material.icons.automirrored.filled.Send
import androidx.compose.material3.Button
import androidx.compose.material3.ButtonDefaults
import androidx.compose.material3.ExperimentalMaterial3Api
import androidx.compose.material3.Icon
import androidx.compose.material3.IconButton
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.OutlinedButton
import androidx.compose.material3.OutlinedTextField
import androidx.compose.material3.Scaffold
import androidx.compose.material3.Surface
import androidx.compose.material3.Text
import androidx.compose.material3.TextButton
import androidx.compose.material3.TopAppBar
import androidx.compose.runtime.Composable
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.collectAsState
import androidx.compose.runtime.derivedStateOf
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.saveable.rememberSaveable
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.layout.onSizeChanged
import androidx.compose.ui.platform.LocalClipboardManager
import androidx.compose.ui.platform.LocalDensity
import androidx.compose.ui.res.stringResource
import androidx.compose.ui.semantics.contentDescription
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.text.AnnotatedString
import androidx.compose.ui.text.SpanStyle
import androidx.compose.ui.text.TextStyle
import androidx.compose.ui.text.buildAnnotatedString
import androidx.compose.ui.text.font.FontFamily
import androidx.compose.ui.text.font.FontStyle
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.input.ImeAction
import androidx.compose.ui.text.rememberTextMeasurer
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.text.style.TextDecoration
import androidx.compose.ui.unit.IntSize
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.sp
import app.hapi.companion.R
import app.hapi.companion.ui.components.PageBackButton
import app.hapi.companion.ui.theme.ReadingColumn
import app.hapi.companion.ui.theme.hapi

/** Font ladder mirrored from the web `useTerminalFontSize` (sp instead of px). */
private val TERMINAL_FONT_SIZES = intArrayOf(9, 11, 13, 15, 17)

/**
 * Connected-dot color, shared with the chat-embedded agent PTY panel: the
 * web indicator's emerald, as the presence green `SessionListScreen` uses for
 * live sessions. Connecting is `hapi.warning`, idle/error the theme hint.
 */
internal val TerminalConnectedColor = Color(0xFF34C759)

/**
 * Interactive remote terminal: monospace grid rendering of the
 * emulator snapshot, connection status chrome, and the web compact-control
 * input area (command box; Direct mode's typing target + quick-key pages
 * with sticky Ctrl/Alt — the typing target is the IME/hardware-key input
 * surface the grid itself cannot be).
 */
@OptIn(ExperimentalMaterial3Api::class)
@Composable
internal fun TerminalScreen(
    viewModel: TerminalViewModel,
    onBack: () -> Unit,
    modifier: Modifier = Modifier,
) {
    val state by viewModel.uiState.collectAsState()
    val focus = remember { FocusRequester() }
    val keyboard = LocalSoftwareKeyboardController.current
    Scaffold(
        modifier = modifier.fillMaxSize(),
        topBar = {
            TerminalTopBar(
                subtitle = state.session.subtitle ?: viewModel.sessionId,
                status = state.status,
                fontSizeSp = state.fontSizeSp,
                onStepFont = viewModel::stepFont,
                onBack = onBack,
            )
        },
        bottomBar = {
            ReadingColumn {
                TerminalInputArea(
                    state = state,
                    onWrite = viewModel::write,
                    focus = focus,
                    modifier = Modifier
                        .fillMaxWidth()
                        .navigationBarsPadding()
                        .imePadding(),
                )
            }
        },
    ) { padding ->
        Column(
            modifier = Modifier
                .fillMaxSize()
                .padding(padding),
        ) {
            TerminalBanners(state = state, onRetry = viewModel::retry)
            if (state.session.supported) {
                TerminalGrid(
                    state = state,
                    onGridMeasured = viewModel::onGridMeasured,
                    modifier = Modifier.pointerInput(state.status, state.session.active) {
                        if (state.status == TerminalStatus.Connected && state.session.active) {
                            detectTapGestures(onTap = { focus.requestFocus(); keyboard?.show() })
                        }
                    }
                        .fillMaxWidth()
                        .weight(1f),
                )
            } else {
                UnsupportedBody(modifier = Modifier.weight(1f))
            }
        }
    }
}

// ------------------------------------------------------------------ top bar --

@OptIn(ExperimentalMaterial3Api::class)
@Composable
private fun TerminalTopBar(
    subtitle: String,
    status: TerminalStatus,
    fontSizeSp: Int,
    onStepFont: (up: Boolean) -> Unit,
    onBack: () -> Unit,
) {
    TopAppBar(
        navigationIcon = {
            PageBackButton(onBack, R.string.chat_back)
        },
        title = {
            Column {
                Text(stringResource(R.string.terminal_title), style = MaterialTheme.typography.titleMedium)
                Text(
                    subtitle,
                    style = MaterialTheme.typography.labelSmall,
                    color = MaterialTheme.colorScheme.onSurfaceVariant,
                    maxLines = 1,
                    overflow = TextOverflow.Ellipsis,
                )
            }
        },
        actions = {
            TextButton(
                onClick = { onStepFont(false) },
                enabled = fontSizeSp > TERMINAL_FONT_SIZES.first(),
            ) {
                Text(stringResource(R.string.terminal_font_decrease))
            }
            TextButton(
                onClick = { onStepFont(true) },
                enabled = fontSizeSp < TERMINAL_FONT_SIZES.last(),
            ) {
                Text(stringResource(R.string.terminal_font_increase))
            }
            StatusDot(status)
        },
    )
}

@Composable
private fun StatusDot(status: TerminalStatus) {
    val (color, labelRes) = when (status) {
        TerminalStatus.Connected -> TerminalConnectedColor to R.string.terminal_status_connected
        TerminalStatus.Connecting -> MaterialTheme.hapi.warning to R.string.terminal_status_connecting
        TerminalStatus.Idle, is TerminalStatus.Error ->
            MaterialTheme.hapi.textSecondary to R.string.terminal_status_offline
    }
    val label = stringResource(labelRes)
    Box(
        modifier = Modifier
            .padding(end = 12.dp)
            .size(10.dp)
            .background(color, CircleShape)
            .semantics { contentDescription = label },
    )
}

// ------------------------------------------------------------------ banners --

@Composable
private fun TerminalBanners(state: TerminalUiState, onRetry: () -> Unit) {
    if (state.session.loaded && !state.session.active) {
        InfoBanner(text = stringResource(R.string.terminal_inactive))
    }
    if (!state.session.supported) {
        ErrorBanner(text = stringResource(R.string.terminal_unsupported), retryLabel = null, onRetry = onRetry)
    }
    val status = state.status
    if (status is TerminalStatus.Error && state.session.supported) {
        ErrorBanner(
            text = status.message,
            retryLabel = if (state.session.active) stringResource(R.string.terminal_retry) else null,
            onRetry = onRetry,
        )
    }
    state.exitInfo?.let { exit -> InfoBanner(text = exitBannerText(exit)) }
}

@Composable
private fun exitBannerText(exit: TerminalExitInfo): String = when {
    exit.code != null && exit.signal != null ->
        stringResource(R.string.terminal_exited_with_code_and_signal, exit.code, exit.signal)
    exit.code != null -> stringResource(R.string.terminal_exited_with_code, exit.code)
    else -> stringResource(R.string.terminal_exited)
}

@Composable
private fun InfoBanner(text: String) {
    Surface(
        color = MaterialTheme.colorScheme.surfaceContainerHigh,
        contentColor = MaterialTheme.colorScheme.onSurfaceVariant,
        modifier = Modifier.fillMaxWidth(),
    ) {
        Text(
            text = text,
            style = MaterialTheme.typography.labelMedium,
            modifier = Modifier.padding(horizontal = 16.dp, vertical = 8.dp),
        )
    }
}

@Composable
private fun ErrorBanner(text: String, retryLabel: String?, onRetry: () -> Unit) {
    Surface(
        color = MaterialTheme.colorScheme.errorContainer,
        contentColor = MaterialTheme.colorScheme.onErrorContainer,
        modifier = Modifier.fillMaxWidth(),
    ) {
        Row(verticalAlignment = Alignment.CenterVertically) {
            Text(
                text = text,
                style = MaterialTheme.typography.labelMedium,
                maxLines = 3,
                overflow = TextOverflow.Ellipsis,
                modifier = Modifier
                    .weight(1f)
                    .padding(start = 16.dp, top = 8.dp, bottom = 8.dp),
            )
            if (retryLabel != null) {
                TextButton(onClick = onRetry) { Text(retryLabel) }
            }
        }
    }
}

@Composable
private fun UnsupportedBody(modifier: Modifier = Modifier) {
    Box(modifier = modifier.fillMaxWidth(), contentAlignment = Alignment.Center) {
        Text(
            text = stringResource(R.string.terminal_unsupported),
            style = MaterialTheme.typography.bodyMedium,
            color = MaterialTheme.colorScheme.onSurfaceVariant,
        )
    }
}

// --------------------------------------------------------------------- grid --

/**
 * Shared by the terminal screen and the chat-embedded agent-terminal panel:
 * monospace cell grid + auto-scroll with follow-pause (scrolling up
 * stops following; back at the bottom resumes). Pure function of the snapshot,
 * so the agent panel feeds it a synthesized [TerminalUiState].
 */
@Composable
internal fun TerminalGrid(
    state: TerminalUiState,
    onGridMeasured: (cols: Int, rows: Int) -> Unit,
    modifier: Modifier = Modifier,
) {
    val fontSizeSp = state.fontSizeSp
    val textMeasurer = rememberTextMeasurer()
    // Char cell metrics for the current font: measure one monospace glyph at
    // the exact text style lines render with, so cols/rows floor-divide true.
    val cellSize = remember(fontSizeSp) {
        val style = TextStyle(fontFamily = FontFamily.Monospace, fontSize = fontSizeSp.sp)
        textMeasurer.measure(AnnotatedString("M"), style).size
    }
    val snapshot = state.snapshot
    val listState = rememberLazyListState()
    val atBottom by remember {
        derivedStateOf {
            val info = listState.layoutInfo
            (info.visibleItemsInfo.lastOrNull()?.index ?: -1) >= info.totalItemsCount - 2
        }
    }
    LaunchedEffect(snapshot) {
        if (snapshot.lines.isNotEmpty() && atBottom) {
            listState.scrollToItem(snapshot.lines.lastIndex)
        }
    }
    // 8dp horizontal line padding (TerminalLineText) is subtracted from the
    // measured width before the char-count floor division.
    val horizontalChromePx = with(LocalDensity.current) { 8.dp.toPx() }

    fun reportGrid(sizePx: IntSize) {
        if (sizePx.width <= 0 || sizePx.height <= 0) return
        if (cellSize.width <= 0 || cellSize.height <= 0) return
        val cols = ((sizePx.width - horizontalChromePx) / cellSize.width)
            .toInt().coerceAtLeast(1)
        val rows = (sizePx.height / cellSize.height).toInt().coerceAtLeast(1)
        if (cols > 0 && rows > 0) onGridMeasured(cols, rows)
    }

    // A font-size step keeps the box size unchanged, so onSizeChanged alone
    // never fires — re-derive cols/rows from the last measured size whenever
    // the cell metrics change (that re-derive is the user-facing resize path).
    var lastSizePx by remember { mutableStateOf<IntSize?>(null) }
    // Default cell colors follow the active theme (web: xterm's
    // background/foreground are the app's `--app-bg`/`--app-fg`), on the same
    // semantic pair main's terminal-look panels use (`TerminalText`); the
    // grid paints the background so light themes never put near-white text on
    // a light surface.
    val defaultForeground = MaterialTheme.hapi.inlineCodeForeground
    val defaultBackground = MaterialTheme.hapi.codeBackground
    Box(
        modifier = modifier
            .fillMaxSize()
            .background(defaultBackground)
            .onSizeChanged { size ->
                lastSizePx = size
                reportGrid(size)
            },
    ) {
        LaunchedEffect(cellSize) { lastSizePx?.let(::reportGrid) }
        LazyColumn(state = listState, modifier = Modifier.fillMaxSize()) {
            items(count = snapshot.lines.size, key = { index -> index }) { index ->
                TerminalLineText(
                    line = snapshot.lines[index],
                    fontSizeSp = fontSizeSp,
                    cursorVisible = snapshot.cursorVisible,
                    defaultForeground = defaultForeground,
                    defaultBackground = defaultBackground,
                )
            }
        }
    }
}

@Composable
private fun TerminalLineText(
    line: TerminalSnapshotLine,
    fontSizeSp: Int,
    cursorVisible: Boolean,
    defaultForeground: Color,
    defaultBackground: Color,
) {
    val text = remember(line, cursorVisible, defaultForeground, defaultBackground) {
        buildLineAnnotatedString(line, cursorVisible, defaultForeground, defaultBackground)
    }
    Text(
        text = text,
        softWrap = false,
        overflow = TextOverflow.Clip,
        style = TextStyle(fontFamily = FontFamily.Monospace, fontSize = fontSizeSp.sp),
        modifier = Modifier
            .fillMaxWidth()
            .padding(horizontal = 4.dp),
    )
}

/**
 * Maps emulator runs to styled spans. The two defaults come from the active
 * theme, indexed + RGB colors are absolute (VGA/xterm palette, the same table
 * the web terminal uses), `inverse` swaps fg/bg, and the cursor renders as the
 * cell's colors swapped (xterm's block cursor).
 */
private fun buildLineAnnotatedString(
    line: TerminalSnapshotLine,
    cursorVisible: Boolean,
    defaultForeground: Color,
    defaultBackground: Color,
): AnnotatedString = buildAnnotatedString {
    for (run in line.runs) {
        pushStyle(runSpanStyle(run, cursorVisible, defaultForeground, defaultBackground))
        append(run.text)
        pop()
    }
}

private fun runSpanStyle(
    run: TerminalRun,
    cursorVisible: Boolean,
    defaultForeground: Color,
    defaultBackground: Color,
): SpanStyle {
    val style = run.style
    var fgCompose = composeColor(style.foreground, defaultForeground, bold = style.bold)
    var bgCompose = composeColor(style.background, defaultBackground, bold = style.bold)
    if (style.inverse) {
        val swap = fgCompose
        fgCompose = bgCompose
        bgCompose = swap
    }
    // Cursor swap happens in Compose-color space: the cursor paints over
    // whatever resolved colors this run ended up with.
    if (run.isCursor && cursorVisible) {
        val swap = fgCompose
        fgCompose = bgCompose
        bgCompose = swap
    }
    return SpanStyle(
        color = fgCompose,
        background = bgCompose,
        fontWeight = if (style.bold) FontWeight.Bold else null,
        fontStyle = if (style.italic) FontStyle.Italic else null,
        textDecoration = when {
            style.strikethrough && style.underline ->
                TextDecoration.combine(listOf(TextDecoration.LineThrough, TextDecoration.Underline))
            style.strikethrough -> TextDecoration.LineThrough
            style.underline -> TextDecoration.Underline
            else -> null
        },
    )
}

/**
 * Resolves one cell color: [Default] is the theme color of its own slot
 * ([slotColor]), indexed/RGB values are the absolute VT palette.
 */
private fun composeColor(
    color: TerminalColor,
    slotColor: Color,
    bold: Boolean,
): Color = when (color) {
    is TerminalColor.Default -> slotColor
    // Palette/RGB values are alpha-less 0xRRGGBB; Compose's Color(Int) reads ARGB.
    is TerminalColor.Indexed -> argb(TerminalPalette.resolveIndexed(color.index, bold))
    is TerminalColor.Rgb -> argb(color.rgb)
}

private fun argb(rgb: Int): Color = Color(0xFF000000.toInt() or rgb)

// ------------------------------------------------------------- input area --

private const val INPUT_MODE_COMMAND = "command"
private const val INPUT_MODE_DIRECT = "direct"

@Composable
internal fun TerminalInputArea(
    state: TerminalUiState,
    onWrite: (String) -> Unit,
    focus: FocusRequester,
    modifier: Modifier = Modifier,
) {
    val inputEnabled = state.session.active && state.status == TerminalStatus.Connected
    var inputMode by rememberSaveable { mutableStateOf(INPUT_MODE_COMMAND) }
    var directPage by rememberSaveable { mutableStateOf(DIRECT_KEY_PAGE_IDS.first()) }
    var commandDraft by rememberSaveable { mutableStateOf("") }
    // Sticky Ctrl/Alt (screen-local; a rotation clears them, like the web
    // route resetting modifiers when its inputs re-mount).
    var ctrlActive by remember { mutableStateOf(false) }
    var altActive by remember { mutableStateOf(false) }

    fun resetModifiers() {
        ctrlActive = false
        altActive = false
    }

    // Direct mode's retained typing buffer (see TerminalTypeField).
    val typeState = rememberTerminalTypeFieldState()

    /**
     * Quick-key dispatch: apply sticky modifiers, send, consume them. [typed]
     * marks bytes that came out of the typing field, whose own edit already
     * updated the retained buffer.
     */
    fun dispatch(sequence: String, typed: Boolean = false) {
        if (!inputEnabled) return
        val modifierState = ModifierState(ctrl = ctrlActive, alt = altActive)
        val modified = applyModifierState(sequence, modifierState)
        onWrite(modified)
        if (shouldResetModifiers(sequence, modifierState)) resetModifiers()
        typeState.syncAfterDispatch(modified, typed = typed)
    }

    val direct = inputMode == INPUT_MODE_DIRECT
    val clipboard = LocalClipboardManager.current
    var expanded by remember { mutableStateOf(false) }
    var review by remember(inputEnabled, inputMode) { mutableStateOf<String?>(null) }
    LaunchedEffect(inputEnabled) {
        if (!inputEnabled) resetModifiers()
    }

    fun sendDraft() {
        onWrite(buildTerminalCommandSequence(commandDraft))
        commandDraft = ""
        resetModifiers()
    }

    fun submitCommand() {
        if (!inputEnabled || commandDraft.isBlank()) return
        if (needsTerminalReview(commandDraft)) review = commandDraft else sendDraft()
    }

    fun toggle(key: String) {
        ctrlActive = key == MODIFIER_CTRL && !ctrlActive
        altActive = key == MODIFIER_ALT && !altActive
    }

    fun press(key: QuickInput) {
        val text = key.sequence ?: return
        if (!direct && text == "\n") commandDraft += text else dispatch(text)
    }

    review?.let { text ->
        ReviewInput(text, cancel = { review = null }) {
            review = null
            if (inputEnabled) {
                if (direct) dispatch(text) else if (text == commandDraft) sendDraft()
            }
        }
    }

    Column(modifier = modifier.padding(vertical = 4.dp)) {
        if (expanded) {
            Column(Modifier.heightIn(max = 164.dp).verticalScroll(rememberScrollState())) {
                if (direct) {
                    SegmentedRow(
                        options = DIRECT_KEY_PAGE_IDS.map { it to stringResource(directPageLabel(it)) },
                        selected = directPage, onSelect = { directPage = it },
                        rowLabel = stringResource(R.string.terminal_direct_pages),
                    )
                    QuickKeyGrid(
                        inputs = DIRECT_KEY_PAGES[directPage].orEmpty(), enabled = inputEnabled,
                        ctrlActive = ctrlActive, altActive = altActive,
                        rowLabel = stringResource(R.string.terminal_direct_pages),
                        onPress = ::press, onToggleModifier = ::toggle,
                    )
                } else {
                    QuickKeyGrid(
                        inputs = BASIC_COMMANDS, enabled = inputEnabled, ctrlActive = false, altActive = false,
                        rowLabel = stringResource(R.string.terminal_command_shortcuts),
                        onPress = { key ->
                            key.sequence?.let { commandDraft += it }
                            expanded = false
                            focus.requestFocus()
                        },
                        onToggleModifier = {},
                    )
                }
            }
        }
        Row(Modifier.fillMaxWidth(), verticalAlignment = Alignment.CenterVertically) {
            // Show the current mode explicitly. Never switch to raw input on a grid tap.
            TextButton(
                modifier = Modifier.testTag("terminal-mode"),
                onClick = {
                    inputMode = if (direct) INPUT_MODE_COMMAND else INPUT_MODE_DIRECT
                    expanded = false
                    resetModifiers()
                },
                contentPadding = PaddingValues(4.dp),
            ) {
                Text(stringResource(if (direct) R.string.terminal_input_mode_direct else R.string.terminal_input_mode_command) + " ⇄")
            }
            if (direct) {
                TerminalTypeField(
                    state = typeState, dispatch = { dispatch(it, typed = true) }, enabled = inputEnabled,
                    modifier = Modifier.weight(1f).focusRequester(focus),
                    label = stringResource(R.string.terminal_direct_type_input),
                    placeholder = stringResource(R.string.terminal_direct_type_placeholder),
                )
            } else {
                OutlinedTextField(
                    value = commandDraft, onValueChange = { commandDraft = it },
                    placeholder = { Text(stringResource(R.string.terminal_command_placeholder), maxLines = 1) },
                    modifier = Modifier.weight(1f).focusRequester(focus).testTag("terminal-draft"),
                    enabled = inputEnabled, maxLines = 3,
                    textStyle = TextStyle(fontFamily = FontFamily.Monospace, fontSize = 13.sp),
                    keyboardOptions = KeyboardOptions(imeAction = ImeAction.Send, autoCorrect = false),
                    keyboardActions = KeyboardActions(onSend = { submitCommand() }),
                )
                IconButton(
                    onClick = ::submitCommand, enabled = inputEnabled && commandDraft.isNotBlank(),
                    modifier = Modifier.testTag("terminal-send"),
                ) {
                    Icon(Icons.AutoMirrored.Filled.Send, contentDescription = stringResource(R.string.terminal_command_run))
                }
            }
        }
        Row(Modifier.fillMaxWidth(), verticalAlignment = Alignment.CenterVertically) {
            Row(
                Modifier.weight(1f).horizontalScroll(rememberScrollState()),
                horizontalArrangement = Arrangement.spacedBy(4.dp),
            ) {
                val keys = if (direct) terminalFavorites else COMMAND_MODE_KEYS
                keys.forEach { key ->
                    QuickKeyButton(
                        input = key, enabled = inputEnabled,
                        active = (ctrlActive && key.modifier == MODIFIER_CTRL) || (altActive && key.modifier == MODIFIER_ALT),
                        onPress = ::press, onToggleModifier = ::toggle,
                    )
                }
                TextButton(enabled = inputEnabled, onClick = {
                    val text = clipboard.getText()?.text.orEmpty()
                    if (text.isNotEmpty()) {
                        resetModifiers()
                        when {
                            !direct -> commandDraft += text
                            needsTerminalReview(text) -> review = text
                            else -> dispatch(text)
                        }
                    }
                }) { Text(stringResource(R.string.terminal_paste)) }
            }
            TextButton(onClick = { expanded = !expanded }, modifier = Modifier.testTag("terminal-more")) {
                Text(stringResource(if (expanded) R.string.terminal_collapse else R.string.terminal_expand))
            }
        }
    }
}

@Composable
private fun directPageLabel(page: String): Int = when (page) {
    "control" -> R.string.terminal_direct_page_control
    "navigation" -> R.string.terminal_direct_page_navigation
    "shell" -> R.string.terminal_direct_page_shell
    else -> R.string.terminal_direct_page_symbols
}

/** Web-style segmented selector (two or four options, one selected). */
@Composable
private fun SegmentedRow(
    options: List<Pair<String, String>>,
    selected: String,
    onSelect: (String) -> Unit,
    rowLabel: String,
) {
    Row(
        modifier = Modifier
            .fillMaxWidth()
            .height(40.dp)
            .semantics { contentDescription = rowLabel },
        horizontalArrangement = Arrangement.spacedBy(6.dp),
    ) {
        options.forEach { (value, label) ->
            val active = value == selected
            if (active) {
                Button(
                    onClick = { onSelect(value) },
                    modifier = Modifier.weight(1f),
                    contentPadding = PaddingValues(horizontal = 4.dp),
                ) {
                    Text(label, maxLines = 1, overflow = TextOverflow.Ellipsis)
                }
            } else {
                OutlinedButton(
                    onClick = { onSelect(value) },
                    modifier = Modifier.weight(1f),
                    contentPadding = PaddingValues(horizontal = 4.dp),
                ) {
                    Text(label, maxLines = 1, overflow = TextOverflow.Ellipsis)
                }
            }
        }
    }
}

/**
 * Grid of quick keys: 4 per row (web `grid-cols-4`), with an optional leading
 * cell (paste). Modifier toggles show their sticky state as filled.
 */
@Composable
private fun QuickKeyGrid(
    inputs: List<QuickInput>,
    enabled: Boolean,
    ctrlActive: Boolean,
    altActive: Boolean,
    rowLabel: String,
    onPress: (QuickInput) -> Unit,
    onToggleModifier: (String) -> Unit,
    leading: (@Composable () -> Unit)? = null,
) {
    Column(
        modifier = Modifier
            .fillMaxWidth()
            .semantics { contentDescription = rowLabel },
        verticalArrangement = Arrangement.spacedBy(6.dp),
    ) {
        val rows = remember(inputs, leading) {
            val cells: List<QuickInput?> = buildList {
                if (leading != null) add(null)
                inputs.forEach { add(it) }
            }
            cells.chunked(4)
        }
        rows.forEach { rowInputs ->
            Row(
                modifier = Modifier.fillMaxWidth(),
                horizontalArrangement = Arrangement.spacedBy(6.dp),
            ) {
                rowInputs.forEach { input ->
                    when (input) {
                        // The leading slot (paste) is only ever the first cell.
                        null -> Box(modifier = Modifier.weight(1f)) { leading?.invoke() }
                        else -> QuickKeyButton(
                            input = input,
                            enabled = enabled,
                            active = (input.modifier == MODIFIER_CTRL && ctrlActive) ||
                                (input.modifier == MODIFIER_ALT && altActive),
                            // weight lives here: the button itself is not in RowScope.
                            modifier = Modifier.weight(1f),
                            onPress = onPress,
                            onToggleModifier = onToggleModifier,
                        )
                    }
                }
                // Pad short rows so every cell keeps equal width.
                repeat(4 - rowInputs.size) { Box(Modifier.weight(1f)) }
            }
        }
    }
}

@Composable
private fun QuickKeyButton(
    input: QuickInput,
    enabled: Boolean,
    active: Boolean,
    modifier: Modifier = Modifier,
    onPress: (QuickInput) -> Unit,
    onToggleModifier: (String) -> Unit,
) {
    val stickyModifier = input.modifier
    if (stickyModifier != null) {
        Button(
            onClick = { onToggleModifier(stickyModifier) },
            enabled = enabled,
            modifier = modifier.heightIn(min = 36.dp),
            contentPadding = PaddingValues(horizontal = 4.dp),
            colors = if (active) {
                ButtonDefaults.buttonColors()
            } else {
                ButtonDefaults.buttonColors(
                    containerColor = MaterialTheme.colorScheme.surfaceContainerHigh,
                    contentColor = MaterialTheme.colorScheme.onSurface,
                )
            },
        ) {
            Text(input.label, maxLines = 1, overflow = TextOverflow.Ellipsis)
        }
    } else {
        OutlinedButton(
            onClick = { onPress(input) },
            enabled = enabled,
            modifier = modifier.heightIn(min = 36.dp),
            contentPadding = PaddingValues(horizontal = 4.dp),
        ) {
            Text(input.label, maxLines = 1, overflow = TextOverflow.Ellipsis)
        }
    }
}
