import 'dart:async';

import 'package:flutter/services.dart';
import 'package:material_ui/material_ui.dart';

import '../api.dart';
import '../app_state.dart';
import '../design/tokens.dart';
import '../feed_query.dart';
import '../feedback.dart';
import '../models.dart';
import '../widgets/app_choice_chip.dart';
import '../widgets/error_view.dart';
import '../widgets/item_tile.dart';
import '../widgets/press_scale.dart';
import '../widgets/search_field.dart';
import '../widgets/segmented_switch.dart';
import '../widgets/tab_header.dart';
import 'item_detail_page.dart';

/// 检索 Tab：默认「站内」搜福利库，可切「外部」搜第三方资源源。
class SearchPage extends StatefulWidget {
  const SearchPage({super.key, this.embedded = false});

  final bool embedded;

  @override
  State<SearchPage> createState() => _SearchPageState();
}

class _SearchPageState extends State<SearchPage> with AutomaticKeepAliveClientMixin {
  final _queryController = TextEditingController();
  Timer? _debounce;
  int _modeIndex = 0;

  // 站内检索
  bool _inAppLoading = false;
  bool _inAppSearched = false;
  String? _inAppError;
  String _inAppQuery = '';
  List<RadarItem> _inAppItems = <RadarItem>[];
  int _inAppSeq = 0;

  // 外部检索
  bool _providersLoading = true;
  String? _providersError;
  List<ExternalProviderInfo> _providers = const [];
  final Set<String> _selectedProviderIds = <String>{};
  bool _searching = false;
  String? _searchError;
  String _lastQuery = '';
  ExternalSearchResponse? _response;
  final List<ExternalProviderResult> _streamed = <ExternalProviderResult>[];
  int _externalSeq = 0;
  String? _openingHitUrl;
  int _detailSeq = 0;

  List<String> _recent = const [];
  bool _started = false;

  @override
  bool get wantKeepAlive => true;

  @override
  void didChangeDependencies() {
    super.didChangeDependencies();
    if (_started) return;
    _started = true;
    unawaited(_loadProviders());
    unawaited(_loadRecent());
  }

  @override
  void dispose() {
    _debounce?.cancel();
    _queryController.dispose();
    super.dispose();
  }

  Future<void> _loadRecent() async {
    final prefs = AppScope.read(context).prefs;
    final list = await prefs.readRecentSearches();
    if (mounted) setState(() => _recent = list);
  }

  Future<void> _rememberSearch(String keyword) async {
    final clean = keyword.trim();
    if (clean.isEmpty) return;
    final next = [clean, ..._recent.where((w) => w != clean)].take(10).toList(growable: false);
    setState(() => _recent = next);
    await AppScope.read(context).prefs.writeRecentSearches(next);
  }

  Future<void> _loadProviders() async {
    final api = AppScope.read(context).api;
    setState(() {
      _providersLoading = true;
      _providersError = null;
    });
    try {
      final list = await api.externalProviders();
      if (!mounted) return;
      setState(() {
        _providers = list.where((p) => p.enabled).toList(growable: false);
        _selectedProviderIds.removeWhere((id) => !_providers.any((p) => p.id == id));
        _providersLoading = false;
      });
    } on ApiFailure catch (error) {
      if (!mounted) return;
      setState(() {
        _providersError = error.message;
        _providersLoading = false;
      });
    } catch (error) {
      if (!mounted) return;
      setState(() {
        _providersError = '$error';
        _providersLoading = false;
      });
    }
  }

  void _onQueryChanged(String value) {
    setState(() {});
    _debounce?.cancel();
    _debounce = Timer(const Duration(milliseconds: 400), () {
      if (!mounted) return;
      _runCurrentSearch();
    });
  }

  void _onSubmitted(String _) {
    _debounce?.cancel();
    _runCurrentSearch();
  }

  void _runCurrentSearch() {
    _debounce?.cancel();
    if (_modeIndex == 0) {
      unawaited(_runInAppSearch());
    } else {
      unawaited(_runExternalSearch());
    }
  }

