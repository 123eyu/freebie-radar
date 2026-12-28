import 'dart:async';

import 'package:material_ui/material_ui.dart';

import '../api.dart';
import '../channel_taxonomy.dart';
import '../app_state.dart';
import '../design/tokens.dart';
import '../feedback.dart';
import '../push_enable.dart';
import '../models.dart';
import '../widgets/app_choice_chip.dart';
import 'login_page.dart';

/// 个人设置里的「新条目提醒」。
///
/// 这一页只做三件事：开关（起 Android 前台服务 + 维持 `GET /api/push/ws` 长连接）、
/// 内容子集（形态 / 分类 / 最低分），以及两个不写设置的按钮（试算、复制全站规则）。
///
/// 判定逻辑与阈值一律在服务端：App 只把用户的选择 PATCH 上去，再按**回包**回填 ——
/// 服务端会夹紧 `batchScore ≤ instantScore`，也会在复制全站规则时整份覆盖五项。
///
/// 字段名：即时门槛是 `instantScore`（`minScore` 只存在于专题路由 `PushRoute`，App 不碰）；
/// `batchScore`（攒批门槛）由服务端夹紧，这里不暴露。
class PushSettingsPage extends StatefulWidget {
  const PushSettingsPage({super.key});

  /// 6 种形态全部露出：抽奖 / 试用 / 推广不许因为「不够干净」被藏起来。
  static const obtainKeys = ['free', 'conditional', 'lottery', 'trial', 'promo', 'paid'];

  /// 词表拿不到时的兜底中文名（正常一律用 `/api/taxonomy` 的 obtains）。
  static const obtainFallback = {
    'free': '直接白嫖',
    'conditional': '有条件',
    'lottery': '抽奖',
    'trial': '试用/限时',
    'promo': '推广/广告',
    'paid': '需付费',
  };

  @override
  State<PushSettingsPage> createState() => _PushSettingsPageState();
}

class _PushSettingsPageState extends State<PushSettingsPage> {
  bool _loading = true;
  String? _error;

  MyPushSettings? _settings;

  Set<String> _obtainModes = <String>{};
  Set<String> _categories = <String>{};
  int _instantScore = 0;
  List<PushChannelFilter> _channelFilters = const [];
  ChannelTaxonomy? _channelTaxonomy;
  bool _rangeExpanded = false;
  bool _testingPush = false;

  bool _busy = false;
  int _patchSeq = 0;

  /// 服务端当前的投递通道（GET 回包的 `channel`，PATCH 回包退回 `settings.deliverVia`）。
  String _channel = 'telegram';

  /// 服务端配置行上的开关键（`config.enabled`）。别拿 `settings.enabled`：出厂默认是 true。
  bool _serverEnabled = false;


  PushPreview? _preview;
  String? _previewError;

  StreamSubscription<String>? _notices;
  bool _started = false;


  /// 控件只有在「已登录 + 已经拿到服务端设置」时才可操作：
  /// 拿一份假数据让用户改，改完再 PATCH 回去，比禁用更糟。
  bool get _enabled => AppScope.read(context).isLoggedIn && _settings != null;

  @override
  void didChangeDependencies() {
    super.didChangeDependencies();
    if (_started) return;
    _started = true;
    // notice 帧（服务端「测试消息」用它）只该弹一句提示：不是条目、不跳详情。
    _notices = AppScope.read(context).pushNotices.listen((text) {
      if (!mounted) return;
      showMessage(context, text);
    });
    unawaited(_load());
  }

  @override
  void dispose() {
    unawaited(_notices?.cancel() ?? Future<void>.value());
    super.dispose();
  }

  Future<void> _load() async {
    final state = AppScope.read(context);
    if (!state.isLoggedIn) {
      // 未登录不发请求：服务端只会回 401，刷新一次错误没有意义
      if (mounted) setState(() => _loading = false);
      return;
    }
    setState(() {
      _loading = true;
      _error = null;
    });
    try {
      final api = state.api;
      final raw = await api.pushConfigJson();
      final cfg = MyPushConfig.fromJson(raw);
      ChannelTaxonomy? channelTaxonomy;
      try {
        channelTaxonomy = ChannelTaxonomy.fromJson(await api.fetchTaxonomyJson());
      } catch (_) {
        channelTaxonomy = null;
      }
      if (!mounted) return;
      setState(() {
        if (channelTaxonomy != null) _channelTaxonomy = channelTaxonomy;
        _apply(cfg, raw);
        _loading = false;
      });
    } on ApiFailure catch (error) {
      if (!mounted) return;
      setState(() {
        _loading = false;
        _error = error.message;
      });
    }
  }

  void _apply(MyPushConfig cfg, [Map<String, dynamic>? raw]) {
    _settings = cfg.settings;
    final settingsRaw = raw?['settings'];
    if (settingsRaw is Map<String, dynamic>) {
      _channelFilters = PushChannelFilter.listFromJson(settingsRaw['channelFilters']);
    }
    _obtainModes = cfg.settings.obtainModes.toSet();
    _categories = cfg.settings.categories.toSet();
    _instantScore = cfg.settings.instantScore;
    _channel = cfg.channel ?? cfg.settings.deliverVia;
    _serverEnabled = cfg.enabled;
  }

