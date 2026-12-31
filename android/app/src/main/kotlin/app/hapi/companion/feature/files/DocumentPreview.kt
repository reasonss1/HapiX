package app.hapi.companion.feature.files

import android.content.Context
import android.content.Intent
import android.view.View
import android.webkit.WebResourceRequest
import android.webkit.WebResourceResponse
import android.webkit.WebSettings
import android.webkit.WebView
import android.webkit.WebViewClient
import android.widget.FrameLayout
import androidx.compose.foundation.layout.*
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.verticalScroll
import androidx.compose.material3.*
import androidx.compose.runtime.*
import androidx.compose.runtime.saveable.rememberSaveable
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.res.stringResource
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.dp
import androidx.compose.ui.viewinterop.AndroidView
import androidx.compose.ui.window.Dialog
import androidx.compose.ui.window.DialogProperties
import androidx.core.content.FileProvider
import app.hapi.companion.R
import app.hapi.companion.ui.markdown.CodeBlock
import java.io.ByteArrayInputStream
import java.io.File
import java.util.Base64
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.launch
import kotlinx.coroutines.withContext

internal const val HTML = "text/html"
private val documents = mapOf(
    "html" to HTML, "htm" to HTML,
    "pdf" to "application/pdf",
    "xlsx" to "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
    "xls" to "application/vnd.ms-excel",
    "ods" to "application/vnd.oasis.opendocument.spreadsheet",
    "csv" to "text/csv", "tsv" to "text/tab-separated-values",
    "docx" to "application/vnd.openxmlformats-officedocument.wordprocessingml.document",
    "doc" to "application/msword",
    "pptx" to "application/vnd.openxmlformats-officedocument.presentationml.presentation",
    "ppt" to "application/vnd.ms-powerpoint",
)

internal fun documentMime(name: String, wire: String? = null): String? {
    val ext = FileViewerViewModel.fileExtension(name.substringAfterLast('/'))
    val mime = wire?.substringBefore(';')?.trim()?.lowercase()
    // A misleading MIME must never launch a handler for a different extension.
    return documents[ext] ?: mime?.takeIf { it in documents.values && ext == null }
}

private const val PREVIEW_LIMIT = 4 * 1024 * 1024
private const val POLICY = """<!doctype html><meta charset="utf-8">
<meta http-equiv="Content-Security-Policy" content="default-src 'none'; style-src 'unsafe-inline'; img-src data:; font-src data:; base-uri 'none'; form-action 'none'; frame-src 'none'; object-src 'none'">
<meta name="viewport" content="width=device-width, initial-scale=1">
<style>img,video{max-width:100%}body{overflow-wrap:anywhere}</style>
"""

internal fun isolatedPage(source: String): String =
    Base64.getEncoder().encodeToString((POLICY + source).toByteArray())

// No Hub base URL, auth headers, JS bridge, storage, navigation or external resources.
// Use a data URL with an opaque origin. Do not touch the process-wide cookie store.
@Suppress("DEPRECATION")
private fun offlineView(context: Context, encoded: String) = WebView(context).apply {
    importantForAutofill = View.IMPORTANT_FOR_AUTOFILL_NO_EXCLUDE_DESCENDANTS
    settings.apply {
        javaScriptEnabled = false
        allowFileAccess = false
        allowContentAccess = false
        allowFileAccessFromFileURLs = false
        allowUniversalAccessFromFileURLs = false
        domStorageEnabled = false
        blockNetworkLoads = true
        cacheMode = WebSettings.LOAD_NO_CACHE
        builtInZoomControls = true
        displayZoomControls = false
        setSupportMultipleWindows(false)
    }
    setDownloadListener { _, _, _, _, _ -> }
    webViewClient = object : WebViewClient() {
        override fun shouldOverrideUrlLoading(view: WebView, request: WebResourceRequest) = true
        override fun shouldInterceptRequest(view: WebView, request: WebResourceRequest): WebResourceResponse? =
            if (request.url.scheme == "data") null
            else WebResourceResponse("text/plain", "utf-8", ByteArrayInputStream(ByteArray(0)))
    }
    loadData(encoded, HTML, "base64")
}

