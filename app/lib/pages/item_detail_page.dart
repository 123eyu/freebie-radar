import 'package:flutter/services.dart';
import 'package:material_ui/material_ui.dart';

import '../api.dart';
import '../app_state.dart';
import '../content_html.dart';
import '../design/tokens.dart';
import '../feedback.dart';
import '../format.dart';
import '../models.dart';
import '../widgets/item_thumb.dart';
import '../widgets/item_tile.dart';
import 'login_page.dart';

/// 详情页对列表的回写：状态变了就立刻同步回列表，不靠返回时传值。
typedef ItemChanged = void Function(RadarItem item, {bool removed, bool restored});

/// 条目详情：先领福利（码与结论在封面前），再看正文。
class ItemDetailPage extends StatefulWidget {
  const ItemDetailPage({
    super.key,
    required this.item,
    required this.onChanged,
    this.onOpenUrl,
    this.onShare,
  });

  final RadarItem item;
  final ItemChanged onChanged;
  final Future<bool> Function(String url)? onOpenUrl;
  final Future<bool> Function(String title, String url)? onShare;

  @override
  State<ItemDetailPage> createState() => _ItemDetailPageState();
}

class _ItemDetailPageState extends State<ItemDetailPage> {
  late RadarItem _item = widget.item;
  bool _loading = true;
  String? _detailError;
  final Set<String> _busyActions = <String>{};
  bool _aiExpanded = false;

  @override
  void initState() {
    super.initState();
    _loadDetail();
  }

  Future<void> _loadDetail() async {
    final api = AppScope.read(context).api;
    setState(() {
      _loading = true;
      _detailError = null;
    });
    try {
      final full = await api.item(_item.id);
      if (!mounted) return;
      setState(() {
        _item = full;
        _loading = false;
      });
    } on ApiFailure catch (error) {
      if (!mounted) return;
      setState(() {
        _detailError = error.message;
        _loading = false;
      });
    }
  }

  /// 每个动作独立 busy：收藏请求中只禁收藏键，主 CTA 与其它键照常可点。
  Future<void> _guarded(String key, Future<void> Function() action) async {
    if (_busyActions.contains(key)) return;
    setState(() => _busyActions.add(key));
    try {
      await action();
    } on ApiFailure catch (error) {
      if (!mounted) return;
      if (error.needLogin) {
        showLoginPrompt(context, action: '这个操作', onLogin: _openLogin);
      } else {
        showMessage(context, error.message);
      }
    } finally {
      if (mounted) setState(() => _busyActions.remove(key));
    }
  }

  Future<void> _openLogin() async {
    final ok = await Navigator.of(context).push<bool>(
      MaterialPageRoute(builder: (_) => const LoginPage()),
    );
    if (ok == true && mounted) await _loadDetail();
  }

  void _toggleStar() {
    _guarded('star', () async {
      final state = AppScope.read(context);
      if (!state.isLoggedIn) {
        showLoginPrompt(context, action: '收藏', onLogin: _openLogin);
        return;
      }
      final next = !_item.starred;
      hapticImpact();
      final result = await state.setStarred(_item, next);
      if (!mounted) return;
      setState(() => _item = _item.copyWith(starred: result?.starred ?? next));
      widget.onChanged(_item);
    });
  }

  void _toggleRead() {
    _guarded('read', () async {
      final state = AppScope.read(context);
      final next = !state.isRead(_item);
      hapticImpact();
      final result = await state.setRead(_item, next);
      if (!mounted) return;
      setState(() => _item = _item.copyWith(read: result?.read ?? next));
      widget.onChanged(_item);
    });
  }

  void _close() {
    _guarded('close', () async {
      final state = AppScope.read(context);
      if (!state.isLoggedIn) {
        showLoginPrompt(context, action: '关闭条目', onLogin: _openLogin);
        return;
      }
      final messenger = ScaffoldMessenger.of(context);
      final onChanged = widget.onChanged;
      hapticImpact();
      final result = await state.setHidden(_item, true);
      if (!mounted) return;
      setState(() => _item = _item.copyWith(status: (result?.hidden ?? true) ? 'ignored' : 'active'));
      onChanged(_item, removed: true);
      Navigator.of(context).pop();
      final item = _item.copyWith(status: 'active');
      showUndoMessageOn(messenger, '已关闭这条', () async {
        hapticImpact();
        try {
          await state.setHidden(item, false);
          onChanged(item, restored: true);
        } on ApiFailure catch (error) {
          showMessageOn(messenger, error.message);
        }
      });
    });
  }

