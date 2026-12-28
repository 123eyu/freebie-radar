package top.zichuanlan.radar

import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNotNull
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Test

/** 队列落盘与跨实例回读：进程回收后动作不能丢。 */
class PendingActionQueueTest {
    private class MemoryActionStore(private var value: String? = null) : PendingActionStore {
        override fun read(): String? = value
        override fun write(value: String?) {
            this.value = value
        }
    }

    @Test
    fun `按触发顺序取出动作，取空后返回 null`() {
        val queue = PendingActionQueue()
        queue.add(101, PushActionReceiver.ACTION_STAR)
        queue.add(202, PushActionReceiver.ACTION_HIDE)

        assertEquals(
            listOf(
                PendingNotificationAction(101, PushActionReceiver.ACTION_STAR),
                PendingNotificationAction(202, PushActionReceiver.ACTION_HIDE),
            ),
            queue.snapshot(),
        )
        assertEquals(PendingNotificationAction(101, PushActionReceiver.ACTION_STAR), queue.take())
        assertEquals(PendingNotificationAction(202, PushActionReceiver.ACTION_HIDE), queue.take())
        assertNull(queue.take())
    }

    @Test
    fun `非法 id 或未知动作不入队`() {
        val queue = PendingActionQueue()
        queue.add(0, PushActionReceiver.ACTION_STAR)
        queue.add(-5, PushActionReceiver.ACTION_HIDE)
        queue.add(42, "unknown")

        assertNull(queue.take())
    }

    @Test
    fun `入队落盘，新实例跨进程重启后能回读`() {
        val store = MemoryActionStore()
        val first = PendingActionQueue(store)
        first.add(101, PushActionReceiver.ACTION_STAR)
        first.add(202, PushActionReceiver.ACTION_HIDE)

        val restarted = PendingActionQueue(store)
        assertEquals(
            listOf(
                PendingNotificationAction(101, PushActionReceiver.ACTION_STAR),
                PendingNotificationAction(202, PushActionReceiver.ACTION_HIDE),
            ),
            restarted.snapshot(),
        )
    }

    @Test
    fun `take 后同步从落盘里移除，取空后存储清空`() {
        val store = MemoryActionStore()
        val queue = PendingActionQueue(store)
        queue.add(101, PushActionReceiver.ACTION_STAR)
        queue.add(202, PushActionReceiver.ACTION_HIDE)

        assertEquals(PendingNotificationAction(101, PushActionReceiver.ACTION_STAR), queue.take())
        val afterOne = PendingActionQueue(store)
        assertEquals(listOf(PendingNotificationAction(202, PushActionReceiver.ACTION_HIDE)), afterOne.snapshot())

        assertNotNull(afterOne.take())
        assertNull(store.read())
        assertNull(PendingActionQueue(store).take())
    }

    @Test
    fun `损坏的落盘数据被忽略，不影响后续动作`() {
        val store = MemoryActionStore("garbage\n0|star\n-1|hide\n7|unknown\n8|hide")
        val queue = PendingActionQueue(store)
        assertEquals(listOf(PendingNotificationAction(8, PushActionReceiver.ACTION_HIDE)), queue.snapshot())
    }

    @Test
    fun `clear 清空内存与落盘`() {
        val store = MemoryActionStore()
        val queue = PendingActionQueue(store)
        queue.add(101, PushActionReceiver.ACTION_STAR)
        queue.clear()
        assertTrue(queue.snapshot().isEmpty())
        assertNull(store.read())
        assertFalse(PendingActionQueue(store).snapshot().isNotEmpty())
    }
    @Test
    fun `peek 不移除动作，ack 成功确认后才移除并落盘`() {
        val store = MemoryActionStore()
        val queue = PendingActionQueue(store)
        queue.add(101, PushActionReceiver.ACTION_STAR)

        assertEquals(PendingNotificationAction(101, PushActionReceiver.ACTION_STAR, 0), queue.peek())
        assertEquals(1, queue.snapshot().size)
        assertEquals(1, PendingActionQueue(store).snapshot().size)

        assertTrue(queue.ack(101, PushActionReceiver.ACTION_STAR))
        assertNull(queue.peek())
        assertNull(store.read())
        assertTrue(PendingActionQueue(store).snapshot().isEmpty())
        assertFalse(queue.ack(101, PushActionReceiver.ACTION_STAR))
    }