  void _onModeChanged(int index) {
    if (index == _modeIndex) return;
    hapticSelection();
    _debounce?.cancel();
    _inAppSeq += 1;
    _externalSeq += 1;
    setState(() {
      _modeIndex = index;
      _inAppLoading = false;
      _searching = false;
    });
    if (_queryController.text.trim().isNotEmpty) _runCurrentSearch();
  }

  Future<void> _runInAppSearch() async {
    final q = _queryController.text.trim();
    final seq = ++_inAppSeq;
    if (q.isEmpty) {
      setState(() {
        _inAppItems = [];
        _inAppSearched = false;
        _inAppError = null;
        _inAppLoading = false;
      });
      return;
    }
    final api = AppScope.read(context).api;
    setState(() {
      _inAppLoading = true;
      _inAppError = null;
      _inAppQuery = q;
    });
    unawaited(_rememberSearch(q));
    try {
      final page = await api.items(const FeedQuery(preset: 'all', limit: 30).copyWith(search: q));
      if (!mounted || seq != _inAppSeq) return;
      setState(() {
        _inAppItems = page.items;
        _inAppLoading = false;
        _inAppSearched = true;
      });
    } on ApiFailure catch (error) {
      if (!mounted || seq != _inAppSeq) return;
      setState(() {
        _inAppError = error.message;
        _inAppLoading = false;
        _inAppSearched = true;
      });
    } catch (error) {
      if (!mounted || seq != _inAppSeq) return;
      setState(() {
        _inAppError = '$error';
        _inAppLoading = false;
        _inAppSearched = true;
      });
    }
  }

  Future<void> _runExternalSearch({bool refresh = false, String? explicitQuery}) async {
    final q = (explicitQuery ?? _queryController.text).trim();
    if (q.isEmpty) {
      if (mounted) showMessage(context, '请先输入要检索的关键词');
      return;
    }
    final seq = ++_externalSeq;
    final api = AppScope.read(context).api;
    setState(() {
      _searching = true;
      _searchError = null;
      _lastQuery = q;
      _response = null;
      _streamed.clear();
    });
    unawaited(_rememberSearch(q));
    try {
      final result = await api.externalSearch(
        q,
        providerIds: _selectedProviderIds.toList(growable: false),
        refresh: refresh,
        onProvider: (provider) {
          if (!mounted || seq != _externalSeq) return;
          setState(() => _streamed.add(provider));
        },
      );
      if (!mounted || seq != _externalSeq) return;
      setState(() {
        _response = result;
        _searching = false;
      });
    } on ApiFailure catch (error) {
      if (!mounted || seq != _externalSeq) return;
      setState(() {
        _searchError = error.message;
        _searching = false;
      });
    } catch (error) {
      if (!mounted || seq != _externalSeq) return;
      setState(() {
        _searchError = '$error';
        _searching = false;
      });
    }
  }

  void _clearSearchInput() {
    _debounce?.cancel();
    _queryController.clear();
    _inAppSeq += 1;
    setState(() {
      _inAppItems = [];
      _inAppSearched = false;
      _inAppError = null;
      _inAppLoading = false;
      _searchError = null;
      _lastQuery = '';
      _response = null;
      _streamed.clear();
    });
  }

  Future<void> _goExternalWithCurrentKeyword(String keyword) async {
    _debounce?.cancel();
    _queryController.text = keyword;
    setState(() => _modeIndex = 1);
    await _runExternalSearch(explicitQuery: keyword);
  }

  void _applyInAppChanged(RadarItem updated, {bool removed = false, bool restored = false}) {
    setState(() {
      if (removed || updated.isHidden) {
        _inAppItems.removeWhere((item) => item.id == updated.id);
      } else {
        final index = _inAppItems.indexWhere((item) => item.id == updated.id);
        if (index >= 0) _inAppItems[index] = updated;
      }
    });
  }

