package app.hapi.companion.feature.sessions

import androidx.datastore.core.DataStore
import androidx.datastore.preferences.core.Preferences
import androidx.datastore.preferences.core.booleanPreferencesKey
import androidx.datastore.preferences.core.edit
import androidx.datastore.preferences.core.emptyPreferences
import androidx.datastore.preferences.core.stringPreferencesKey
import app.hapi.protocol.wire.SessionListOrder
import app.hapi.protocol.wire.SessionListSort
import java.io.IOException
import kotlinx.coroutines.flow.Flow
import kotlinx.coroutines.flow.MutableStateFlow
import kotlinx.coroutines.flow.catch
import kotlinx.coroutines.flow.distinctUntilChanged
import kotlinx.coroutines.flow.map
import kotlinx.coroutines.flow.update

/** Home view preferences. Machine, date and unread filters remain temporary. */
interface SessionListOrderStore {
    val statusFilter: Flow<SessionListStatus>
    suspend fun setStatusFilter(status: SessionListStatus)
    val grouped: Flow<Boolean>
    suspend fun setGrouped(enabled: Boolean)
    suspend fun toggleGrouped()
    val order: Flow<SessionListOrder>
    suspend fun setSort(sort: SessionListSort)
    suspend fun setActiveFirst(enabled: Boolean)
}

/** Not persisted: tests, previews and surfaces that keep a fixed order (share picker passes the base order). */
class InMemorySessionListOrderStore(
    initial: SessionListOrder = SessionListOrder.Default,
    initialStatus: SessionListStatus = SessionListStatus.Default,
) : SessionListOrderStore {
    override val statusFilter = MutableStateFlow(initialStatus)
    override suspend fun setStatusFilter(status: SessionListStatus) { statusFilter.value = status }

    companion object {
        // Existing share targets can be reopened even if Home hides archived topics.
        fun forSharePicker() = InMemorySessionListOrderStore(SessionListOrder.Base, SessionListStatus.All)
    }

    override val grouped = MutableStateFlow(false)
    override suspend fun setGrouped(enabled: Boolean) { grouped.value = enabled }
    override suspend fun toggleGrouped() = grouped.update { !it }
    private val state = MutableStateFlow(initial)
    override val order: Flow<SessionListOrder> = state
    override suspend fun setSort(sort: SessionListSort) = state.update { it.copy(sort = sort) }
    override suspend fun setActiveFirst(enabled: Boolean) = state.update { it.copy(activeFirst = enabled) }
}

/**
 * App-wide persistence over the `hapi_prefs` DataStore. Defaults are stored
 * as absent keys (web removes its keys too), so a changed default reaches
 * users who never chose; unreadable prefs degrade to defaults.
 */
class SessionListOrderPrefs(private val dataStore: DataStore<Preferences>) : SessionListOrderStore {

    override val statusFilter = dataStore.data
        .catch { error -> if (error is IOException) emit(emptyPreferences()) else throw error }
        .map { prefs -> SessionListStatus.entries.firstOrNull { it.storageKey == prefs[STATUS_KEY] } ?: SessionListStatus.Default }
        .distinctUntilChanged()

    override suspend fun setStatusFilter(status: SessionListStatus) {
        dataStore.edit {
            if (status == SessionListStatus.Default) it.remove(STATUS_KEY) else it[STATUS_KEY] = status.storageKey
        }
    }

    override val grouped = dataStore.data
        .catch { error -> if (error is IOException) emit(emptyPreferences()) else throw error }
        .map { it[GROUPED_KEY] ?: false }.distinctUntilChanged()

    override suspend fun setGrouped(enabled: Boolean) {
        dataStore.edit { if (enabled) it[GROUPED_KEY] = true else it.remove(GROUPED_KEY) }
    }

    // Each tap flips the last committed choice, including taps before UI recomposition.
    override suspend fun toggleGrouped() {
        dataStore.edit { if (it[GROUPED_KEY] == true) it.remove(GROUPED_KEY) else it[GROUPED_KEY] = true }
    }

    override val order: Flow<SessionListOrder> = dataStore.data
        .catch { error -> if (error is IOException) emit(emptyPreferences()) else throw error }
        .map { prefs ->
            SessionListOrder(
                sort = SessionListSort.fromStorageKey(prefs[SORT_KEY]),
                activeFirst = prefs[ACTIVE_FIRST_KEY] ?: SessionListOrder.Default.activeFirst,
            )
        }
        .distinctUntilChanged()

    override suspend fun setSort(sort: SessionListSort) {
        dataStore.edit {
            if (sort == SessionListOrder.Default.sort) it.remove(SORT_KEY) else it[SORT_KEY] = sort.storageKey
        }
    }

    override suspend fun setActiveFirst(enabled: Boolean) {
        dataStore.edit {
            if (enabled == SessionListOrder.Default.activeFirst) it.remove(ACTIVE_FIRST_KEY) else it[ACTIVE_FIRST_KEY] = enabled
        }
    }

    companion object {
        internal val STATUS_KEY = stringPreferencesKey("session_list_status")
        private val GROUPED_KEY = booleanPreferencesKey("session_list_grouped")
        val SORT_KEY: Preferences.Key<String> = stringPreferencesKey("session_list_sort")
        val ACTIVE_FIRST_KEY: Preferences.Key<Boolean> = booleanPreferencesKey("session_list_active_first")
    }
}
