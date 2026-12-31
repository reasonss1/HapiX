package app.hapi.data.api

import app.hapi.data.HubSession
import app.hapi.data.auth.HubCredentials
import app.hapi.data.auth.InMemoryCredentialStore
import app.hapi.data.fakeJwt
import kotlin.test.*
import kotlinx.coroutines.runBlocking
import okhttp3.mockwebserver.MockResponse
import okhttp3.mockwebserver.MockWebServer

class WorkspaceApiTest {
    private val server = MockWebServer()
    private lateinit var session: HubSession

    @BeforeTest fun setup() {
        server.start()
        val store = InMemoryCredentialStore()
        store.set(HubCredentials(server.url("/").toString().trimEnd('/'), accessToken = "token",
            jwt = fakeJwt(expSeconds = 4_000_000_000)))
        session = HubSession(server.url("/"), store)
    }

    @AfterTest fun finish() {
        session.close()
        server.shutdown()
    }

    private fun reply(body: String) {
        server.enqueue(MockResponse().setHeader("Content-Type", "application/json").setBody(body))
    }

    @Test fun todoUsesOnlyGetAndEncodesCursorAndListIds() = runBlocking {
        reply("""{"available":true}""")
        reply("""{"lists":[{"id":"x/y","displayName":"A"}]}""")
        val item = """{"id":"one","title":"test","status":"notStarted","assignment":{"sessionId":"s","phase":"waiting","attentionSessionId":"a","progress":{"total":2,"completed":1}}}"""
        reply("""{"tasks":[$item],"nextCursor":"skip:2"}""")
        reply("""{"task":$item,"results":[{"text":"ok"}]}""")
        val api = session.api
        assertTrue(api.deskAvailability().available)
        val list = api.deskLists().lists.single().id
        val page = api.deskPage(list, "token:a+b")
        assertEquals("a", page.tasks.single().assignment?.attentionSessionId)
        assertEquals("skip:2", page.nextCursor)
        assertEquals("ok", api.deskDetail(list, "one").results.single().text)
        val calls = List(4) { server.takeRequest() }
        assertTrue(calls.all { it.method == "GET" })
        assertEquals("/api/todo/lists/x%2Fy/tasks/one", calls.last().path)
        assertEquals("token:a+b", calls[2].requestUrl?.queryParameter("cursor"))
    }

    @Test fun statusAndExplicitPostMatchWebContract() = runBlocking {
        reply("""{"available":true,"books":[{"book_id":"b","name":"Library"}],"projects":["one"],"revision":"rev"}""")
        reply("""{"id":"r","state":"pending","book":"b","project":"one","links":[]}""")
        val status = session.api.knowledgeStatus("session")
        assertEquals("b", status.books.single().id)
        assertEquals("GET", server.takeRequest().method)
        val receipt = session.api.saveKnowledge("session", KnowledgeRequest("b","one","rev"))
        assertEquals("pending", receipt.state)
        val request = server.takeRequest()
        assertEquals("POST", request.method)
        assertEquals("/api/sessions/session/knowledge", request.path)
        val body = request.body.readUtf8()
        assertTrue(body.contains("\"book\":\"b\""))
        assertTrue(body.contains("\"revision\":\"rev\""))
        assertFalse(body.contains("retryId"))
    }
}