  Future<void> _toggleInAppStar(RadarItem item) async {
    final state = AppScope.read(context);
    if (!state.isLoggedIn) {
      showMessage(context, '收藏需要登录');
      return;
    }
    try {
      final result = await state.setStarred(item, !item.starred);
      if (!mounted || result == null) return;
      setState(() {
        final index = _inAppItems.indexWhere((it) => it.id == item.id);
        if (index >= 0) _inAppItems[index] = item.copyWith(starred: result.starred);
      });
    } on ApiFailure catch (error) {
      if (mounted) showMessage(context, error.message, isError: true);
    }
  }

  Future<void> _openInAppItem(RadarItem item) async {
    await Navigator.of(context).push<void>(
      MaterialPageRoute<void>(
        builder: (_) => ItemDetailPage(item: item, onChanged: _applyInAppChanged),
      ),
    );
  }

  Future<void> _openHit(ExternalHit hit) async {
    if (_openingHitUrl == hit.url) return;
    final seq = ++_detailSeq;
    setState(() => _openingHitUrl = hit.url);
    final existingId = hit.existingItemId;
    if (existingId != null && existingId > 0) {
      try {
        final full = await AppScope.read(context).api.item(existingId);
        if (!mounted || seq != _detailSeq) return;
        setState(() => _openingHitUrl = null);
        await Navigator.of(context).push<void>(
          MaterialPageRoute<void>(
            builder: (_) => ItemDetailPage(item: full, onChanged: (_, {removed = false, restored = false}) {}),
          ),
        );
        return;
      } on ApiFailure {
        // 库内条目不可见时退回打开原始外链
      }
    }
    if (!mounted || seq != _detailSeq) return;
    setState(() => _openingHitUrl = null);
    if (!await openExternalUrl(hit.url) && mounted && seq == _detailSeq) {
      showMessage(context, '无法打开这个链接：\n${hit.url}');
    }
  }

  Future<void> _copyCode(String code) async {
    await Clipboard.setData(ClipboardData(text: code));
    if (mounted) showMessage(context, '已复制提取码：$code');
  }

  @override
  Widget build(BuildContext context) {
    super.build(context);
    final colors = AppColors.of(context);
    return Scaffold(
      backgroundColor: colors.surface,
      appBar: widget.embedded ? null : AppBar(title: const Text('检索')),
      body: Column(
        children: [
          if (widget.embedded) const AppTabHeader(title: '检索'),
          Padding(
            padding: const EdgeInsets.fromLTRB(AppSpace.lg, AppSpace.xs, AppSpace.lg, AppSpace.sm),
            child: Column(
              crossAxisAlignment: CrossAxisAlignment.stretch,
              children: [
                SegmentedSwitch(
                  labels: const ['站内', '外部'],
                  selectedIndex: _modeIndex,
                  onChanged: _onModeChanged,
                ),
                const SizedBox(height: AppSpace.sm),
                AppSearchField(
                  controller: _queryController,
                  hintText: _modeIndex == 0 ? '搜索站内福利标题与摘要' : '搜索外部资源、游戏、书籍或网盘',
                  textInputAction: TextInputAction.search,
                  onChanged: _onQueryChanged,
                  onSubmitted: _onSubmitted,
                ),
                if (_modeIndex == 1) ...[
                  const SizedBox(height: AppSpace.sm),
                  _providerBar(colors),
                ],
                if (_queryController.text.trim().isEmpty && _recent.isNotEmpty) ...[
                  const SizedBox(height: AppSpace.xs),
                  _recentSection(colors),
                ],
              ],
            ),
          ),
          if (_inAppLoading || _searching) LinearProgressIndicator(minHeight: 2, color: colors.accent),
          Divider(height: 1, thickness: 1, color: colors.line),
          Expanded(child: _modeIndex == 0 ? _buildInAppBody(colors) : _buildExternalBody(colors)),
        ],
      ),
    );
  }