  Future<void> _openOriginal() async {
    final url = _item.url?.trim();
    if (url == null || url.isEmpty) return;
    await _guarded('open', () async {
      final opener = widget.onOpenUrl ?? openExternalUrl;
      final ok = await opener(url);
      if (!mounted) return;
      if (!ok) {
        showMessage(context, '没有应用能打开这个链接：\n$url');
        return;
      }
      final state = AppScope.read(context);
      if (!state.isRead(_item)) {
        try {
          final result = await state.setRead(_item, true);
          if (!mounted) return;
          setState(() => _item = _item.copyWith(read: result?.read ?? true));
          widget.onChanged(_item);
        } on ApiFailure catch (error) {
          if (mounted) showMessage(context, error.message);
        }
      }
    });
  }

  Future<void> _share() {
    return _guarded('share', () async {
      final url = _item.url?.trim();
      if (url == null || url.isEmpty) {
        showMessage(context, '这条没有原文链接');
        return;
      }
      final sharer = widget.onShare ?? shareItem;
      final ok = await sharer(_item.title, url);
      if (!mounted) return;
      if (!ok) showMessage(context, '没有应用能分享这个链接：\n$url');
    });
  }

  Future<void> _openLinkFromBody(String url) async {
    final ok = await (widget.onOpenUrl ?? openExternalUrl)(url);
    if (!ok && mounted) showMessage(context, '没有应用能打开这个链接：\n$url');
  }

  @override
  Widget build(BuildContext context) {
    final colors = AppColors.of(context);
    final state = AppScope.of(context);
    final taxonomy = state.taxonomy;
    final read = state.isRead(_item);
    final categoryLabel = taxonomy?.labelOfCategory(_item.category) ?? (_item.category ?? '');

    return Scaffold(
      backgroundColor: colors.surface,
      appBar: AppBar(
        title: const Text('福利详情'),
        actions: [
          IconButton(
            tooltip: '重新载入详情',
            onPressed: _loading ? null : _loadDetail,
            icon: const Icon(Icons.refresh),
          ),
        ],
      ),
      body: ListView(
        padding: const EdgeInsets.fromLTRB(AppSpace.lg, 0, AppSpace.lg, AppSpace.xl),
        children: [
          if (_loading)
            Padding(
              padding: const EdgeInsets.only(bottom: AppSpace.sm),
              child: LinearProgressIndicator(minHeight: 2, color: colors.accent),
            ),
          if (_detailError != null) _errorCard(colors, _detailError!),
          const SizedBox(height: AppSpace.xs),
          _metaLine(colors, categoryLabel, read),
          const SizedBox(height: AppSpace.sm),
          Text(
            _item.title,
            maxLines: 6,
            overflow: TextOverflow.ellipsis,
            style: AppType.itemTitle.copyWith(color: colors.ink950),
          ),
          const SizedBox(height: AppSpace.md),
          _claimCard(colors, taxonomy),
          if (_item.aiReason != null) ...[
            const SizedBox(height: AppSpace.sm),
            _aiReasonExpandable(colors, _item.aiReason!),
          ],
          if (_item.imageUrl != null && _item.imageUrl!.isNotEmpty) ...[
            const SizedBox(height: AppSpace.md),
            Hero(
              tag: ItemThumb.heroTagFor(_item.id),
              flightShuttleBuilder: (_, _, _, _, _) => ItemThumb.flightShuttle(_item.imageUrl!),
              child: ClipRRect(
                borderRadius: AppRadius.mdAll,
                child: Image.network(
                  _item.imageUrl!,
                  key: const ValueKey('detail-cover'),
                  width: double.infinity,
                  height: 180,
                  alignment: Alignment.topCenter,
                  fit: BoxFit.cover,
                  errorBuilder: (_, _, _) => const SizedBox.shrink(),
                ),
              ),
            ),
          ],
          if (_item.tags.isNotEmpty) ...[
            const SizedBox(height: AppSpace.md),
            _tags(colors),
          ],
          const SizedBox(height: AppSpace.lg),
          RichContentView(
            _item.summary,
            baseStyle: AppType.readBody.copyWith(color: colors.ink600),
            onLinkTap: _openLinkFromBody,
          ),
          if (_item.content != null && _item.content != _item.summary) ...[
            const SizedBox(height: AppSpace.lg),
            _sectionLabel(colors, '正文快照'),
            RichContentView(
              _item.content,
              baseStyle: AppType.readBody.copyWith(color: colors.ink600),
              onLinkTap: _openLinkFromBody,
            ),
          ],
          if (_item.url != null) ...[
            const SizedBox(height: AppSpace.lg),
            _sectionLabel(colors, '原文链接'),
            InkWell(
              onTap: _openOriginal,
              child: Padding(
                padding: const EdgeInsets.symmetric(vertical: AppSpace.xs),
                child: Text(_item.url!, style: AppType.body.copyWith(color: colors.accent)),
              ),
            ),
          ],
        ],
      ),
      bottomNavigationBar: _actionBar(colors, read),
    );
  }

