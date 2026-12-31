package app.hapi.companion.feature.workbench

import app.hapi.data.api.*
import app.hapi.protocol.wire.SessionSummary
import app.hapi.protocol.wire.SessionSummaryMetadata
import kotlin.test.*
import kotlinx.coroutines.launch
import kotlinx.coroutines.test.runTest

class WorkbenchTest {
    private val status = KnowledgeStatus(true, books = listOf(KnowledgeBook("lib", "Work")),
        revision = "r1", project = "Notes")
    private val receipt = KnowledgeReceipt("one", "pending", "Notes", "lib")

    @Test fun regularProjectIsNotAnArticleAndBackgroundJobsAreVisible() {
        val active = SessionSummary("running", active = true, backgroundTaskCount = 1,
            metadata = SessionSummaryMetadata(path = "/repo/.hapix-articles/example"))
        val waiting = SessionSummary("waiting", active = true, pendingRequestsCount = 9,
            metadata = SessionSummaryMetadata(path = "/a/.hapix-articles/00000000-0000-0000-0000-000000000000"))
        val desk = DeskTopics(listOf(active, waiting, SessionSummary("other", active = false)))
        assertEquals(listOf(waiting), desk.attention)
        assertEquals(listOf(active), desk.running)
        assertEquals(listOf(waiting), desk.articles)
    }

    @Test fun duplicateConfirmAndSubsequentReadsOnlySubmitOnce() = runTest {
        var current = status
        val writes = mutableListOf<KnowledgeRequest>()
        val controller = KnowledgeController({ current }) {
            writes.add(it)
            current = status.copy(latest = receipt)
            receipt
        }
        controller.refresh()
        assertTrue(writes.isEmpty())
        val request = assertNotNull(controller.state.value.request)
        val jobs = List(3) { launch { controller.submit(request) } }
        jobs.forEach { it.join() }
        controller.refresh()
        assertEquals(listOf(request), writes)
        assertNull(controller.state.value.request)
    }

    @Test fun changedAuthorizationRequiresNewReview() = runTest {
        for (changed in listOf(status.copy(readOnly = true), status.copy(available = false),
            status.copy(books = emptyList()), status.copy(revision = "r2"), status.copy(latest = receipt),
            status.copy(books = listOf(KnowledgeBook("lib", "Renamed"))))) {
            var current = status
            var count = 0
            val controller = KnowledgeController({ current }) { count++; receipt }
            controller.refresh()
            val request = assertNotNull(controller.state.value.request)
            current = changed
            controller.submit(request)
            assertEquals(0, count)
            assertTrue(controller.state.value.error)
        }
    }

    @Test fun uncertainWriteRequiresStatusReadAndNeverAutoRepeats() = runTest {
        var calls = 0
        val controller = KnowledgeController({ status }) { calls++; error("timeout") }
        controller.refresh()
        controller.submit(assertNotNull(controller.state.value.request))
        assertNull(controller.state.value.request)
        controller.refresh()
        assertEquals(1, calls)
    }

    @Test fun onlyTheOriginalFailedTargetCarriesRetryId() {
        val form = KnowledgeForm.from(status.copy(latest = receipt.copy(state = "failed")))
        assertEquals("one", form.request?.retryId)
        assertNull(form.copy(project = "other").request?.retryId)
        assertNull(form.copy(book = "missing").request)
        assertNull(KnowledgeForm.from(status.copy(revision = null)).request)
        assertFalse(validProject(".."))
        assertFalse(validProject("a/b"))
        assertFalse(safeNoteLink("intent://malformed"))
        assertFalse(safeNoteLink("https://name@example.org"))
        assertTrue(safeNoteLink("https://example.org/page#doc=1"))
    }
}