  Widget _recentSection(AppColors colors) {
    return Column(
      crossAxisAlignment: CrossAxisAlignment.start,
      children: [
        Row(
          children: [
            Expanded(child: Text('最近搜索', style: AppType.meta.copyWith(color: colors.ink500))),
            TextButton(
              onPressed: () async {
                await AppScope.read(context).prefs.writeRecentSearches(const []);
                if (mounted) setState(() => _recent = const []);
              },
              child: const Text('清空'),
            ),
          ],
        ),
        Wrap(
          spacing: AppSpace.xs,
          runSpacing: 0,
          children: [
            for (final word in _recent)
              AppChoiceChip(
                label: word,
                selected: false,
                onSelected: (_) {
                  _queryController.text = word;
                  setState(() {});
                  _runCurrentSearch();
                },
              ),
          ],
        ),
      ],
    );
  }

  Widget _providerBar(AppColors colors) {
    if (_providersLoading) {
      return Text('正在加载检索源…', style: AppType.meta.copyWith(color: colors.ink400));
    }
    if (_providersError != null) {
      return Row(
        children: [
          Expanded(child: Text('检索源加载失败', style: AppType.meta.copyWith(color: colors.alert))),
          TextButton(onPressed: _loadProviders, child: const Text('重试')),
        ],
      );
    }
    if (_providers.isEmpty) {
      return Text('站点暂未启用外部检索源', style: AppType.meta.copyWith(color: colors.ink400));
    }
    return SingleChildScrollView(
      scrollDirection: Axis.horizontal,
      child: Row(
        children: [
          AppChoiceChip(
            label: '全部来源',
            selected: _selectedProviderIds.isEmpty,
            onSelected: (_) => _onProviderChanged(() => _selectedProviderIds.clear()),
          ),
          for (final provider in _providers) ...[
            const SizedBox(width: AppSpace.xs),
            AppChoiceChip(
              label: provider.label.isEmpty ? provider.id : provider.label,
              selected: _selectedProviderIds.contains(provider.id),
              onSelected: (_) => _onProviderChanged(() {
                if (_selectedProviderIds.contains(provider.id)) {
                  _selectedProviderIds.remove(provider.id);
                } else {
                  _selectedProviderIds.add(provider.id);
                }
              }),
            ),
          ],
        ],
      ),
    );
  }

  void _onProviderChanged(VoidCallback mutate) {
    hapticSelection();
    _debounce?.cancel();
    setState(mutate);
    if (_queryController.text.trim().isNotEmpty) unawaited(_runExternalSearch());
  }

  Widget _buildInAppBody(AppColors colors) {
    final state = AppScope.of(context);
    if (_inAppError != null) {
      return ErrorView(title: '站内搜索失败', message: _inAppError!, onRetry: _runInAppSearch);
    }
    if (_inAppItems.isNotEmpty) {
      return ListView.builder(
        key: const PageStorageKey<String>('inapp-search-list'),
        itemCount: _inAppItems.length,
        itemBuilder: (context, index) {
          final item = _inAppItems[index];
          return ItemTile(
            item: item,
            read: state.isRead(item),
            categoryLabel: state.taxonomy?.labelOfCategory(item.category) ?? (item.category ?? ''),
            showDivider: index < _inAppItems.length - 1,
            onTap: () => unawaited(_openInAppItem(item)),
            onToggleStar: () => unawaited(_toggleInAppStar(item)),
          );
        },
      );
    }
    if (_inAppSearched && !_inAppLoading) {
      return ListView(
        padding: const EdgeInsets.fromLTRB(AppSpace.xl, 64, AppSpace.xl, AppSpace.xl),
        children: [
          Center(child: Icon(Icons.search_off_outlined, size: 40, color: colors.ink300)),
          const SizedBox(height: AppSpace.md),
          Text('站内没有找到相关福利', textAlign: TextAlign.center, style: AppType.rowTitle.copyWith(color: colors.ink950)),
          const SizedBox(height: AppSpace.lg),
          Wrap(
            alignment: WrapAlignment.center,
            spacing: AppSpace.sm,
            runSpacing: AppSpace.sm,
            children: [
              OutlinedButton(onPressed: _clearSearchInput, child: const Text('清空条件')),
              FilledButton(
                onPressed: () => unawaited(_goExternalWithCurrentKeyword(_inAppQuery)),
                child: Text('去外部搜『$_inAppQuery』'),
              ),
            ],
          ),
        ],
      );
    }
    return ListView(
      padding: const EdgeInsets.fromLTRB(AppSpace.xl, 80, AppSpace.xl, AppSpace.xl),
      children: [
        Center(child: Icon(Icons.manage_search_outlined, size: 40, color: colors.ink300)),
        const SizedBox(height: AppSpace.md),
        Text('搜索站内福利库', textAlign: TextAlign.center, style: AppType.rowTitle.copyWith(color: colors.ink950)),
        const SizedBox(height: AppSpace.xs),
        Text('输入标题或摘要关键词，找不到时一键去外部资源源搜。', textAlign: TextAlign.center, style: AppType.body.copyWith(color: colors.ink500)),
      ],
    );
  }

