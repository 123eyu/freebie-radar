package top.zichuanlan.radar

import android.content.Intent
import android.net.Uri
import android.os.Bundle
import io.flutter.embedding.android.FlutterActivity
import io.flutter.embedding.engine.FlutterEngine
import io.flutter.plugin.common.MethodChannel

/**
 * 唯一由原生承担的职责：把 `radar://auth/callback?...` 这个 deep link 交给 Dart。
 *
 * 为什么不引 app_links / uni_links：只需要「取一次回调、取完清掉」这一个动作，
 * 而本机的 Gradle/AGP 工具链对插件升级很敏感（见 app/README.md「构建环境注意」）。
 * Dart 侧对应 `lib/auth_links.dart` 的 PlatformAuthLinkSource。
 *
 * 两条路径都要接住：App 在后台时浏览器回调走 onNewIntent（launchMode=singleTop）；
 * 系统把 App 杀掉后用户点「打开」则是冷启动，回调跟着启动 Intent 一起进来。
 */
class MainActivity : FlutterActivity() {
    private var pendingLink: String? = null

    override fun onCreate(savedInstanceState: Bundle?) {
        super.onCreate(savedInstanceState)
        capture(intent)
    }

    override fun onNewIntent(intent: Intent) {
        super.onNewIntent(intent)
        setIntent(intent)
        capture(intent)
    }

    override fun configureFlutterEngine(flutterEngine: FlutterEngine) {
        super.configureFlutterEngine(flutterEngine)
        MethodChannel(flutterEngine.dartExecutor.binaryMessenger, CHANNEL)
            .setMethodCallHandler { call, result ->
                when (call.method) {
                    "takePendingLink" -> {
                        val link = pendingLink
                        pendingLink = null
                        // 同时清掉 Activity 的 Intent data：Activity 被系统重建（旋转、进程回收后恢复）
                        // 会重新走 onCreate 再读一次同一个链接，那就成了一条回调用两次。
                        intent?.data = null
                        result.success(link)
                    }
                    else -> result.notImplemented()
                }
            }
    }

    private fun capture(intent: Intent?) {
        val data: Uri = intent?.data ?: return
        if (data.scheme == "radar" && data.host == "auth") pendingLink = data.toString()
    }

    companion object {
        private const val CHANNEL = "top.zichuanlan.radar/auth_links"
    }
}
