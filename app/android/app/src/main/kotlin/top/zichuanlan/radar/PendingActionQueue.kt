package top.zichuanlan.radar

import android.content.Context
import android.content.SharedPreferences

/**
 * 冷启动或 Activity 未挂载时收到的通知快捷动作（收藏 / 关闭）：按触发顺序排队。
 * [failures] 是持久化的连续失败次数，达到上限后按毒丸丢弃，避免无限重试。
 */
data class PendingNotificationAction(val itemId: Int, val action: String, val failures: Int = 0)

/** 队列落盘的最小接口：测试用内存实现，正式用 SharedPreferences。 */
interface PendingActionStore {
    fun read(): String?
    fun write(value: String?)
}

class PrefsActionStore(
    private val prefs: SharedPreferences,
    private val key: String = KEY,
) : PendingActionStore {
    override fun read(): String? = prefs.getString(key, null)
    override fun write(value: String?) {
        prefs.edit().apply {
            if (value == null) remove(key) else putString(key, value)
        }.apply()
    }

    companion object {
        const val KEY = "pending_notification_actions"
        const val PREFS_NAME = "radar_push"

        fun forContext(context: Context): PrefsActionStore =
            PrefsActionStore(context.applicationContext.getSharedPreferences(PREFS_NAME, Context.MODE_PRIVATE))
    }
}

/**
 * 通知快捷动作队列。
 *
 * - 只有远端 API 执行成功后由 Dart 调 [ack] 移除；失败调 [recordFailure] 累加持久化失败次数。
 * - 按 `(itemId, action)` 去重、最多保留 [MAX_SIZE] 条（满则丢最旧）；连续失败 [MAX_FAILURES] 次丢弃。
 * - 入队/出队/失败计数都同步落盘，跨进程重启不丢动作与计数。
 */
class PendingActionQueue(
    private val store: PendingActionStore? = null,
    private val onDrop: (PendingNotificationAction) -> Unit = {},
) {
    private val items = ArrayDeque<PendingNotificationAction>()

    init {
        val restored = ArrayList<PendingNotificationAction>()
        store?.read()?.let { raw ->
            for (line in raw.split('\n')) {
                val parsed = parse(line) ?: continue
                if (restored.none { it.itemId == parsed.itemId && it.action == parsed.action }) {
                    restored.add(parsed)
                }
            }
        }
        items.addAll(restored.takeLast(MAX_SIZE))
    }

    /** 入队（去重 + 上限 100 丢最旧）；非正数 id 或未知动作直接忽略。 */
    @Synchronized
    fun add(itemId: Int, action: String) {
        if (!isValidAction(itemId, action)) return
        if (items.any { it.itemId == itemId && it.action == action }) return
        while (items.size >= MAX_SIZE) {
            items.removeFirst()
        }
        items.addLast(PendingNotificationAction(itemId, action))
        persist()
    }

    /** 看队首但不移除：配合 [ack] / [recordFailure] 做到「成功才确认」。 */
    @Synchronized
    fun peek(): PendingNotificationAction? = items.firstOrNull()

    /** 远端执行成功后移除该 `(itemId, action)`。 */
    @Synchronized
    fun ack(itemId: Int, action: String): Boolean {
        val removed = items.removeAll { it.itemId == itemId && it.action == action }
        if (removed) persist()
        return removed
    }

    /**
     * 记录一次执行失败（落盘）：返回 true 表示仍保留在队列待重试；
     * 达到 [maxFailures] 次则移除并按毒丸丢弃，返回 false。
     */
    @Synchronized
    fun recordFailure(itemId: Int, action: String, maxFailures: Int = MAX_FAILURES): Boolean {
        val index = items.indexOfFirst { it.itemId == itemId && it.action == action }
        if (index < 0) return false
        val current = items[index]
        val nextFailures = current.failures + 1
        if (nextFailures >= maxFailures) {
            items.removeAt(index)
            persist()
            onDrop(current.copy(failures = nextFailures))
            return false
        }
        items[index] = current.copy(failures = nextFailures)
        persist()
        return true
    }

    /** 取队首（旧接口兼容保留）；新代码优先用 peek + ack。 */
    @Synchronized
    fun take(): PendingNotificationAction? {
        if (items.isEmpty()) return null
        val next = items.removeFirst()
        persist()
        return next
    }

    /** 清空队列（换接口地址时旧站点的动作不能再执行）。 */
    @Synchronized
    fun clear() {
        if (items.isEmpty()) return
        items.clear()
        persist()
    }

    /** 只读快照，测试与排障用。 */
    @Synchronized
    fun snapshot(): List<PendingNotificationAction> = items.toList()

    private fun persist() {
        val store = store ?: return
        if (items.isEmpty()) {
            store.write(null)
        } else {
            store.write(items.joinToString("\n") { "${it.itemId}|${it.action}|${it.failures}" })
        }
    }

    private fun parse(line: String): PendingNotificationAction? {
        val parts = line.trim().split('|')
        if (parts.size != 2 && parts.size != 3) return null
        val itemId = parts[0].toIntOrNull() ?: return null
        val action = parts[1]
        if (!isValidAction(itemId, action)) return null
        val failures = if (parts.size == 3) (parts[2].toIntOrNull() ?: return null).coerceAtLeast(0) else 0
        return PendingNotificationAction(itemId, action, failures)
    }

    companion object {
        const val MAX_SIZE = 100
        const val MAX_FAILURES = 5

        internal fun isValidAction(itemId: Int, action: String): Boolean =
            itemId > 0 && (action == PushActionReceiver.ACTION_STAR || action == PushActionReceiver.ACTION_HIDE)
    }
}