  Widget _buildExternalBody(AppColors colors) {
    if (_searchError != null && _streamed.isEmpty) {
      return ErrorView(title: '外部检索失败', message: _searchError!, onRetry: () => _runExternalSearch(refresh: true));
    }
    final activeResults = _response?.providers ?? _streamed;
    if (_lastQuery.isEmpty && activeResults.isEmpty) {
      return ListView(
        padding: const EdgeInsets.fromLTRB(AppSpace.xl, 80, AppSpace.xl, AppSpace.xl),
        children: [
          Center(child: Icon(Icons.travel_explore_outlined, size: 40, color: colors.ink300)),
          const SizedBox(height: AppSpace.md),
          Text('跨源即时检索', textAlign: TextAlign.center, style: AppType.rowTitle.copyWith(color: colors.ink950)),
          const SizedBox(height: AppSpace.xs),
          Text('结果实时来自已启用的外部搜索源，不会写入站内列表。', textAlign: TextAlign.center, style: AppType.body.copyWith(color: colors.ink500)),
        ],
      );
    }
    final hits = [for (final p in activeResults) if (p.ok) ...p.hits];
    final failed = activeResults.where((p) => !p.ok).toList(growable: false);
    if (!_searching && hits.isEmpty && failed.isEmpty) {
      return ListView(
        padding: const EdgeInsets.fromLTRB(AppSpace.xl, 80, AppSpace.xl, AppSpace.xl),
        children: [
          Center(child: Icon(Icons.search_off_outlined, size: 40, color: colors.ink300)),
          const SizedBox(height: AppSpace.md),
          Text('没有找到「$_lastQuery」相关结果', textAlign: TextAlign.center, style: AppType.rowTitle.copyWith(color: colors.ink950)),
          const SizedBox(height: AppSpace.xl),
          Center(child: OutlinedButton(onPressed: () => _runExternalSearch(refresh: true), child: const Text('跳过缓存重试'))),
        ],
      );
    }

    return RefreshIndicator(
      color: colors.accent,
      onRefresh: () => _runExternalSearch(refresh: true),
      child: ListView(
        key: const PageStorageKey<String>('external-search-list'),
        physics: const AlwaysScrollableScrollPhysics(),
        padding: const EdgeInsets.fromLTRB(AppSpace.lg, AppSpace.md, AppSpace.lg, AppSpace.xxl),
        children: [
          Text(
            _searching
                ? '正在检索「$_lastQuery」…已完成 ${activeResults.length} 个源 · ${hits.length} 条结果'
                : '共 ${activeResults.length} 个源完成 · ${hits.length} 条结果',
            style: AppType.micro.copyWith(color: colors.ink400, fontFeatures: AppType.tabular),
          ),
          if (failed.isNotEmpty) ...[
            const SizedBox(height: AppSpace.sm),
            for (final p in failed)
              Text('${p.label.isEmpty ? p.provider : p.label}：${p.error ?? '检索失败'}',
                  style: AppType.meta.copyWith(color: colors.alertText)),
          ],
          if (hits.isNotEmpty) ...[
            const SizedBox(height: AppSpace.md),
            Container(
              clipBehavior: Clip.antiAlias,
              decoration: BoxDecoration(
                color: colors.surface,
                borderRadius: AppRadius.lgAll,
                border: Border.all(color: colors.line),
              ),
              child: Column(
                children: [
                  for (var i = 0; i < hits.length; i += 1) ...[
                    if (i > 0) Divider(height: 1, thickness: 1, indent: AppSpace.lg, color: colors.line),
                    _hitCard(colors, hits[i]),
                  ],
                ],
              ),
            ),
          ],
        ],
      ),
    );
  }

