package app.hapi.companion.feature.updates

import android.content.ClipData
import android.content.Context
import android.content.Intent
import android.content.pm.ApplicationInfo
import android.content.pm.PackageInfo
import android.content.pm.PackageManager
import android.net.Uri
import android.os.Build
import android.provider.Settings
import androidx.core.content.FileProvider
import java.io.File
import java.security.MessageDigest

class PreviewUpdateProvider : FileProvider()

@Suppress("DEPRECATION")
private fun PackageInfo.identity(): ApkIdentity {

    val certificates = if (Build.VERSION.SDK_INT >= 28) signingInfo?.apkContentsSigners else this.signatures
    val signers = certificates.orEmpty().map {
        MessageDigest.getInstance("SHA-256").digest(it.toByteArray()).joinToString("") { byte -> "%02x".format(byte) }
    }.toSet()
    return ApkIdentity(
        packageName, if (Build.VERSION.SDK_INT >= 28) longVersionCode else versionCode.toLong(), versionName, signers,
        requireNotNull(applicationInfo).flags and ApplicationInfo.FLAG_DEBUGGABLE != 0,
    )
}

/** Check both installed and archive identities. Android makes the final install decision. */
@Suppress("DEPRECATION")
internal fun verifyPreview(context: Context, apk: File, release: PreviewRelease) {
    val manager = context.packageManager
    val flags = if (Build.VERSION.SDK_INT >= 28) PackageManager.GET_SIGNING_CERTIFICATES
        else PackageManager.GET_SIGNATURES
    val installed = manager.getPackageInfo(context.packageName, flags).identity()
    val candidate = requireNotNull(manager.getPackageArchiveInfo(apk.absolutePath, flags)).identity()
    check(release.accepts(installed, candidate))
}

internal fun canInstallPreview(context: Context): Boolean = try {
    context.packageName == PREVIEW_APP && context.packageManager.canRequestPackageInstalls()
} catch (_: SecurityException) {
    false
}

/** Some Android variants only support the list, or silently close the per-app panel.
 * The permission dialog also lets users request the list explicitly. */
internal fun openInstallSettings(context: Context, listFirst: Boolean = false): Boolean {
    if (context.packageName != PREVIEW_APP) return false
    return launchInstallSettings(context.packageName, listFirst) { context.startActivity(it) }
}

internal fun launchInstallSettings(packageName: String, listFirst: Boolean, launch: (Intent) -> Unit): Boolean {
    val screens = buildList {
        if (!listFirst) add(Intent(Settings.ACTION_MANAGE_UNKNOWN_APP_SOURCES, Uri.fromParts("package", packageName, null)))
        add(Intent(Settings.ACTION_MANAGE_UNKNOWN_APP_SOURCES))
        add(Intent(Settings.ACTION_SETTINGS))
    }
    for (screen in screens) {
        try {
            launch(screen)
            return true
        } catch (_: android.content.ActivityNotFoundException) {
            continue
        } catch (_: SecurityException) {
            continue
        }
    }
    return false
}

internal fun openInstaller(context: Context, apk: File) {
    check(context.packageName == PREVIEW_APP && apk.isFile)
    val uri = FileProvider.getUriForFile(context, context.packageName + ".updates", apk)
    context.startActivity(Intent(Intent.ACTION_VIEW).apply {
        setDataAndType(uri, "application/vnd.android.package-archive")
        clipData = ClipData.newRawUri("HapiX", uri)
        addFlags(Intent.FLAG_GRANT_READ_URI_PERMISSION)
    })
}