  Widget _metaLine(AppColors colors, String categoryLabel, bool read) {
    final expires = _item.expiresAt;
    final remaining = expires == null ? null : formatRemaining(expires);
    final urgent = expires != null && expires.difference(DateTime.now()).inHours < 24;
    final deadlineText = expires == null
        ? null
        : '截止 ${formatMonthDayTime(expires)}${remaining != null ? ' · $remaining' : ''}';
    return Column(
      crossAxisAlignment: CrossAxisAlignment.start,
      children: [
        Wrap(
          spacing: AppSpace.sm,
          runSpacing: AppSpace.xs,
          crossAxisAlignment: WrapCrossAlignment.center,
          children: [
            for (final (index, part) in <String>[
              _item.sourceId,
              if (categoryLabel.isNotEmpty) categoryLabel,
              if (_item.kind != null) kindLabel(_item.kind!),
              if (_item.displayTime != null) formatDateTime(_item.displayTime!),
              if (read) '已读',
              if (_item.isHidden) '已关闭',
            ].indexed) ...[
              if (index > 0) Text('·', style: AppType.meta.copyWith(color: colors.ink300)),
              Text(part, style: AppType.meta.copyWith(color: colors.ink400, fontFeatures: AppType.tabular)),
            ],
          ],
        ),
        if (deadlineText != null)
          Padding(
            padding: const EdgeInsets.only(top: AppSpace.xs),
            child: Text(
              deadlineText,
              style: AppType.meta.copyWith(
                color: urgent ? colors.code : colors.ink500,
                fontFeatures: AppType.tabular,
              ),
            ),
          ),
      ],
    );
  }

  String get _obtainLabel {
    if (_item.isFree) return '直接白嫖';
    return switch (_item.obtain) {
      'free' => '直接白嫖',
      'conditional' => '有条件',
      'lottery' => '抽奖',
      'trial' => '限时试用',
      'promo' => '推广活动',
      'paid' => '需付费',
      _ => '直接领取',
    };
  }

  String? get _aiSummaryText {
    final verdict = _item.aiVerdict?.trim();
    if (verdict != null && verdict.isNotEmpty) return 'AI 判定：$verdict';
    final reason = _item.aiReason?.trim();
    if (reason != null && reason.isNotEmpty) {
      final firstSentence = reason.split(RegExp(r'[。！？\n]')).map((s) => s.trim()).firstWhere((s) => s.isNotEmpty, orElse: () => reason);
      final short = firstSentence.length > 80 ? firstSentence.substring(0, 80) : firstSentence;
      return 'AI 判定：$short';
    }
    return null;
  }

