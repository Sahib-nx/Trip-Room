package io.github.sahibnx.triproom.updater

import android.net.Uri
import android.os.Build
import io.github.expo.modules.v2.ExpoModule
import io.github.expo.modules.v2.JS
import io.github.expo.modules.v2.Module
import io.github.expo.modules.v2.react.androidContext
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.withContext
import java.io.File
import java.io.FileInputStream
import java.security.MessageDigest

@ExpoModule("TripRoomAndroidUpdater")
class AndroidUpdaterModule : Module() {
  @JS
  fun canRequestPackageInstalls(): Boolean {
    return if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.O) {
      androidContext.packageManager.canRequestPackageInstalls()
    } else {
      true
    }
  }

  @JS
  fun getDeviceAbi(): String {
    for (abi in Build.SUPPORTED_ABIS) {
      if (abi == "arm64-v8a" || abi == "armeabi-v7a") {
        return abi
      }
    }
    return "arm64-v8a"
  }

  @JS
  suspend fun sha256File(fileUri: String): String = withContext(Dispatchers.IO) {
    val path = if (fileUri.startsWith("file://")) {
      Uri.parse(fileUri).path ?: throw IllegalArgumentException("Invalid file URI: $fileUri")
    } else {
      fileUri
    }

    val file = File(path)
    if (!file.exists()) {
      throw IllegalArgumentException("Downloaded APK file does not exist.")
    }

    val digest = MessageDigest.getInstance("SHA-256")
    val buffer = ByteArray(64 * 1024)
    FileInputStream(file).use { input ->
      while (true) {
        val read = input.read(buffer)
        if (read <= 0) break
        digest.update(buffer, 0, read)
      }
    }

    val hashBytes = digest.digest()
    val hex = StringBuilder(hashBytes.size * 2)
    for (b in hashBytes) {
      val v = b.toInt() and 0xFF
      hex.append("0123456789abcdef"[v ushr 4])
      hex.append("0123456789abcdef"[v and 0x0F])
    }
    hex.toString()
  }
}