  Widget _hitCard(AppColors colors, ExternalHit hit) {
    final hasCode = hit.extractCode != null && hit.extractCode!.isNotEmpty;
    final inDb = hit.existingItemId != null && hit.existingItemId! > 0;
    final opening = _openingHitUrl == hit.url;
    return PressScale(
      child: InkWell(
        onTap: () {
          hapticSelection();
          unawaited(_openHit(hit));
        },
        child: Padding(
          padding: const EdgeInsets.all(AppSpace.lg),
          child: Column(
            crossAxisAlignment: CrossAxisAlignment.start,
            children: [
              Row(
                crossAxisAlignment: CrossAxisAlignment.start,
                children: [
                  Expanded(
                    child: Text(
                      hit.title.isEmpty ? hit.url : hit.title,
                      maxLines: 2,
                      overflow: TextOverflow.ellipsis,
                      style: AppType.rowTitle.copyWith(color: colors.ink950),
                    ),
                  ),
                  const SizedBox(width: AppSpace.sm),
                  if (opening)
                    SizedBox(width: 16, height: 16, child: CircularProgressIndicator(strokeWidth: 2, color: colors.accent))
                  else
                    Icon(Icons.open_in_new, size: 16, color: colors.ink400),
                ],
              ),
              if (hit.summary != null && hit.summary!.isNotEmpty) ...[
                const SizedBox(height: AppSpace.xs),
                Text(hit.summary!, maxLines: 2, overflow: TextOverflow.ellipsis, style: AppType.body.copyWith(color: colors.ink500)),
              ],
              const SizedBox(height: AppSpace.sm),
              Wrap(
                spacing: AppSpace.sm,
                runSpacing: AppSpace.xs,
                crossAxisAlignment: WrapCrossAlignment.center,
                children: [
                  _badge(colors, hit.providerLabel.isEmpty ? hit.provider : hit.providerLabel, bg: colors.surfaceSubtle, fg: colors.ink600),
                  if (inDb) _badge(colors, '库内已有', bg: colors.dealSoft, fg: colors.deal),
                  if (hit.size != null && hit.size!.isNotEmpty)
                    _badge(colors, hit.size!, bg: colors.surfaceSubtle, fg: colors.ink500),
                  if (hasCode)
                    InkWell(
                      onTap: () => unawaited(_copyCode(hit.extractCode!)),
                      borderRadius: AppRadius.smAll,
                      child: _badge(colors, '提取码 ${hit.extractCode}', bg: colors.codeSoft, fg: colors.code),
                    ),
                ],
              ),
            ],
          ),
        ),
      ),
    );
  }

  Widget _badge(AppColors colors, String label, {required Color bg, required Color fg}) {
    return Container(
      padding: const EdgeInsets.symmetric(horizontal: 6, vertical: 3),
      decoration: BoxDecoration(color: bg, borderRadius: AppRadius.xsAll),
      child: Text(label, style: AppType.micro.copyWith(color: fg)),
    );
  }
}