  /// 领取信息卡：方式/价值/评分 + 兑换码复制 + AI 结论，白底 1px 细线无套娃。
  Widget _claimCard(AppColors colors, Taxonomy? taxonomy) {
    final aiSummary = _aiSummaryText;
    return Container(
      width: double.infinity,
      padding: const EdgeInsets.all(AppSpace.md),
      decoration: BoxDecoration(
        color: colors.surface,
        border: Border.all(color: colors.line),
        borderRadius: AppRadius.mdAll,
      ),
      child: Column(
        crossAxisAlignment: CrossAxisAlignment.start,
        children: [
          Wrap(
            spacing: AppSpace.lg,
            runSpacing: AppSpace.xs,
            crossAxisAlignment: WrapCrossAlignment.center,
            children: [
              Text(_obtainLabel, style: AppType.bodyStrong.copyWith(color: colors.ink950)),
              Text(
                formatPrice(_item.price, isFree: _item.isFree),
                style: AppType.bodyStrong.copyWith(color: _item.isFree || _item.price == null ? colors.deal : colors.ink700),
              ),
              if (_item.score != null)
                Text(
                  '评分 ${_item.score}',
                  style: AppType.metaStrong.copyWith(
                    color: _item.score! >= 70 ? colors.deal : colors.ink700,
                    fontFeatures: AppType.tabular,
                  ),
                ),
            ],
          ),
          const SizedBox(height: AppSpace.sm),
          if (_item.codes.isNotEmpty)
            for (var index = 0; index < _item.codes.length; index += 1) ...[
              if (index > 0) const SizedBox(height: AppSpace.xs),
              Row(
                children: [
                  Expanded(
                    child: Container(
                      padding: const EdgeInsets.symmetric(horizontal: AppSpace.sm, vertical: AppSpace.xs),
                      decoration: BoxDecoration(color: colors.codeSoft, borderRadius: AppRadius.xsAll),
                      child: SelectableText(
                        _item.codes[index],
                        key: ValueKey('detail-code-$index'),
                        maxLines: 2,
                        style: AppType.rowLabel.copyWith(
                          color: colors.code,
                          fontWeight: FontWeight.w700,
                          fontFeatures: AppType.tabular,
                        ),
                      ),
                    ),
                  ),
                  const SizedBox(width: AppSpace.sm),
                  OutlinedButton(
                    onPressed: () async {
                      await Clipboard.setData(ClipboardData(text: _item.codes[index]));
                      if (mounted) showMessage(context, '已复制兑换码');
                    },
                    style: OutlinedButton.styleFrom(minimumSize: const Size(64, 44)),
                    child: const Text('复制'),
                  ),
                ],
              ),
            ]
          else
            Text('无需兑换码，直接打开原帖领取', style: AppType.meta.copyWith(color: colors.ink500)),
          if (aiSummary != null) ...[
            const SizedBox(height: AppSpace.sm),
            Divider(height: 1, color: colors.line),
            const SizedBox(height: AppSpace.sm),
            Text(aiSummary, maxLines: 2, overflow: TextOverflow.ellipsis, style: AppType.meta.copyWith(color: colors.ink600)),
          ],
        ],
      ),
    );
  }

  Widget _aiReasonExpandable(AppColors colors, String reason) {
    return Container(
      decoration: BoxDecoration(
        border: Border.all(color: colors.line),
        borderRadius: AppRadius.mdAll,
      ),
      clipBehavior: Clip.antiAlias,
      child: Column(
        crossAxisAlignment: CrossAxisAlignment.start,
        children: [
          Semantics(
            button: true,
            expanded: _aiExpanded,
            label: 'AI 判定详情',
            child: InkWell(
              onTap: () => setState(() => _aiExpanded = !_aiExpanded),
              child: Padding(
                padding: const EdgeInsets.symmetric(horizontal: AppSpace.md, vertical: AppSpace.sm),
                child: Row(
                  children: [
                    Text('详细判定理由', style: AppType.meta.copyWith(color: colors.ink700)),
                    const Spacer(),
                    Text(_aiExpanded ? '收起' : '展开', style: AppType.meta.copyWith(color: colors.ink500)),
                    const SizedBox(width: AppSpace.xs),
                    Icon(_aiExpanded ? Icons.expand_less : Icons.expand_more, size: 18, color: colors.ink400),
                  ],
                ),
              ),
            ),
          ),
          if (_aiExpanded)
            Padding(
              padding: const EdgeInsets.fromLTRB(AppSpace.md, 0, AppSpace.md, AppSpace.md),
              child: Text(reason, style: AppType.meta.copyWith(color: colors.ink500)),
            ),
        ],
      ),
    );
  }

  Widget _tags(AppColors colors) {
    const maxShown = 6;
    final shown = _item.tags.take(maxShown).toList(growable: false);
    final rest = _item.tags.length - shown.length;
    return Wrap(
      spacing: AppSpace.md,
      runSpacing: AppSpace.xs,
      children: [
        for (final tag in shown) Text('#$tag', style: AppType.meta.copyWith(color: colors.accent, fontWeight: FontWeight.w500)),
        if (rest > 0) Text('+$rest', style: AppType.meta.copyWith(color: colors.ink400)),
      ],
    );
  }

  Widget _sectionLabel(AppColors colors, String text) {
    return Padding(
      padding: const EdgeInsets.only(bottom: AppSpace.xs),
      child: Text(text, style: AppType.micro.copyWith(color: colors.ink400, letterSpacing: 0.4)),
    );
  }

