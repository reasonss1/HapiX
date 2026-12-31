package app.hapi.companion

import androidx.compose.animation.core.FastOutSlowInEasing
import androidx.compose.animation.core.tween
import androidx.compose.animation.slideInHorizontally
import androidx.compose.animation.slideOutHorizontally
import androidx.compose.runtime.Composable
import androidx.navigation.NavGraphBuilder
import androidx.navigation.NavHostController
import androidx.navigation.compose.NavHost

/** Both navigation stacks use the same motion. The previous page travels a third as far. */
@Composable
internal fun HapiNavHost(
    navController: NavHostController,
    startDestination: String,
    builder: NavGraphBuilder.() -> Unit,
) {
    NavHost(
        navController = navController,
        startDestination = startDestination,
        enterTransition = { slideInHorizontally(tween(280, easing = FastOutSlowInEasing)) { width -> width } },
        exitTransition = { slideOutHorizontally(tween(280, easing = FastOutSlowInEasing)) { width -> -width / 3 } },
        popEnterTransition = { slideInHorizontally(tween(240, easing = FastOutSlowInEasing)) { width -> -width / 3 } },
        popExitTransition = { slideOutHorizontally(tween(240, easing = FastOutSlowInEasing)) { width -> width } },
        builder = builder,
    )
}
