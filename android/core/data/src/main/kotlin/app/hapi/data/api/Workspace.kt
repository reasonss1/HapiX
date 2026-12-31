package app.hapi.data.api

import kotlinx.serialization.SerialName
import kotlinx.serialization.Serializable

/** Read the same owner-scoped To Do projection and receipts as the web application. */
@Serializable data class DeskAvailability(val available: Boolean)
@Serializable data class DeskList(val id: String, val displayName: String)
@Serializable data class DeskLists(val lists: List<DeskList>)
@Serializable data class DeskPage(val tasks: List<DeskTask>, val nextCursor: String? = null)
@Serializable data class DeskCheck(val displayName: String, val isChecked: Boolean)
@Serializable data class DeskDue(val dateTime: String, val timeZone: String)
@Serializable data class DeskAssignment(
    val sessionId: String,
    val attentionSessionId: String? = null,
    val phase: String,
    val result: String? = null,
    val progress: DeskProgress? = null,
)
@Serializable data class DeskProgress(val completed: Int, val total: Int, val current: String? = null)
@Serializable data class DeskTask(
    val id: String,
    val title: String,
    val status: String,
    val body: String? = null,
    val importance: String? = null,
    val dueDateTime: DeskDue? = null,
    val checklist: List<DeskCheck> = emptyList(),
    val assignment: DeskAssignment? = null,
)
@Serializable data class DeskResult(val text: String)
@Serializable data class DeskDetail(val task: DeskTask, val results: List<DeskResult> = emptyList())

@Serializable data class KnowledgeBook(@SerialName("book_id") val id: String, val name: String)
@Serializable data class KnowledgeLink(val title: String, val url: String)
@Serializable data class KnowledgeReceipt(
    val id: String,
    val state: String,
    val project: String,
    val book: String? = null,
    val links: List<KnowledgeLink> = emptyList(),
    val error: String? = null,
)
@Serializable data class KnowledgeStatus(
    val available: Boolean,
    val readOnly: Boolean = false,
    val books: List<KnowledgeBook> = emptyList(),
    val book: String? = null,
    val project: String? = null,
    val revision: String? = null,
    val projects: List<String> = emptyList(),
    val latest: KnowledgeReceipt? = null,
)
@Serializable data class KnowledgeRequest(
    val book: String,
    val project: String,
    val revision: String,
    val retryId: String? = null,
)