  /// PATCH 之后一律按回包回填：服务端会夹紧阈值、也会整份覆盖复制的五项。
  ///
  /// [report] 为 false 时不弹错误 —— 需要按错误码（如 `channel_locked`）自己处理的流程用。
  Future<MyPushConfig?> _patch(Map<String, dynamic> patch, {bool report = true}) async {
    if (!mounted) return null;
    final api = AppScope.read(context).api;
    final seq = ++_patchSeq;
    setState(() => _busy = true);
    try {
      final raw = await api.pushConfigJson(patch: patch);
      final cfg = MyPushConfig.fromJson(raw);
      if (!mounted) return cfg;
      // 连续拖滑块时只采纳最后一次回包，先到的旧值不能把新值盖回去
      if (seq == _patchSeq) setState(() => _apply(cfg, raw));
      // 已经看过试算的话顺手刷新，让「命中 N 条」跟着新设置变
      if (_preview != null) await _refreshPreview();
      return cfg;
    } on ApiFailure catch (error) {
      if (report && mounted) showMessage(context, error.message);
      return null;
    } finally {
      if (mounted) setState(() => _busy = false);
    }
  }

  Future<void> _toggleAlerts(bool value) async {
    if (!_enabled) {
      showMessage(context, '先登录再配置推送');
      return;
    }
    if (value) {
      await _enableAlerts();
    } else {
      await _disableAlerts();
    }
  }

  Future<void> _enableAlerts({bool forceConfirm = false}) async {
    if (!mounted) return;
    setState(() => _busy = true);
    final movedChannel = _channel != 'app';
    try {
      final cfg = await enableAppPushAlerts(
        api: AppScope.read(context).api,
        state: AppScope.read(context),
        copyGlobalWhenDefault: true,
        alwaysConfirmChannelSwitch: forceConfirm || _serverEnabled,
        confirmChannelSwitch: _confirmSwitchToAppLabel,
      );
      if (!mounted || cfg == null) return;
      setState(() => _apply(cfg));
      showMessage(context, movedChannel ? '已切到 App 通知，已开启提醒' : '已开启提醒');
    } on ApiFailure catch (error) {
      if (mounted) showMessage(context, error.message, isError: true);
    } catch (error) {
      if (mounted) showMessage(context, '开启失败：$error', isError: true);
    } finally {
      if (mounted) setState(() => _busy = false);
    }
  }

  /// 非 app → app 的二次确认：换通道会立刻改变投递去向，不能只是「顺手」发生。
  Future<bool?> _confirmSwitchToAppLabel(String from) {
    return showDialog<bool>(
      context: context,
      builder: (context) => AlertDialog(
        title: const Text('切到 App 通知？'),
        content: Text('开启 App 提醒需要把推送通道从 $from 切到 App，切换后 $from 不再推送。继续？'),
        actions: [
          TextButton(onPressed: () => Navigator.of(context).pop(false), child: const Text('取消')),
          FilledButton(onPressed: () => Navigator.of(context).pop(true), child: const Text('继续')),
        ],
      ),
    );
  }

  Future<void> _disableAlerts() async {
    try {
      await disableAppPushAlerts(
        api: AppScope.read(context).api,
        state: AppScope.read(context),
        knownChannel: _channel,
      );
    } on ApiFailure catch (error) {
      if (mounted) showMessage(context, error.message, isError: true);
    }
  }

  Future<void> _sendTestPush() async {
    if (_testingPush) return;
    final api = AppScope.read(context).api;
    setState(() => _testingPush = true);
    try {
      final result = await api.testMyPush();
      if (!mounted) return;
      if (result['ok'] == false) {
        showMessage(context, '${result['error'] ?? '测试推送未送达'}', isError: true);
      } else {
        showMessage(context, '测试推送已发送，请留意通知栏');
      }
    } on ApiFailure catch (error) {
      if (mounted) showMessage(context, error.message, isError: true);
    } catch (error) {
      if (mounted) showMessage(context, '测试推送失败：$error', isError: true);
    } finally {
      if (mounted) setState(() => _testingPush = false);
    }
  }

  String _channelLabel(String channel) {
    switch (channel) {
      case 'app':
        return 'App 通知';
      case 'webhook':
        return 'Webhook';
      default:
        return 'Telegram';
    }
  }

  List<String> get _orderedObtains =>
      [for (final key in PushSettingsPage.obtainKeys) if (_obtainModes.contains(key)) key];

  Future<void> _toggleObtain(String key, bool selected) async {
    if (!_enabled) return;
    final next = {..._obtainModes};
    if (selected) {
      next.add(key);
    } else {
      next.remove(key);
    }
    if (next.isEmpty) {
      // 空数组在服务端是「不限（全部形态）」——默认只要 free 的人手滑取消最后一个，
      // 就会静默变成「连需付费/推广都推」。所以这里先拦一下：要「不限」得明确表达。
      showMessage(context, '至少保留一种形态（一个都不勾在服务端等于「不限」）');
      return;
    }
    setState(() => _obtainModes = next);
    await _patch({'obtainModes': _orderedObtains});
  }

