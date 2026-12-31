package app.hapi.companion.feature.sessions

import app.hapi.protocol.wire.SessionSummaryMetadata
import app.hapi.protocol.wire.WorktreeMetadata
import kotlin.test.Test
import kotlin.test.assertEquals

class ProjectFolderPathTest {
    @Test fun privateArticleTopicsUseOneFolderPerMachineWithoutGroupingRealProjects() {
        val parent = "/home/test/.hapix-articles"
        val first = "b78ca898-6f61-49d9-baa2-4567e0a718fa"
        val second = "4936faf0-1e62-4174-a945-59388defc603"
        assertEquals(parent, projectFolderPath(SessionSummaryMetadata(path = "$parent/$first")))
        assertEquals(parent, projectFolderPath(SessionSummaryMetadata(path = "$parent/$second")))
        assertEquals("$parent/project", projectFolderPath(SessionSummaryMetadata(path = "$parent/project")))
    }

    @Test fun windowsWorktreeAndCheckoutShareTheFoldKey() {
        val checkout = SessionSummaryMetadata(path = "C:\\work\\repo")
        val tree = checkout.copy(path = "C:\\trees\\topic", worktree = WorktreeMetadata("C:/work/repo", "topic", "topic"))
        assertEquals("C:/work/repo", projectFolderPath(checkout))
        assertEquals(projectFolderPath(checkout), projectFolderPath(tree))
        assertEquals("/work/foo\\bar", projectFolderPath(SessionSummaryMetadata(path = "/work/foo\\bar")))
    }
}
