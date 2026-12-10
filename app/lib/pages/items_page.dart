import 'package:material_ui/material_ui.dart';

import '../api.dart';
import '../app_config.dart';
import '../models.dart';

/// 列表拉取函数。抽成参数是为了让 widget 测试能注入假数据，不碰真网络。
typedef ItemsFetcher = Future<List<RadarItem>> Function(String baseUrl);

/// 唯一的页面：把本站最新一批福利列出来。
///
/// 只有加载中 / 失败 / 空 / 有数据四种状态，不做登录、详情、收藏。
class ItemsPage extends StatefulWidget {
  const ItemsPage({
    super.key,
    this.initialBaseUrl = AppConfig.defaultBaseUrl,
    this.fetcher = fetchItems,
  });

  final String initialBaseUrl;
  final ItemsFetcher fetcher;

  @override
  State<ItemsPage> createState() => _ItemsPageState();
}

class _ItemsPageState extends State<ItemsPage> {
  late String _baseUrl;
  late Future<List<RadarItem>> _itemsFuture;

  @override
  void initState() {
    super.initState();
    _baseUrl = AppConfig.normalize(widget.initialBaseUrl);
    _itemsFuture = widget.fetcher(_baseUrl);
  }

  Future<void> _reload() async {
    final future = widget.fetcher(_baseUrl);
    setState(() => _itemsFuture = future);
    // 下拉刷新要等这次请求真的结束再收圈，失败也要收，否则转圈停不下来。
    await future.catchError((Object _) => <RadarItem>[]);
  }

  void _applyBaseUrl(String value) {
    final next = AppConfig.normalize(value);
    if (next.isEmpty || next == _baseUrl) return;
    setState(() {
      _baseUrl = next;
      _itemsFuture = widget.fetcher(next);
    });
  }

  Future<void> _editBaseUrl() async {
    final value = await showDialog<String>(
      context: context,
      builder: (context) => _BaseUrlDialog(initialValue: _baseUrl),
    );
    if (value != null) _applyBaseUrl(value);
  }

  @override
  Widget build(BuildContext context) {
    final theme = Theme.of(context);
    return Scaffold(
      appBar: AppBar(
        title: Column(
          crossAxisAlignment: CrossAxisAlignment.start,
          mainAxisSize: MainAxisSize.min,
          children: [
            const Text('资源雷达'),
            Text(
              _baseUrl,
              style: theme.textTheme.labelSmall?.copyWith(
                color: theme.colorScheme.onSurfaceVariant,
              ),
            ),
          ],
        ),
        actions: [
          IconButton(
            onPressed: _editBaseUrl,
            icon: const Icon(Icons.settings_outlined),
            tooltip: '修改接口地址',
          ),
        ],
      ),
      body: FutureBuilder<List<RadarItem>>(
        future: _itemsFuture,
        builder: (context, snapshot) {
          if (snapshot.connectionState != ConnectionState.done) {
            return const Center(child: CircularProgressIndicator());
          }
          if (snapshot.hasError) {
            return _ErrorView(
              message: '${snapshot.error}',
              onRetry: _reload,
              onEditBaseUrl: _editBaseUrl,
            );
          }
          final items = snapshot.data ?? const <RadarItem>[];
          if (items.isEmpty) {
            return RefreshIndicator(
              onRefresh: _reload,
              child: ListView(
                children: const [
                  SizedBox(height: 120),
                  Center(child: Text('这一批没有条目')),
                ],
              ),
            );
          }
          return RefreshIndicator(
            onRefresh: _reload,
            child: ListView.separated(
              physics: const AlwaysScrollableScrollPhysics(),
              itemCount: items.length,
              separatorBuilder: (_, _) => const Divider(height: 1, indent: 20),
              itemBuilder: (context, index) => _ItemTile(item: items[index]),
            ),
          );
        },
      ),
    );
  }
}

class _ItemTile extends StatelessWidget {
  const _ItemTile({required this.item});

  final RadarItem item;

  @override
  Widget build(BuildContext context) {
    final theme = Theme.of(context);
    return ListTile(
      title: Text(
        item.title,
        maxLines: 2,
        overflow: TextOverflow.ellipsis,
        style: theme.textTheme.bodyLarge,
      ),
      subtitle: Padding(
        padding: const EdgeInsets.only(top: 4),
        child: Text(
          '${item.sourceId} · ${formatTime(item.publishedAt)}',
          maxLines: 1,
          overflow: TextOverflow.ellipsis,
          style: theme.textTheme.bodySmall?.copyWith(
            color: theme.colorScheme.onSurfaceVariant,
          ),
        ),
      ),
    );
  }
}

