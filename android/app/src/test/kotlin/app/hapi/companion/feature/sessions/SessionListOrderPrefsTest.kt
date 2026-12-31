package app.hapi.companion.feature.sessions

import androidx.datastore.preferences.core.PreferenceDataStoreFactory
import androidx.datastore.preferences.core.edit
import app.hapi.protocol.wire.SessionListOrder
import app.hapi.protocol.wire.SessionListSort
import java.io.File
import kotlin.test.assertEquals
import kotlin.test.assertNull
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.Job
import kotlinx.coroutines.SupervisorJob
import kotlinx.coroutines.cancelAndJoin
import kotlinx.coroutines.flow.first
import kotlinx.coroutines.launch
import kotlinx.coroutines.test.runTest
import org.junit.Rule
import org.junit.Test
import org.junit.rules.TemporaryFolder

/** Sort + Active first persist app-wide; defaults are absent keys. */
class SessionListOrderPrefsTest {
    @get:Rule
    val tmp = TemporaryFolder()

    @Test
    fun `older installs and unknown filters use Active and each choice survives reopening the file`() = runTest {
        val file = File(tmp.root, "home.preferences_pb")
        suspend fun reopen(check: suspend (SessionListOrderPrefs) -> Unit) {
            val owner = SupervisorJob()
            try {
                val store = PreferenceDataStoreFactory.create(scope = CoroutineScope(Dispatchers.IO + owner)) { file }
                val prefs = SessionListOrderPrefs(store)
                check(prefs)
            } finally {
                owner.cancelAndJoin()
            }
        }
        reopen {
            assertEquals(SessionListStatus.Active, it.statusFilter.first())
            it.setSort(SessionListSort.Created)
            it.setGrouped(true)
            it.setActiveFirst(false)
        }
        var previous = SessionListStatus.Active
        for (next in listOf(SessionListStatus.All, SessionListStatus.Archived, SessionListStatus.Active)) {
            reopen {
                assertEquals(previous, it.statusFilter.first())
                it.setStatusFilter(next)
                assertEquals(next, it.statusFilter.first())
            }
            previous = next
        }
        reopen {
            assertEquals(SessionListStatus.Active, it.statusFilter.first())
            assertEquals(SessionListOrder(SessionListSort.Created, activeFirst = false), it.order.first())
            assertEquals(true, it.grouped.first())
        }
        val store = PreferenceDataStoreFactory.create(scope = backgroundScope) { file }
        store.edit { it[SessionListOrderPrefs.STATUS_KEY] = "obsolete" }
        assertEquals(SessionListStatus.Active, SessionListOrderPrefs(store).statusFilter.first())
    }

    @Test
    fun `two quick view toggles cancel without a recomposition between taps`() = runTest {
        val dataStore = PreferenceDataStoreFactory.create(scope = backgroundScope) { File(tmp.root, "view.preferences_pb") }
        val prefs = SessionListOrderPrefs(dataStore)
        prefs.setStatusFilter(SessionListStatus.Archived)
        val first = launch { prefs.toggleGrouped() }
        val second = launch { prefs.toggleGrouped() }
        first.join()
        second.join()
        assertEquals(false, prefs.grouped.first())
        prefs.toggleGrouped()
        assertEquals(true, prefs.grouped.first())
        assertEquals(SessionListStatus.Archived, prefs.statusFilter.first())
    }

    @Test
    fun `choices round-trip across a cold start and defaults stay absent`() = runTest {
        val file = File(tmp.root, "order.preferences_pb")
        val firstScope = CoroutineScope(Dispatchers.IO + SupervisorJob())
        try {
            val dataStore = PreferenceDataStoreFactory.create(scope = firstScope) { file }
            val prefs = SessionListOrderPrefs(dataStore)
            assertEquals(SessionListOrder.Default, prefs.order.first())
            assertEquals(false, prefs.grouped.first())
            prefs.setGrouped(true)
            prefs.setSort(SessionListSort.Created)
            prefs.setActiveFirst(false)
            assertEquals(SessionListOrder(SessionListSort.Created, activeFirst = false), prefs.order.first())
            prefs.setActiveFirst(true)
            assertNull(dataStore.data.first()[SessionListOrderPrefs.ACTIVE_FIRST_KEY], "Defaults are stored as absent keys")
        } finally {
            firstScope.coroutineContext[Job]?.cancelAndJoin()
        }

        val secondScope = CoroutineScope(Dispatchers.IO + SupervisorJob())
        try {
            val prefs = SessionListOrderPrefs(PreferenceDataStoreFactory.create(scope = secondScope) { file })
            assertEquals(true, prefs.grouped.first())
            assertEquals(SessionListOrder(SessionListSort.Created, activeFirst = true), prefs.order.first())
        } finally {
            secondScope.coroutineContext[Job]?.cancelAndJoin()
        }
    }
}