    @Test
    fun `失败计数 recordFailure 持久化跨进程保留`() {
        val store = MemoryActionStore()
        val queue = PendingActionQueue(store)
        queue.add(101, PushActionReceiver.ACTION_STAR)

        assertTrue(queue.recordFailure(101, PushActionReceiver.ACTION_STAR))
        assertEquals(1, queue.peek()!!.failures)
        assertEquals(1, PendingActionQueue(store).snapshot().single().failures)
        assertTrue(queue.recordFailure(101, PushActionReceiver.ACTION_STAR))
        assertEquals(2, PendingActionQueue(store).snapshot().single().failures)
        assertTrue(queue.ack(101, PushActionReceiver.ACTION_STAR))
    }

    @Test
    fun `按 (itemId, action) 去重且不重置失败计数`() {
        val queue = PendingActionQueue(MemoryActionStore())
        queue.add(7, PushActionReceiver.ACTION_STAR)
        queue.add(7, PushActionReceiver.ACTION_STAR)
        queue.add(7, PushActionReceiver.ACTION_HIDE)
        queue.recordFailure(7, PushActionReceiver.ACTION_STAR)
        queue.add(7, PushActionReceiver.ACTION_STAR)

        assertEquals(
            listOf(
                PendingNotificationAction(7, PushActionReceiver.ACTION_STAR, 1),
                PendingNotificationAction(7, PushActionReceiver.ACTION_HIDE, 0),
            ),
            queue.snapshot(),
        )
    }

    @Test
    fun `上限 100 条满则丢最旧并落盘`() {
        val store = MemoryActionStore()
        val queue = PendingActionQueue(store)
        for (id in 1..105) {
            queue.add(id, PushActionReceiver.ACTION_STAR)
        }
        assertEquals(100, queue.snapshot().size)
        assertEquals(6, queue.snapshot().first().itemId)
        assertEquals(105, queue.snapshot().last().itemId)

        val restarted = PendingActionQueue(store).snapshot()
        assertEquals(100, restarted.size)
        assertEquals(6, restarted.first().itemId)
    }

    @Test
    fun `连续失败 5 次按毒丸丢弃并回调 onDrop`() {
        val store = MemoryActionStore()
        val dropped = mutableListOf<PendingNotificationAction>()
        val queue = PendingActionQueue(store, onDrop = { dropped.add(it) })
        queue.add(9, PushActionReceiver.ACTION_HIDE)

        for (attempt in 1..4) {
            assertTrue(queue.recordFailure(9, PushActionReceiver.ACTION_HIDE))
            assertEquals(attempt, PendingActionQueue(store).snapshot().single().failures)
            assertTrue(dropped.isEmpty())
        }
        assertFalse(queue.recordFailure(9, PushActionReceiver.ACTION_HIDE))
        assertNull(queue.peek())
        assertNull(store.read())
        assertEquals(listOf(PendingNotificationAction(9, PushActionReceiver.ACTION_HIDE, 5)), dropped)
        assertFalse(queue.recordFailure(9, PushActionReceiver.ACTION_HIDE))
        assertTrue(queue.snapshot().isEmpty())
    }

    @Test
    fun `旧格式两行落盘数据兼容回读`() {
        val store = MemoryActionStore("101|star\n102|hide|2\n103|hide|bad")
        val queue = PendingActionQueue(store)
        assertEquals(
            listOf(
                PendingNotificationAction(101, PushActionReceiver.ACTION_STAR, 0),
                PendingNotificationAction(102, PushActionReceiver.ACTION_HIDE, 2),
            ),
            queue.snapshot(),
        )
    }
}