  Widget _errorCard(AppColors colors, String message) {
    return Container(
      width: double.infinity,
      margin: const EdgeInsets.only(top: AppSpace.sm, bottom: AppSpace.sm),
      padding: const EdgeInsets.all(AppSpace.md),
      decoration: BoxDecoration(border: Border.all(color: colors.line), borderRadius: AppRadius.mdAll),
      child: Column(
        crossAxisAlignment: CrossAxisAlignment.start,
        children: [
          Text('详情没取到，下面是列表信息：', style: AppType.body.copyWith(color: colors.ink950)),
          const SizedBox(height: AppSpace.xs),
          SelectableText(message, style: AppType.meta.copyWith(color: colors.alertText)),
          Align(alignment: Alignment.centerRight, child: TextButton(onPressed: _loadDetail, child: const Text('重试'))),
        ],
      ),
    );
  }

  Widget _actionBar(AppColors colors, bool read) {
    final hasUrl = _item.url?.trim().isNotEmpty == true;
    return Container(
      decoration: BoxDecoration(
        color: colors.surface,
        border: Border(top: BorderSide(color: colors.line)),
      ),
      child: SafeArea(
        top: false,
        child: Padding(
          padding: const EdgeInsets.symmetric(horizontal: AppSpace.md, vertical: AppSpace.sm),
          child: Column(
            mainAxisSize: MainAxisSize.min,
            children: [
              Row(
                children: [
                  Expanded(
                    child: _auxButton(
                      colors,
                      icon: _item.starred ? Icons.star : Icons.star_border,
                      label: _item.starred ? '取消收藏' : '收藏',
                      color: _item.starred ? colors.code : null,
                      onTap: _busyActions.contains('star') ? null : _toggleStar,
                    ),
                  ),
                  Expanded(
                    child: _auxButton(
                      colors,
                      icon: read ? Icons.mark_email_read : Icons.mark_email_unread_outlined,
                      label: read ? '标记未读' : '标记已读',
                      color: read ? colors.deal : null,
                      onTap: _busyActions.contains('read') ? null : _toggleRead,
                    ),
                  ),
                  Expanded(
                    child: _auxButton(
                      colors,
                      icon: Icons.share_outlined,
                      label: '分享',
                      onTap: _busyActions.contains('share') ? null : _share,
                    ),
                  ),
                  Expanded(
                    child: _auxButton(
                      colors,
                      icon: Icons.visibility_off_outlined,
                      label: '关闭',
                      onTap: _busyActions.contains('close') ? null : _close,
                    ),
                  ),
                ],
              ),
              const SizedBox(height: AppSpace.sm),
              SizedBox(
                width: double.infinity,
                height: 48,
                child: FilledButton.icon(
                  style: FilledButton.styleFrom(
                    backgroundColor: colors.buttonPrimary,
                    foregroundColor: colors.onButtonPrimary,
                    padding: const EdgeInsets.symmetric(horizontal: AppSpace.md),
                  ),
                  onPressed: hasUrl && !_busyActions.contains('open') ? _openOriginal : null,
                  icon: const Icon(Icons.open_in_new, size: 18),
                  label: const FittedBox(
                    fit: BoxFit.scaleDown,
                    child: Text('打开原帖领取', maxLines: 1, softWrap: false, overflow: TextOverflow.ellipsis),
                  ),
                ),
              ),
            ],
          ),
        ),
      ),
    );
  }

  Widget _auxButton(
    AppColors colors, {
    required IconData icon,
    required String label,
    required VoidCallback? onTap,
    Color? color,
  }) {
    final fg = onTap == null ? colors.ink300 : (color ?? colors.ink600);
    return Semantics(
      button: true,
      enabled: onTap != null,
      label: label,
      child: ConstrainedBox(
        constraints: const BoxConstraints(minHeight: 48),
        child: InkResponse(
          onTap: onTap,
          radius: 28,
          child: Padding(
            padding: const EdgeInsets.symmetric(vertical: 4),
            child: Column(
              mainAxisSize: MainAxisSize.min,
              mainAxisAlignment: MainAxisAlignment.center,
              children: [
                Icon(icon, size: 20, color: fg),
                const SizedBox(height: 2),
                FittedBox(
                  fit: BoxFit.scaleDown,
                  child: Text(
                    label,
                    maxLines: 1,
                    softWrap: false,
                    overflow: TextOverflow.ellipsis,
                    style: AppType.meta.copyWith(color: fg),
                  ),
                ),
              ],
            ),
          ),
        ),
      ),
    );
  }
}