class _ErrorView extends StatelessWidget {
  const _ErrorView({
    required this.message,
    required this.onRetry,
    required this.onEditBaseUrl,
  });

  final String message;
  final Future<void> Function() onRetry;
  final VoidCallback onEditBaseUrl;

  @override
  Widget build(BuildContext context) {
    final theme = Theme.of(context);
    return ListView(
      padding: const EdgeInsets.all(20),
      children: [
        const SizedBox(height: 24),
        Icon(Icons.cloud_off, size: 40, color: theme.colorScheme.error),
        const SizedBox(height: 12),
        Text(
          '加载失败',
          textAlign: TextAlign.center,
          style: theme.textTheme.titleMedium,
        ),
        const SizedBox(height: 8),
        Text(
          '下面是接口返回 / 抛出的原文，未做任何包装。',
          textAlign: TextAlign.center,
          style: theme.textTheme.bodySmall?.copyWith(
            color: theme.colorScheme.onSurfaceVariant,
          ),
        ),
        const SizedBox(height: 16),
        Container(
          padding: const EdgeInsets.all(12),
          decoration: BoxDecoration(
            color: theme.colorScheme.surfaceContainerHighest,
            borderRadius: BorderRadius.circular(12),
          ),
          child: SelectableText(
            message,
            style: theme.textTheme.bodySmall?.copyWith(
              fontFamily: 'monospace',
              color: theme.colorScheme.onSurface,
            ),
          ),
        ),
        const SizedBox(height: 20),
        Row(
          mainAxisAlignment: MainAxisAlignment.center,
          children: [
            FilledButton.tonalIcon(
              onPressed: () => onRetry(),
              icon: const Icon(Icons.refresh),
              label: const Text('重试'),
            ),
            const SizedBox(width: 12),
            TextButton.icon(
              onPressed: onEditBaseUrl,
              icon: const Icon(Icons.link),
              label: const Text('修改地址'),
            ),
          ],
        ),
      ],
    );
  }
}

/// 改接口地址的弹窗。
///
/// controller 由它自己持有：如果在 `showDialog` 返回后立刻 dispose，
/// 关闭动画还在用这个 controller，会触发 `_dependents.isEmpty` 断言红屏。
class _BaseUrlDialog extends StatefulWidget {
  const _BaseUrlDialog({required this.initialValue});

  final String initialValue;

  @override
  State<_BaseUrlDialog> createState() => _BaseUrlDialogState();
}

class _BaseUrlDialogState extends State<_BaseUrlDialog> {
  late final TextEditingController _controller;

  @override
  void initState() {
    super.initState();
    _controller = TextEditingController(text: widget.initialValue);
  }

  @override
  void dispose() {
    _controller.dispose();
    super.dispose();
  }

  void _submit() => Navigator.of(context).pop(_controller.text);

  @override
  Widget build(BuildContext context) {
    return AlertDialog(
      title: const Text('接口地址'),
      content: Column(
        mainAxisSize: MainAxisSize.min,
        crossAxisAlignment: CrossAxisAlignment.start,
        children: [
          TextField(
            controller: _controller,
            autofocus: true,
            keyboardType: TextInputType.url,
            decoration: const InputDecoration(
              labelText: 'baseUrl',
              hintText: 'http://10.0.2.2:8788',
            ),
            onSubmitted: (_) => _submit(),
          ),
          const SizedBox(height: 12),
          Text(
            '模拟器用 10.0.2.2 访问宿主机的 127.0.0.1；真机填内网 IP。',
            style: Theme.of(context).textTheme.bodySmall,
          ),
        ],
      ),
      actions: [
        TextButton(
          onPressed: () => Navigator.of(context).pop(),
          child: const Text('取消'),
        ),
        FilledButton(onPressed: _submit, child: const Text('保存并重载')),
      ],
    );
  }
}

/// 列表里的时间：一周内说相对时间，更久给日期。
String formatTime(DateTime? time) {
  if (time == null) return '时间未知';
  final diff = DateTime.now().difference(time);
  if (diff.inMinutes < 1) return '刚刚';
  if (diff.inMinutes < 60) return '${diff.inMinutes} 分钟前';
  if (diff.inHours < 24) return '${diff.inHours} 小时前';
  if (diff.inDays < 7) return '${diff.inDays} 天前';
  final month = time.month.toString().padLeft(2, '0');
  final day = time.day.toString().padLeft(2, '0');
  return '${time.year}-$month-$day';
}