  Future<void> _toggleCategory(String key, bool selected) async {
    if (!_enabled) return;
    final next = {..._categories};
    if (selected) {
      next.add(key);
    } else {
      next.remove(key);
    }
    setState(() => _categories = next);
    await _patch({'categories': next.toList()});
  }

  Future<void> _selectAllCategories(bool all) async {
    if (!_enabled) return;
    final keys = _categoryKeys.toList();
    final next = all ? keys.toSet() : <String>{};
    setState(() => _categories = next);
    // 空数组在服务端是「不限」，所以「全不选」不等于「一条都不推」
    await _patch({'categories': next.toList()});
  }

  PushChannelFilter? _channelEntry(String key) {
    for (final entry in _channelFilters) {
      if (entry.channel == key) return entry;
    }
    return null;
  }

  Future<void> _selectChannelsMode() async {
    if (!_enabled) return;
    final channels = _channelTaxonomy?.visibleChannels ?? const <ChannelInfo>[];
    if (channels.isEmpty) {
      showMessage(context, '频道列表还没加载出来，稍后再试');
      return;
    }
    final next = [for (final ch in channels) PushChannelFilter(channel: ch.key, categories: const [])];
    setState(() => _channelFilters = next);
    await _patch({'channelFilters': [for (final f in next) f.toJson()]});
  }

  Future<void> _resetChannelFilters() async {
    if (!_enabled) return;
    setState(() => _channelFilters = const []);
    await _patch({'channelFilters': <Map<String, dynamic>>[]});
  }

  Future<void> _toggleChannel(String key, bool selected) async {
    if (!_enabled) return;
    final next = [..._channelFilters];
    if (selected) {
      if (next.any((f) => f.channel == key)) return;
      next.add(PushChannelFilter(channel: key, categories: const []));
    } else {
      next.removeWhere((f) => f.channel == key);
      if (next.isEmpty) {
        showMessage(context, '这是最后一个接收频道；如需全部推送请点右上角「恢复不限」');
        return;
      }
    }
    setState(() => _channelFilters = next);
    await _patch({'channelFilters': [for (final f in next) f.toJson()]});
  }

  Future<void> _toggleChannelCategory(String channelKey, String category, bool selected) async {
    if (!_enabled) return;
    final index = _channelFilters.indexWhere((f) => f.channel == channelKey);
    if (index < 0) return;
    final allKeys = _channelTaxonomy?.categoriesForChannel(channelKey) ?? const <String>[];
    if (allKeys.isEmpty) return;
    final entry = _channelFilters[index];
    final current = entry.categories.isEmpty ? [...allKeys] : [...entry.categories];
    final nextCats = [...current];
    if (selected) {
      if (!nextCats.contains(category)) nextCats.add(category);
      if (nextCats.length >= allKeys.length) {
        nextCats.clear();
      } else {
        nextCats.sort((a, b) => allKeys.indexOf(a).compareTo(allKeys.indexOf(b)));
      }
    } else {
      nextCats.remove(category);
      if (nextCats.isEmpty) {
        showMessage(context, '至少保留一个栏目；想全部栏目请点「全选栏目」');
        return;
      }
    }
    final next = [..._channelFilters];
    next[index] = PushChannelFilter(channel: channelKey, categories: nextCats);
    setState(() => _channelFilters = next);
    await _patch({'channelFilters': [for (final f in next) f.toJson()]});
  }

  Future<void> _selectAllChannelCategories(String channelKey) async {
    if (!_enabled) return;
    final index = _channelFilters.indexWhere((f) => f.channel == channelKey);
    if (index < 0) return;
    final next = [..._channelFilters];
    next[index] = PushChannelFilter(channel: channelKey, categories: const []);
    setState(() => _channelFilters = next);
    await _patch({'channelFilters': [for (final f in next) f.toJson()]});
  }

  Future<void> _commitScore(double value) async {
    if (!_enabled) return;
    final score = value.round();
    setState(() => _instantScore = score);
    await _patch({'instantScore': score});
  }

  Future<void> _refreshPreview() async {
    if (!_enabled) return;
    final api = AppScope.read(context).api;
    setState(() => _previewError = null);
    try {
      final preview = await api.previewMyPush(limit: 12);
      if (!mounted) return;
      setState(() => _preview = preview);
    } on ApiFailure catch (error) {
      if (!mounted) return;
      setState(() {
        _preview = null;
        _previewError = error.message;
      });
    }
  }

  Future<void> _copyFromGlobal() async {
    if (!_enabled) {
      showMessage(context, '先登录再配置推送');
      return;
    }
    // 只发 copyFromGlobal：复制规则与通道无关，**绝不能**顺手带 deliverVia ——
    // 那就成了「开着推送切通道」，服务端会直接回 channel_locked（Telegram 用户会突然停推）。
    final cfg = await _patch({'copyFromGlobal': true});
    if (cfg == null || !mounted) return;
    if (!cfg.adopted) {
      showMessage(context, '服务端没有执行复制，设置未改动');
      return;
    }
    showMessage(
      context,
      '已复制全站规则：用当前全站规则覆盖了我的设置（可反复执行）。\n'
      '这是拷贝，不是跟随：全站以后改了不会自动同步。',
    );
  }

