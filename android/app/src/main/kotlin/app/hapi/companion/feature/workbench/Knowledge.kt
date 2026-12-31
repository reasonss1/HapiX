package app.hapi.companion.feature.workbench

import app.hapi.data.api.KnowledgeReceipt
import app.hapi.data.api.KnowledgeRequest
import app.hapi.data.api.KnowledgeStatus
import kotlinx.coroutines.CancellationException
import kotlinx.coroutines.delay
import kotlinx.coroutines.flow.MutableStateFlow
import kotlinx.coroutines.flow.asStateFlow
import kotlinx.coroutines.sync.Mutex
import kotlinx.coroutines.sync.withLock
import okhttp3.HttpUrl.Companion.toHttpUrlOrNull

internal fun validProject(value: String): Boolean {
    val text = value.trim()
    return text.length in 1..90 && text != "." && text != ".." &&
        !Regex("""[/\\\p{Cc}\p{Cf}\p{Cs}]""").containsMatchIn(text)
}

internal fun safeNoteLink(value: String): Boolean {
    val url = value.toHttpUrlOrNull() ?: return false
    return url.isHttps && url.username.isEmpty() && url.password.isEmpty()
}

internal val KnowledgeReceipt.working: Boolean get() = state !in setOf("done", "failed")

internal data class KnowledgeForm(
    val status: KnowledgeStatus? = null,
    val book: String? = null,
    val project: String = "",
    val busy: Boolean = false,
    val error: Boolean = false,
    val submitted: Boolean = false,
) {
    val destination get() = status?.books?.singleOrNull { it.id == book }
    val request: KnowledgeRequest? get() {
        val data = status ?: return null
        val revision = data.revision?.takeIf { it.isNotBlank() } ?: return null
        val id = destination?.id?.takeIf { it.isNotBlank() && it.length <= 128 } ?: return null
        if (busy || error || submitted || data.readOnly || !data.available ||
            data.latest?.working == true || !validProject(project)) return null
        val retry = data.latest?.takeIf {
            it.state == "failed" && it.error != "empty" && it.project == project.trim() && it.book == id
        }
        return KnowledgeRequest(id, project.trim(), revision, retry?.id)
    }

    companion object {
        fun from(data: KnowledgeStatus): KnowledgeForm {
            val retry = data.latest?.takeIf { it.state == "failed" && it.error != "empty" }
            val id = retry?.book ?: data.book ?: data.books.singleOrNull()?.id
            return KnowledgeForm(
                status = data, book = id?.takeIf { value -> data.books.any { it.id == value } },
                project = retry?.project ?: data.project.orEmpty(),
            )
        }
    }
}

/** One instance for the selected Hub and topic. A receipt lookup never replays a POST. */
internal class KnowledgeController(
    private val read: suspend () -> KnowledgeStatus,
    private val save: suspend (KnowledgeRequest) -> KnowledgeReceipt,
) {
    private val mutex = Mutex()
    private val mutable = MutableStateFlow(KnowledgeForm())
    val state = mutable.asStateFlow()

    fun select(book: String) {
        val old = mutable.value
        if (!old.busy && old.status?.books?.any { it.id == book } == true) mutable.value = old.copy(book = book)
    }

    fun edit(project: String) {
        val old = mutable.value
        if (!old.busy) mutable.value = old.copy(project = project)
    }

    suspend fun refresh() = mutex.withLock {
        try {
            val result = read()
            val old = mutable.value
            val next = KnowledgeForm.from(result)
            val previous = old.status
            val sameDestination = previous?.revision == result.revision && next.status?.available == true &&
                result.books.any { it.id == old.book }
            val sameReceipt = result.latest?.id != null && result.latest?.id == previous?.latest?.id
            mutable.value = if (sameDestination && !old.error) next.copy(
                book = old.book, project = old.project, submitted = old.submitted && sameReceipt &&
                    result.latest?.state != "failed",
            ) else next
        } catch (cancelled: CancellationException) {
            throw cancelled
        } catch (_: Exception) {
            mutable.value = KnowledgeForm(error = true)
        }
    }

    suspend fun observe() {
        refresh()
        while (true) {
            val receipt = state.value.status?.latest
            delay(when {
                receipt?.state == "offline" -> 10_000L
                receipt?.working == true -> 2_500L
                else -> 15_000L
            })
            refresh()
        }
    }

    suspend fun submit(confirmed: KnowledgeRequest) {
        mutex.withLock {
            val form = mutable.value
            if (form.request != confirmed) return
            val original = requireNotNull(form.status)
            mutable.value = form.copy(busy = true)
            try {
                // Book permissions may have changed while the confirmation was open.
                val fresh = read()
                val rechecked = form.copy(status = fresh)
                if (rechecked.request != confirmed || original.latest?.id != fresh.latest?.id ||
                    form.destination != rechecked.destination) {
                    mutable.value = KnowledgeForm(error = true)
                    return
                }
                val receipt = save(confirmed)
                check(receipt.book == confirmed.book && receipt.project == confirmed.project)
                mutable.value = form.copy(status = fresh.copy(latest = receipt), submitted = receipt.state != "failed")
            } catch (cancelled: CancellationException) {
                throw cancelled
            } catch (_: Exception) {
                mutable.value = KnowledgeForm(error = true)
            }
        }
    }
}
