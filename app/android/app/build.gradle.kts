import java.io.FileInputStream
import java.util.Properties

plugins {
    id("com.android.application")
    // The Flutter Gradle Plugin must be applied after the Android and Kotlin Gradle plugins.
    id("dev.flutter.flutter-gradle-plugin")
}

// release 签名材料：先读 app/android/key.properties（本地或 CI 生成），再读 ANDROID_KEYSTORE_* 环境变量。
// 两处都没有时不允许静默打出 debug 签名的 release 包（正式发版流水线 CI 会写 key.properties）。
val keystorePropertiesFile = rootProject.file("key.properties")
val keystoreProperties = Properties().apply {
    if (keystorePropertiesFile.exists()) {
        FileInputStream(keystorePropertiesFile).use { load(it) }
    }
}

fun signingValue(propertyKey: String, envKey: String): String? =
    keystoreProperties.getProperty(propertyKey)?.takeIf { it.isNotBlank() }
        ?: System.getenv(envKey)?.takeIf { it.isNotBlank() }

val releaseStoreFile = signingValue("storeFile", "ANDROID_KEYSTORE_PATH")
    ?.let { file(it) }
    ?.takeIf { it.isFile }
val releaseStorePassword = signingValue("storePassword", "ANDROID_KEYSTORE_PASSWORD")
val releaseKeyAlias = signingValue("keyAlias", "ANDROID_KEY_ALIAS")
val releaseKeyPassword = signingValue("keyPassword", "ANDROID_KEY_PASSWORD")
val hasReleaseSigning = releaseStoreFile != null &&
    releaseStorePassword != null &&
    releaseKeyAlias != null &&
    releaseKeyPassword != null

val allowDebugSigning = project.findProperty("allowDebugSigning")?.toString() == "true"

if (hasReleaseSigning) {
    logger.info("release 签名：使用 $releaseStoreFile（alias=$releaseKeyAlias）")
} else if (allowDebugSigning) {
    logger.warn("release 签名：未找到正式签名材料，已通过 -P allowDebugSigning=true 显式启用 debug 签名（仅限本机调试）")
} else {
    logger.info("release 签名：没有 key.properties / ANDROID_KEYSTORE_* 环境变量，执行 release 打包任务将直接失败")
}

// 只在任务图里真的包含 release 打包/签名任务时拦截；assembleDebug / testDebugUnitTest / tasks / help 不受影响。
gradle.taskGraph.whenReady {
    val hasReleaseBuildTask = allTasks.any { task ->
        val name = task.name
        name.contains("Release") &&
            !name.startsWith("lintVital") &&
            !name.contains("UnitTest") &&
            !name.contains("test")
    }
    if (hasReleaseBuildTask && !hasReleaseSigning && !allowDebugSigning) {
        throw GradleException(
            "缺少 release 签名配置（key.properties 或 ANDROID_KEYSTORE_* 环境变量），" +
                "如本机调试确需 debug 签名请显式加 -P allowDebugSigning=true",
        )
    }
}

android {
    namespace = "top.zichuanlan.radar"
    compileSdk = flutter.compileSdkVersion
    ndkVersion = flutter.ndkVersion

    compileOptions {
        sourceCompatibility = JavaVersion.VERSION_17
        targetCompatibility = JavaVersion.VERSION_17
    }

    defaultConfig {
        applicationId = "top.zichuanlan.radar"
        // 钉在当前 Flutter SDK（3.50.2 FlutterExtension）解析出的同一版本，不随插件升级漂移。
        minSdk = 24
        targetSdk = 36
        // Uses the version code from pubspec.yaml. When using split APKs, 1000 * ABI_VERSION
        // is added automatically by Flutter. (https://developer.android.com/studio/build/configure-apk-splits#configure-APK-versions)
        // You can force using the value of versionCode by specifying the `-P force-version-code-ignoring-abi=true`
        // flag during build.
        versionCode = flutter.versionCode
        versionName = flutter.versionName
    }

    signingConfigs {
        if (hasReleaseSigning) {
            create("release") {
                storeFile = releaseStoreFile
                storePassword = releaseStorePassword
                keyAlias = releaseKeyAlias
                keyPassword = releaseKeyPassword
            }
        }
    }

    buildTypes {
        release {
            signingConfig = when {
                hasReleaseSigning -> signingConfigs.getByName("release")
                allowDebugSigning -> signingConfigs.getByName("debug")
                else -> null
            }
        }
    }
}

dependencies {
    // 只给 `src/test` 的纯 Kotlin 单测用（PendingItemQueue 的顺序/不丢条目），不进 APK。
    testImplementation("junit:junit:4.13.2")
}

kotlin {
    compilerOptions {
        jvmTarget = org.jetbrains.kotlin.gradle.dsl.JvmTarget.JVM_17
    }
}

flutter {
    source = "../.."
}