  List<String> get _categoryKeys =>
      (AppScope.read(context).taxonomy?.categories ?? const <LabeledKey>[]).map((item) => item.key).toList();

  String _obtainLabel(String key) {
    final label = AppScope.read(context).taxonomy?.labelOfObtain(key) ?? '';
    if (label.isEmpty || label == key) return PushSettingsPage.obtainFallback[key] ?? key;
    return label;
  }

  @override
  Widget build(BuildContext context) {
    final colors = AppColors.of(context);
    final state = AppScope.of(context);
    final enabled = state.isLoggedIn && _settings != null;

    return Scaffold(
      backgroundColor: colors.surface,
      appBar: AppBar(title: const Text('新条目提醒')),
      body: !state.isLoggedIn
          ? Padding(padding: const EdgeInsets.all(AppSpace.lg), child: _loginGuide(colors))
          : ListView(
              padding: const EdgeInsets.fromLTRB(AppSpace.lg, AppSpace.md, AppSpace.lg, AppSpace.xxl),
              children: [
                if (_loading)
                  const Padding(
                    padding: EdgeInsets.symmetric(vertical: AppSpace.xl),
                    child: Center(child: SizedBox(width: 22, height: 22, child: CircularProgressIndicator(strokeWidth: 2))),
                  )
                else if (_error != null)
                  _errorCard(colors, _error!)
                else ...[
                  _channelStep(colors, enabled),
                  const SizedBox(height: AppSpace.md),
                  _alertsStep(colors, state, enabled),
                  const SizedBox(height: AppSpace.md),
                  _rangeStep(colors, enabled, state.taxonomy),
                  const SizedBox(height: AppSpace.md),
                  _helpStep(colors, enabled),
                ],
              ],
            ),
    );
  }

  /// ① 渠道与测试：当前投递渠道 + 切换入口 + 发送测试推送。
  Widget _channelStep(AppColors colors, bool enabled) {
    return _panel(
      colors,
      child: Column(
        crossAxisAlignment: CrossAxisAlignment.start,
        children: [
          Text('① 渠道与测试', style: AppType.rowLabel.copyWith(color: colors.ink950, fontWeight: FontWeight.w600)),
          const SizedBox(height: AppSpace.sm),
          Row(
            children: [
              Text('当前通道', style: AppType.meta.copyWith(color: colors.ink400)),
              const SizedBox(width: AppSpace.sm),
              Text(_channelLabel(_channel), style: AppType.metaStrong.copyWith(color: colors.ink700)),
            ],
          ),
          const SizedBox(height: AppSpace.xs),
          if (_channel == 'app')
            Text('当前通过本机 App 接收推送', style: AppType.meta.copyWith(color: colors.ink500))
          else if (_channel == 'webhook')
            Text('当前通过 Webhook 接收推送；如需改用本机通知可点击下方按钮。', style: AppType.meta.copyWith(color: colors.ink500))
          else
            Text('当前投递到 ${_channelLabel(_channel)}，不会自动改通道。', style: AppType.meta.copyWith(color: colors.ink500)),
          if (_channel != 'app') ...[
            const SizedBox(height: AppSpace.sm),
            OutlinedButton(
              onPressed: enabled && !_busy ? () => unawaited(_enableAlerts(forceConfirm: true)) : null,
              child: const Text('改用本机 App 接收推送'),
            ),
          ],
          const SizedBox(height: AppSpace.sm),
          OutlinedButton(
            onPressed: enabled && !_testingPush ? () => unawaited(_sendTestPush()) : null,
            child: _testingPush
                ? Row(
                    mainAxisSize: MainAxisSize.min,
                    children: [
                      SizedBox(width: 14, height: 14, child: CircularProgressIndicator(strokeWidth: 2, color: colors.accent)),
                      const SizedBox(width: AppSpace.xs),
                      const Text('发送中…'),
                    ],
                  )
                : const Text('发送测试推送'),
          ),
        ],
      ),
    );
  }

  /// ② 开启本机提醒：总开关 + 一句说明 + 权限异常提示。
  Widget _alertsStep(AppColors colors, AppState state, bool enabled) {
    return _panel(
      colors,
      child: Column(
        crossAxisAlignment: CrossAxisAlignment.start,
        children: [
          Row(
            children: [
              Expanded(
                child: Text('② 开启本机提醒', style: AppType.rowLabel.copyWith(color: colors.ink950, fontWeight: FontWeight.w600)),
              ),
              Semantics(
                label: '新条目提醒',
                child: Switch(
                  value: state.pushAlertsEnabled,
                  onChanged: enabled ? (value) => unawaited(_toggleAlerts(value)) : null,
                ),
              ),
            ],
          ),
          Text('开启后保持后台连接，新福利到达时发系统通知', style: AppType.meta.copyWith(color: colors.ink500)),
          if (state.pushAlertState == PushAlertState.permissionDenied) ...[
            const SizedBox(height: AppSpace.sm),
            Container(
              padding: const EdgeInsets.all(AppSpace.md),
              decoration: BoxDecoration(color: colors.alertSoft, borderRadius: AppRadius.smAll),
              child: Column(
                crossAxisAlignment: CrossAxisAlignment.stretch,
                children: [
                  Text('系统通知权限未授予，无法弹出提醒。', style: AppType.meta.copyWith(color: colors.alertText)),
                  const SizedBox(height: AppSpace.sm),
                  OutlinedButton.icon(
                    onPressed: () => unawaited(state.openNotificationSettings()),
                    icon: const Icon(Icons.settings_outlined, size: 16),
                    label: const Text('去系统设置开启通知'),
                  ),
                ],
              ),
            ),
          ],
        ],
      ),
    );
  }

