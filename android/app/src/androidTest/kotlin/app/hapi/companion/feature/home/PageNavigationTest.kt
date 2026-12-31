package app.hapi.companion.feature.home

import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.material3.Surface
import androidx.compose.runtime.Composable
import androidx.compose.ui.Modifier
import androidx.compose.ui.platform.testTag
import androidx.compose.ui.test.*
import androidx.compose.ui.test.junit4.createComposeRule
import androidx.compose.ui.unit.dp
import androidx.navigation.NavHostController
import androidx.navigation.compose.composable
import androidx.navigation.compose.rememberNavController
import app.hapi.companion.HapiNavHost
import app.hapi.companion.R
import app.hapi.companion.ui.components.PageBackButton
import app.hapi.companion.ui.theme.HapiTheme
import org.junit.Assert.assertTrue
import org.junit.Rule
import org.junit.Test

class PageNavigationTest {
    @get:Rule val compose = createComposeRule()
    private lateinit var nav: NavHostController

    @Composable private fun Page(id: String) {
        Surface(Modifier.fillMaxSize().testTag(id)) {
            Box {
                if (id != "home") PageBackButton({ nav.popBackStack() }, R.string.chat_back)
            }
        }
    }

    @Test fun pushMovesLeftAndBackReturnsOneLevelAtATime() {
        compose.setContent {
            HapiTheme {
                nav = rememberNavController()
                HapiNavHost(nav, "home") {
                    composable("home") { Page("home") }
                    composable("topic") { Page("topic") }
                    composable("details") { Page("details") }
                }
            }
        }
        compose.waitForIdle()
        compose.onNodeWithTag("page-back").assertDoesNotExist()
        fun checkMotion(parent: String, child: String, entering: Boolean) {
            compose.mainClock.autoAdvance = false
            try {
                if (entering) compose.runOnUiThread { nav.navigate(child) }
                else compose.onNodeWithTag("page-back").assertWidthIsAtLeast(48.dp)
                    .assertHeightIsAtLeast(48.dp).performClick()
                compose.mainClock.advanceTimeBy(112)
                val left = compose.onNodeWithTag(parent).getUnclippedBoundsInRoot()
                val right = compose.onNodeWithTag(child).getUnclippedBoundsInRoot()
                assertTrue("parent moves left of origin: $left", left.left < 0.dp && left.right > 0.dp)
                assertTrue("child stays on the right during motion: $right", right.left > 0.dp && right.left < left.right)
                compose.mainClock.advanceTimeBy(380)
            } finally {
                compose.mainClock.autoAdvance = true
            }
            compose.waitForIdle()
            compose.onNodeWithTag(if (entering) parent else child).assertDoesNotExist()
            compose.onNodeWithTag(if (entering) child else parent).assertIsDisplayed()
        }
        checkMotion("home", "topic", true)
        checkMotion("topic", "details", true)
        checkMotion("topic", "details", false)
        checkMotion("home", "topic", false)
        compose.onNodeWithTag("page-back").assertDoesNotExist()
    }
}
