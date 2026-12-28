package top.zichuanlan.radar

import android.content.BroadcastReceiver
import android.content.Context
import android.content.Intent
import android.util.Log

/**
 * 接收条目通知上的快捷动作（「收藏」 / 「关闭」）。
 *
 * 不拉起 MainActivity 详情页：App 活着时直接走 MethodChannel 交给 Dart 执行，
 * 没挂载时暂存进队列（落盘），等下次启动后由 Dart 取走。
 */
class PushActionReceiver : BroadcastReceiver() {
    override fun onReceive(context: Context, intent: Intent?) {
        if (intent == null || !isAllowedIntentAction(intent.action)) return
        val itemId = intent?.getIntExtra(PushService.EXTRA_ITEM_ID, 0) ?: 0
        val action = intent?.getStringExtra(PushService.EXTRA_ACTION)
        receiveAction(intent?.action, itemId, action, onAction, pendingActions(context))
    }

    companion object {
        const val ACTION_STAR = "star"
        const val ACTION_HIDE = "hide"

        @Volatile
        private var sharedQueue: PendingActionQueue? = null

        /** 进程内共享队列：首次访问按 context 建带 SharedPreferences 落盘的实例。 */
        @Synchronized
        fun pendingActions(context: Context): PendingActionQueue =
            sharedQueue ?: PendingActionQueue(
                PrefsActionStore.forContext(context),
                onDrop = { dropped ->
                    Log.w("PendingActionQueue", "快捷动作连续失败丢弃：itemId=${dropped.itemId} action=${dropped.action}")
                },
            ).also { sharedQueue = it }

        /** 测试用：注入队列，返回旧实例以便还原。 */
        @Synchronized
        fun setPendingActionsForTest(queue: PendingActionQueue?): PendingActionQueue? {
            val previous = sharedQueue
            sharedQueue = queue
            return previous
        }

        /** MainActivity 挂载 MethodChannel 后注册；销毁时置空。 */
        var onAction: ((Int, String) -> Unit)? = null

        /** 只接受本通知快捷动作的两个显式 intent action，拒绝其他应用发来的任意广播。 */
        fun isAllowedIntentAction(intentAction: String?): Boolean =
            intentAction == PushService.ACTION_ITEM_STAR || intentAction == PushService.ACTION_ITEM_HIDE

        /**
         * BroadcastReceiver 入口纯逻辑：先校验 `intent.action` 白名单，再走 [dispatch]。
         * 抽成纯函数以便 JVM 单测直接覆盖 Receiver 的 action 过滤。
         */
        fun receiveAction(
            intentAction: String?,
            itemId: Int,
            action: String?,
            callback: ((Int, String) -> Unit)?,
            queue: PendingActionQueue,
        ) {
            if (!isAllowedIntentAction(intentAction)) return
            dispatch(itemId, action, callback, queue)
        }

        /**
         * 两条分支：有回调（App 活着）直接交给 Dart；无回调（冷启动/后台）入队落盘。
         */
        fun dispatch(
            itemId: Int,
            action: String?,
            callback: ((Int, String) -> Unit)?,
            queue: PendingActionQueue,
        ) {
            if (itemId <= 0 || (action != ACTION_STAR && action != ACTION_HIDE)) return
            if (callback != null) {
                callback(itemId, action)
            } else {
                queue.add(itemId, action)
            }
        }
    }
}