  Future<void> _login() async {
    final ok = await Navigator.of(context).push<bool>(
      MaterialPageRoute(builder: (_) => const LoginPage()),
    );
    if (!mounted) return;
    if (ok == true) unawaited(_load());
  }

  Widget _loginGuide(AppColors colors) {
    return _panel(
      colors,
      child: Column(
        crossAxisAlignment: CrossAxisAlignment.stretch,
        mainAxisSize: MainAxisSize.min,
        children: [
          Icon(Icons.notifications_none_outlined, size: 28, color: colors.ink500),
          const SizedBox(height: AppSpace.sm),
          Text('登录后可开启本机精准推送', style: AppType.rowTitle.copyWith(color: colors.ink950)),
          const SizedBox(height: AppSpace.xs),
          Text('选择接收的形态、分类和最低分，规则保存在你的账号上。', style: AppType.meta.copyWith(color: colors.ink500)),
          const SizedBox(height: AppSpace.lg),
          FilledButton(onPressed: _login, child: const Text('登录 / 注册')),
        ],
      ),
    );
  }

  /// ③ 接收范围：默认折叠，展开后为频道 / 形态 / 分类 / 最低分 / 试算。
  Widget _rangeStep(AppColors colors, bool enabled, Taxonomy? taxonomy) {
    return _panel(
      colors,
      child: Column(
        crossAxisAlignment: CrossAxisAlignment.stretch,
        children: [
          Semantics(
            button: true,
            expanded: _rangeExpanded,
            label: '接收范围',
            child: InkWell(
              key: const ValueKey('push-range-toggle'),
              onTap: () => setState(() => _rangeExpanded = !_rangeExpanded),
              child: ConstrainedBox(
                constraints: const BoxConstraints(minHeight: 52),
                child: Row(
                  children: [
                    Text('③ 接收范围', style: AppType.rowLabel.copyWith(color: colors.ink950, fontWeight: FontWeight.w600)),
                    const SizedBox(width: AppSpace.sm),
                    Expanded(
                      child: Text(
                        _rangeSummary(taxonomy),
                        textAlign: TextAlign.right,
                        maxLines: 1,
                        overflow: TextOverflow.ellipsis,
                        style: AppType.meta.copyWith(color: colors.ink500, fontFeatures: AppType.tabular),
                      ),
                    ),
                    const SizedBox(width: AppSpace.xs),
                    Icon(_rangeExpanded ? Icons.expand_less : Icons.expand_more, size: 20, color: colors.ink500),
                  ],
                ),
              ),
            ),
          ),
          if (_rangeExpanded) ...[
            Divider(height: AppSpace.lg, color: colors.line),
            _channelCard(colors, enabled),
            Divider(height: AppSpace.lg, color: colors.line),
            _obtainsCard(colors, enabled),
            Divider(height: AppSpace.lg, color: colors.line),
            _categoriesCard(colors, enabled, taxonomy),
            Divider(height: AppSpace.lg, color: colors.line),
            _scoreCard(colors, enabled),
            const SizedBox(height: AppSpace.sm),
            Align(
              alignment: Alignment.centerLeft,
              child: OutlinedButton.icon(
                onPressed: enabled && !_busy ? () => unawaited(_refreshPreview()) : null,
                icon: const Icon(Icons.visibility_outlined, size: 18),
                label: const Text('试算'),
              ),
            ),
            if (_preview != null || _previewError != null) ...[
              const SizedBox(height: AppSpace.sm),
              _previewInline(colors),
            ],
          ],
        ],
      ),
    );
  }

  String _rangeSummary(Taxonomy? taxonomy) {
    if (_settings == null) return '未加载';
    final totalCats = taxonomy?.categories.length ?? 0;
    final forms = _obtainModes.isEmpty ? '全部形态' : '形态 ${_obtainModes.length}/${PushSettingsPage.obtainKeys.length}';
    final cats = _categories.isEmpty ? '不限分类' : '分类 ${_categories.length}/$totalCats';
    return <String>[
      forms,
      if (_channelFilters.isNotEmpty) '频道 ${_channelFilters.length}',
      cats,
      '≥$_instantScore 分',
    ].join(' · ');
  }