@Composable
internal fun HtmlPreview(source: String) = key(source) {
    var failed by remember { mutableStateOf(false) }
    var encoded by remember { mutableStateOf<String?>(null) }
    LaunchedEffect(source) {
        encoded = withContext(Dispatchers.Default) {
            if (source.length <= PREVIEW_LIMIT && source.toByteArray().size <= PREVIEW_LIMIT) isolatedPage(source) else null
        }
        failed = encoded == null
    }
    Column(Modifier.fillMaxSize()) {
        Text(
            stringResource(if (failed) R.string.preview_unavailable else R.string.preview_offline),
            style = MaterialTheme.typography.bodySmall, color = MaterialTheme.colorScheme.onSurfaceVariant,
            modifier = Modifier.padding(horizontal = 16.dp, vertical = 6.dp),
        )
        if (!failed) encoded?.let { page ->
            AndroidView(
                modifier = Modifier.fillMaxSize(),
                factory = { context ->
                    FrameLayout(context).apply {
                        try {
                            addView(offlineView(context, page))
                        } catch (_: RuntimeException) {
                            failed = true // Missing system WebView. Keep source and save accessible.
                        }
                    }
                },
                onRelease = { frame ->
                    val web = frame.getChildAt(0) as? WebView
                    frame.removeAllViews()
                    web?.stopLoading()
                    web?.destroy()
                },
            )
        } ?: CircularProgressIndicator(Modifier.align(Alignment.CenterHorizontally))
    }
}

@Composable
internal fun HtmlDialog(file: File, name: String, close: () -> Unit) {
    var source by remember(file) { mutableStateOf<String?>(null) }
    var failed by remember(file) { mutableStateOf(false) }
    var preview by rememberSaveable(file.path) { mutableStateOf(true) }
    LaunchedEffect(file) {
        source = withContext(Dispatchers.IO) {
            runCatching { if (file.length() in 1L..PREVIEW_LIMIT.toLong()) file.readText() else null }.getOrNull()
        }
        failed = source == null
    }
    Dialog(onDismissRequest = close, properties = DialogProperties(usePlatformDefaultWidth = false)) {
        Surface(Modifier.fillMaxSize()) {
            Column(Modifier.safeDrawingPadding()) {
                Row(Modifier.fillMaxWidth().padding(horizontal = 8.dp), verticalAlignment = Alignment.CenterVertically) {
                    TextButton(onClick = close) { Text(stringResource(R.string.files_back)) }
                    Text(name, Modifier.weight(1f), maxLines = 1, overflow = TextOverflow.Ellipsis)
                    TextButton(onClick = { preview = !preview }, enabled = source != null) {
                        Text(stringResource(if (preview) R.string.files_viewer_source else R.string.files_viewer_preview))
                    }
                }
                val text = source
                when {
                    failed -> Text(stringResource(R.string.preview_unavailable), Modifier.padding(16.dp))
                    text == null -> CircularProgressIndicator()
                    preview -> HtmlPreview(text)
                    else -> Column(Modifier.verticalScroll(rememberScrollState())) {
                        CodeBlock(code = text, language = "html", modifier = Modifier.fillMaxWidth())
                    }
                }
            }
        }
    }
}

internal fun openReadOnly(context: Context, file: File, mime: String): Boolean = try {
    val uri = FileProvider.getUriForFile(context, context.packageName + ".attachments", file)
    context.startActivity(Intent(Intent.ACTION_VIEW).apply {
        setDataAndType(uri, mime)
        addFlags(Intent.FLAG_GRANT_READ_URI_PERMISSION)
    })
    true
} catch (_: RuntimeException) {
    false
}

@Composable
internal fun DocumentActions(content: FileContentUiState.Document, name: String) {
    val context = LocalContext.current
    val scope = rememberCoroutineScope()
    var busy by remember(content) { mutableStateOf(false) }
    var failed by remember(content) { mutableStateOf(false) }
    Column(Modifier.fillMaxWidth().padding(16.dp), horizontalAlignment = Alignment.CenterHorizontally) {
        Text(name, style = MaterialTheme.typography.titleMedium)
        Button(enabled = !busy, onClick = {
            busy = true
            scope.launch {
                val copy = withContext(Dispatchers.IO) {
                    runCatching {
                        val folder = File(context.cacheDir, "document-previews").apply { mkdirs() }
                        val expired = System.currentTimeMillis() - 24 * 60 * 60 * 1000L
                        folder.listFiles()?.filter { it.isFile && it.lastModified() < expired }?.forEach { it.delete() }
                        val ext = documents.entries.first { it.value == content.mime }.key
                        File.createTempFile("preview-", "." + ext, folder).apply { writeBytes(content.bytes) }
                    }.getOrNull()
                }
                failed = copy == null || !openReadOnly(context, copy, content.mime)
                busy = false
            }
        }) { Text(stringResource(R.string.preview_external)) }
        if (failed) Text(stringResource(R.string.media_open_failed), color = MaterialTheme.colorScheme.error)
        Text(stringResource(R.string.preview_save_hint), style = MaterialTheme.typography.bodySmall)
    }
}