  /// ④ 使用说明与更多操作（默认折叠）。
  Widget _helpStep(AppColors colors, bool enabled) {
    return Material(
      color: colors.surface,
      shape: RoundedRectangleBorder(
        borderRadius: AppRadius.lgAll,
        side: BorderSide(color: colors.line),
      ),
      clipBehavior: Clip.antiAlias,
      child: ExpansionTile(
        tilePadding: const EdgeInsets.symmetric(horizontal: AppSpace.lg),
        childrenPadding: const EdgeInsets.fromLTRB(AppSpace.lg, 0, AppSpace.lg, AppSpace.md),
        title: Text('使用说明与更多操作', style: AppType.rowLabel.copyWith(color: colors.ink950, fontWeight: FontWeight.w600)),
        children: [
          _note(colors, '关着 App 期间产生的条目不补推：连接只在本进程里，离线时命中的条目不会在下次打开时补发。'),
          _note(colors, '系统通知可以单独静音（系统设置里关掉「新条目提醒」通道）。'),
          _note(colors, '进程被杀期间收不到；国产 ROM 要把 App 加入电池白名单、允许后台自启。'),
          const SizedBox(height: AppSpace.sm),
          Align(
            alignment: Alignment.centerLeft,
            child: OutlinedButton(
              onPressed: enabled ? () => unawaited(_copyFromGlobal()) : null,
              child: const Text('复制全站规则'),
            ),
          ),
          const SizedBox(height: AppSpace.xs),
          Text('复制会用当前全站规则覆盖我的设置（是拷贝不是跟随）。', style: AppType.micro.copyWith(color: colors.ink400)),
        ],
      ),
    );
  }

  Widget _errorCard(AppColors colors, String message) {
    return _panel(
      colors,
      child: Column(
        crossAxisAlignment: CrossAxisAlignment.start,
        children: [
          Text('推送设置加载失败', style: AppType.bodyStrong.copyWith(color: colors.alert)),
          const SizedBox(height: AppSpace.sm),
          Text(message, style: AppType.meta.copyWith(color: colors.ink600)),
          const SizedBox(height: AppSpace.md),
          OutlinedButton(onPressed: () => unawaited(_load()), child: const Text('重试')),
        ],
      ),
    );
  }

  Widget _channelCard(AppColors colors, bool enabled) {
    final taxonomy = _channelTaxonomy;
    final channels = taxonomy?.visibleChannels ?? const <ChannelInfo>[];
    final selected = _channelFilters.isNotEmpty;
    final hasSettings = _settings != null;
    return _subsection(
      colors,
      title: '接收频道',
      trailing: Text(
        !hasSettings
            ? '—'
            : selected
                ? '已选 ${_channelFilters.length} 个频道'
                : '不限频道',
        style: AppType.micro.copyWith(color: colors.ink400, fontFeatures: AppType.tabular),
      ),
      caption: '按首页顶部频道选择要推的内容；点进频道可只勾其中几个栏目。',
      child: !hasSettings
          ? Text('登录后可选择接收频道。', style: AppType.meta.copyWith(color: colors.ink400))
          : !selected
              ? Row(
                  children: [
                    Expanded(
                      child: Text('当前未单独指定频道（走默认范围）', style: AppType.meta.copyWith(color: colors.ink600)),
                    ),
                    TextButton(
                      onPressed: enabled ? () => unawaited(_selectChannelsMode()) : null,
                      child: const Text('按首页频道选择'),
                    ),
                  ],
                )
              : Column(
                  crossAxisAlignment: CrossAxisAlignment.start,
                  children: [
                    Row(
                      children: [
                        Expanded(
                          child: Text('已按首页频道筛选', style: AppType.meta.copyWith(color: colors.ink600)),
                        ),
                        TextButton(
                          onPressed: enabled ? () => unawaited(_resetChannelFilters()) : null,
                          style: TextButton.styleFrom(
                            minimumSize: const Size(44, 44),
                            padding: const EdgeInsets.symmetric(horizontal: AppSpace.sm),
                            tapTargetSize: MaterialTapTargetSize.shrinkWrap,
                          ),
                          child: const Text('恢复不限'),
                        ),
                      ],
                    ),
                    if (channels.isEmpty)
                      Text('频道列表还没加载出来，稍后重试。', style: AppType.meta.copyWith(color: colors.ink400))
                    else
                      for (final ch in channels) _channelRow(colors, enabled, ch, taxonomy!),
                  ],
                ),
    );
  }

  Widget _channelRow(AppColors colors, bool enabled, ChannelInfo channel, ChannelTaxonomy taxonomy) {
    final entry = _channelEntry(channel.key);
    final isSelected = entry != null;
    final allKeys = taxonomy.categoriesForChannel(channel.key);
    final allSelected = entry != null && entry.categories.isEmpty;
    return Padding(
      padding: const EdgeInsets.only(bottom: AppSpace.sm),
      child: Column(
        crossAxisAlignment: CrossAxisAlignment.start,
        children: [
          Row(
            children: [
              _chip(
                colors,
                label: channel.label.isEmpty ? channel.key : channel.label,
                selected: isSelected,
                onSelected: enabled ? (value) => unawaited(_toggleChannel(channel.key, value)) : null,
              ),
              if (isSelected) ...[
                const Spacer(),
                TextButton(
                  onPressed: enabled ? () => unawaited(_selectAllChannelCategories(channel.key)) : null,
                  style: TextButton.styleFrom(
                    minimumSize: const Size(44, 44),
                    padding: const EdgeInsets.symmetric(horizontal: AppSpace.sm),
                    tapTargetSize: MaterialTapTargetSize.shrinkWrap,
                  ),
                  child: const Text('全选栏目'),
                ),
              ],
            ],
          ),
          if (isSelected && allKeys.isNotEmpty)
            Padding(
              padding: const EdgeInsets.only(left: AppSpace.sm, top: AppSpace.xs),
              child: Wrap(
                spacing: AppSpace.sm,
                runSpacing: AppSpace.sm,
                children: [
                  for (final key in allKeys)
                    _chip(
                      colors,
                      label: taxonomy.categoryLabelForChannel(key, channel.key),
                      selected: allSelected || (entry.categories.contains(key)),
                      onSelected: enabled ? (value) => unawaited(_toggleChannelCategory(channel.key, key, value)) : null,
                    ),
                ],
              ),
            ),
        ],
      ),
    );
  }


  Widget _obtainsCard(AppColors colors, bool enabled) {
    final total = PushSettingsPage.obtainKeys.length;
    final empty = _obtainModes.isEmpty;
    // 还没拿到服务端设置（未登录 / 加载中）时不能显示「不限」：那时我们并不知道用户的配置，
    // 和分类一样用「已选 — / N」，不然会凭空宣称「你是不限」。
    final hasSettings = _settings != null;
    return _subsection(
      colors,
      title: '形态',
      // [] 在服务端是「不限」，不是「一个都不推」：必须显式这么写，
      // 否则用户看到「一个都没勾」会点一下反而把范围从「全部」收窄成单选。
      trailing: Text(
        !hasSettings
            ? '已选 — / $total'
            : empty
                ? '不限（全部形态）'
                : '已选 ${_obtainModes.length} / $total',
        style: AppType.micro.copyWith(color: colors.ink400, fontFeatures: AppType.tabular),
      ),
      caption: hasSettings && empty
          ? '一个都不勾 = 不限（全部形态），不是「一条都不推」。'
          : '只推勾上的形态；取消最后一个会先拦一下，避免手滑变成「什么都推」。',
      child: Wrap(
        spacing: AppSpace.sm,
        runSpacing: AppSpace.sm,
        children: [
          for (final key in PushSettingsPage.obtainKeys)
            _chip(
              colors,
              label: _obtainLabel(key),
              selected: _obtainModes.contains(key),
              onSelected: enabled ? (value) => unawaited(_toggleObtain(key, value)) : null,
            ),
        ],
      ),
    );
  }

  Widget _categoriesCard(AppColors colors, bool enabled, Taxonomy? taxonomy) {
    final categories = taxonomy?.categories ?? const <LabeledKey>[];
    final total = categories.length;
    final selectedCount = _categories.length;
    final hasSettings = _settings != null;
    final countLabel = !hasSettings
        ? '已选 — / $total'
        : selectedCount == 0
            ? '未指定（全部）'
            : '已选 $selectedCount / $total';

    return _subsection(
      colors,
      title: '分类',
      trailing: Text(countLabel, style: AppType.micro.copyWith(color: colors.ink400, fontFeatures: AppType.tabular)),
      caption: '「全不选」表示不限分类（空集合在服务端 = 不限），不是一条都不推。',
      child: Column(
        crossAxisAlignment: CrossAxisAlignment.stretch,
        children: [
          Row(
            mainAxisAlignment: MainAxisAlignment.end,
            children: [
              TextButton(
                onPressed: enabled ? () => unawaited(_selectAllCategories(true)) : null,
                style: TextButton.styleFrom(
                  minimumSize: const Size(44, 44),
                  padding: const EdgeInsets.symmetric(horizontal: AppSpace.sm),
                  tapTargetSize: MaterialTapTargetSize.shrinkWrap,
                ),
                child: const Text('全选'),
              ),
              const SizedBox(width: AppSpace.xs),
              TextButton(
                onPressed: enabled ? () => unawaited(_selectAllCategories(false)) : null,
                style: TextButton.styleFrom(
                  minimumSize: const Size(56, 44),
                  padding: const EdgeInsets.symmetric(horizontal: AppSpace.sm),
                  tapTargetSize: MaterialTapTargetSize.shrinkWrap,
                ),
                child: const Text('全不选'),
              ),
            ],
          ),
          const SizedBox(height: AppSpace.xs),
          if (categories.isEmpty)
            Text('词表还没加载出来，稍后重试。', style: AppType.meta.copyWith(color: colors.ink400))
          else
            Wrap(
              spacing: AppSpace.sm,
              runSpacing: AppSpace.xs,
              children: [
                for (final item in categories)
                  _chip(
                    colors,
                    label: item.label.isEmpty ? item.key : item.label,
                    selected: _categories.contains(item.key),
                    onSelected: enabled ? (value) => unawaited(_toggleCategory(item.key, value)) : null,
                  ),
              ],
            ),
        ],
      ),
    );
  }

  Widget _scoreCard(AppColors colors, bool enabled) {
    return _subsection(
      colors,
      title: '最低分',
      trailing: Text(
        _settings == null ? '—' : '$_instantScore 分',
        style: AppType.bodyStrong.copyWith(color: colors.ink950, fontFeatures: AppType.tabular),
      ),
      caption: '低于这个分不即时提醒。',
      child: Column(
        crossAxisAlignment: CrossAxisAlignment.start,
        children: [
          Semantics(
            label: '最低推送分数',
            child: Slider(
              value: _instantScore.toDouble().clamp(0, 100),
              min: 0,
              max: 100,
              label: '$_instantScore',
              onChanged: enabled ? (value) => setState(() => _instantScore = value.round()) : null,
              onChangeEnd: enabled ? (value) => unawaited(_commitScore(value)) : null,
            ),
          ),
          Row(
            children: [
              Text('0', style: AppType.micro.copyWith(color: colors.ink400)),
              const Spacer(),
              Text('100', style: AppType.micro.copyWith(color: colors.ink400)),
            ],
          ),
        ],
      ),
    );
  }

  /// 试算内联结果（放在试算按钮下方，不弹多条 SnackBar）。
  Widget _previewInline(AppColors colors) {
    final preview = _preview;
    final batchClosed = preview?.batchIntervalMin == 0;
    final headline = preview == null
        ? ''
        : batchClosed
            ? '即时 ${preview.instantTotal} 条 · 攒批已关闭'
            : '即时 ${preview.instantTotal} 条 · 攒批 ${preview.batchTotal} 条';
    return Column(
      crossAxisAlignment: CrossAxisAlignment.start,
      children: [
        if (preview != null) ...[
          Text(headline, style: AppType.bodyStrong.copyWith(color: colors.ink950)),
          const SizedBox(height: 2),
          Text(
            '通过筛选 ${preview.matched} / 扫描 ${preview.scanned} 条',
            style: AppType.micro.copyWith(color: colors.ink400, fontFeatures: AppType.tabular),
          ),
          if (preview.samples.isNotEmpty) ...[
            const SizedBox(height: AppSpace.sm),
            Text('前几条命中示例（达到最低分 $_instantScore 分）：', style: AppType.metaStrong.copyWith(color: colors.ink600)),
            for (final line in preview.samples.take(3))
              Padding(
                padding: const EdgeInsets.only(top: 2),
                child: Text('• $line', maxLines: 1, overflow: TextOverflow.ellipsis, style: AppType.meta.copyWith(color: colors.ink600)),
              ),
          ],
          const SizedBox(height: AppSpace.sm),
          Text(
            '口径：按规则命中算，不等于一定推送 —— 实际还受每小时频控、免打扰时段、攒批与去重影响；'
            '限时/兑换码类条目先经过获取方式判定，不受最低分影响。',
            style: AppType.meta.copyWith(color: colors.ink500),
          ),
        ] else
          Text(_previewError ?? '试算失败', style: AppType.meta.copyWith(color: colors.alert)),
      ],
    );
  }

  /// 设置项卡片：标题 + 右侧附属控件 + 一句话说明 + 内容。静态面板零阴影，靠 1px 线分块。
  /// ③ 内部子区块：白底平铺、不另套内层卡片底色盒。
  Widget _subsection(
    AppColors colors, {
    required String title,
    String? caption,
    Widget? trailing,
    required Widget child,
  }) {
    return Padding(
      padding: const EdgeInsets.symmetric(vertical: AppSpace.xs),
      child: Column(
        crossAxisAlignment: CrossAxisAlignment.start,
        children: [
          Row(
            children: [
              Expanded(child: Text(title, style: AppType.rowLabel.copyWith(color: colors.ink950))),
              ?trailing,
            ],
          ),
          if (caption != null) ...[
            const SizedBox(height: 2),
            Text(caption, style: AppType.meta.copyWith(color: colors.ink500)),
          ],
          const SizedBox(height: AppSpace.sm),
          child,
        ],
      ),
    );
  }

  Widget _panel(AppColors colors, {required Widget child}) {
    return Container(
      padding: const EdgeInsets.fromLTRB(AppSpace.lg, AppSpace.md, AppSpace.lg, AppSpace.md),
      decoration: BoxDecoration(
        color: colors.surface,
        borderRadius: AppRadius.lgAll,
        border: Border.all(color: colors.line),
      ),
      child: child,
    );
  }

  /// 多选项 chip：统一走 [AppChoiceChip]（选中靛青字+浅靛底+1px 靛边，未选白底灰边，外层热区 ≥44dp）。
  Widget _chip(AppColors _, {required String label, required bool selected, ValueChanged<bool>? onSelected}) {
    return AppChoiceChip(
      label: label,
      selected: selected,
      onSelected: onSelected,
    );
  }

  Widget _note(AppColors colors, String text) {
    return Padding(
      padding: const EdgeInsets.only(bottom: AppSpace.xs),
      child: Text(text, style: AppType.meta.copyWith(color: colors.ink400)),
    );
  }
}
