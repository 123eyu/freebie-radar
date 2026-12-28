import 'dart:async';

import 'package:material_ui/material_ui.dart';

import 'api.dart';
import 'app_config.dart';
import 'auth_links.dart';
import 'feed_query.dart';
import 'models.dart';
import 'push_notifications.dart';
import 'push_socket.dart';
import 'storage.dart';


/// 「新条目提醒」的真实有效状态：区分「用户主动关闭」与「系统通知权限未授予」。
enum PushAlertState { disabledByUser, permissionDenied, waitingLogin, active }
/// 通知快捷动作成功后的状态变更事件：只用来刷新前台 UI（收藏 → applyItemState，
/// 关闭 → removeItem），不携带导航语义，与 [AppState.pushOpenItems] 分开。
class PushItemStateChanged {
  const PushItemStateChanged({required this.itemId, required this.action});

  final int itemId;

  /// 已成功执行的快捷动作：`star` / `hide`。
  final String action;
}

/// 创建长连接客户端；测试注入假连接时替换它。
typedef PushSocketFactory = PushSocketClient Function({
  required String baseUrl,
  required SessionCookieStore session,
  required void Function(PushItem item) onItem,
});

/// 全局状态：接口地址、站点身份、词表/频道、游客已读。
///
/// 只有「跨页面共享」的东西放这里；一页列表的加载、分页、筛选在 `FeedController`，
/// 详情页自己的状态在详情页。这样下拉刷新不会牵动别的页面重建。

class AppState extends ChangeNotifier {
  AppState({
    required this.prefs,
    required String baseUrl,
    RadarApi Function(String baseUrl, SessionCookieStore session)? apiFactory,
    SessionCookieStore Function(String siteKey)? sessionFactory,
    PkceVerifierStore Function(String siteKey)? verifierFactory,
    PushNotificationHost? pushHost,
    PushSocketFactory? pushSocketFactory,
  })  : _apiFactory = apiFactory ?? _defaultApiFactory,
        _sessionFactory = sessionFactory ?? _defaultSessionFactory,
        _verifierFactory = verifierFactory ?? _defaultVerifierFactory,
        _pushHost = pushHost ?? AndroidPushNotificationHost(),
        _pushSocketFactory = pushSocketFactory ?? _defaultPushSocketFactory,
        _baseUrl = AppConfig.normalize(baseUrl) {
    _rebuildApi();
  }

  /// 从本地偏好里读接口地址后建状态；读不到就用编译期默认值。
  static Future<AppState> create({
    LocalPrefs? prefs,
    RadarApi Function(String, SessionCookieStore)? apiFactory,
    SessionCookieStore Function(String)? sessionFactory,
    PkceVerifierStore Function(String)? verifierFactory,
  }) async {
    final store = prefs ?? LocalPrefs(PrefsKeyValueStore());
    final saved = await store.readBaseUrl();
    return AppState(
      prefs: store,
      baseUrl: saved == null || saved.isEmpty ? AppConfig.defaultBaseUrl : saved,
      apiFactory: apiFactory,
      sessionFactory: sessionFactory,
      verifierFactory: verifierFactory,
    );
  }

  /// 启动时把本地存过的接口地址同步过来。
  ///
  /// 先按编译期默认值同步建状态（首帧不用等 prefs），再切到用户改过的地址；
  /// 没存过就什么都不做，避免白跑一次 `changeBaseUrl`。
  Future<void> applyStoredBaseUrl() async {
    final saved = await prefs.readBaseUrl();
    if (saved == null || saved.isEmpty) return;
    await changeBaseUrl(saved);
  }

  static RadarApi _defaultApiFactory(String baseUrl, SessionCookieStore session) =>
      HttpRadarApi(baseUrl: baseUrl, session: session);

  static SessionCookieStore _defaultSessionFactory(String siteKey) =>
      SecureSessionStore(key: 'radar_session|$siteKey');

  /// PKCE verifier 按站点分开存：A 站发起的登录不能在 B 站兑换。
  static PkceVerifierStore _defaultVerifierFactory(String siteKey) =>
      SecurePkceVerifierStore(key: 'radar_pkce|$siteKey');

  static PushSocketClient _defaultPushSocketFactory({
    required String baseUrl,
    required SessionCookieStore session,
    required void Function(PushItem item) onItem,
  }) =>
      PushSocketClient(baseUrl: baseUrl, session: session, onItem: onItem);

  final LocalPrefs prefs;
  final RadarApi Function(String baseUrl, SessionCookieStore session) _apiFactory;
  final SessionCookieStore Function(String siteKey) _sessionFactory;
  final PkceVerifierStore Function(String siteKey) _verifierFactory;
  final PushNotificationHost _pushHost;
  final PushSocketFactory _pushSocketFactory;

  String _baseUrl;
  late RadarApi _api;
  late SessionCookieStore _session;
  late PkceVerifierStore _verifiers;

  Taxonomy? _taxonomy;
  String? _taxonomyError;
  SiteBootstrap? _bootstrap;
  String? _bootstrapError;
  Set<int> _guestReadIds = <int>{};
  String? _lastPreset;
  List<SourceOption>? _sources;
  String? _sourcesError;
  bool _loading = true;
  bool _pushAlertsEnabled = false;
  PushPermissionStatus _pushPermission = PushPermissionStatus.unknown;
  bool _pushBlockedByPermission = false;
  ThemeMode _themeMode = ThemeMode.system;
  bool _pushCatchUpRan = false;
  int _lastSeenPushItemId = 0;
  PushSocketClient? _pushSocket;
  final StreamController<int> _pushOpenItems = StreamController<int>.broadcast();
  final StreamController<String> _pushNotices = StreamController<String>.broadcast();
  final StreamController<PushItemStateChanged> _pushItemStateChanges = StreamController<PushItemStateChanged>.broadcast();
  final StreamController<PushItem> _pushNewItems = StreamController<PushItem>.broadcast();
  final StreamController<String> _sessionNotices = StreamController<String>.broadcast();
  final StreamController<String> _catchUpSummaries = StreamController<String>.broadcast();
  String? _catchUpBanner;
  bool _disposed = false;
  bool _apiInitialized = false;

  bool _handlingSessionExpiry = false;
  Future<void>? _sessionExpiryFuture;
  int _sessionExpiredNoticeCount = 0;

  int _pkceAttempt = 0;
  Future<void> _pkceStorageQueue = Future<void>.value();
  int? _queuedPushItemId;
  final List<PushItemStateChanged> _queuedPushItemActions = <PushItemStateChanged>[];

  String get baseUrl => _baseUrl;

  RadarApi get api => _api;

  /// 会话存储的命名空间：用接口地址区分不同站点。
  String get siteKey => _baseUrl.toLowerCase();

  Taxonomy? get taxonomy => _taxonomy;

  String? get taxonomyError => _taxonomyError;

  SiteBootstrap? get bootstrap => _bootstrap;

  String? get bootstrapError => _bootstrapError;

  Set<int> get guestReadIds => _guestReadIds;

  /// 上次停留的频道；换设备/重启后接着看。
  String? get lastPreset => _lastPreset;

  Future<void> rememberPreset(String preset) async {
    if (_lastPreset == preset) return;
    _lastPreset = preset;
    await prefs.writeLastPreset(preset);
  }

  List<SourceOption>? get sources => _sources;

  String? get sourcesError => _sourcesError;

  bool get loading => _loading;

  /// 「新条目提醒」开关（设备级）。开着且已登录时才会维持长连接与前台服务。
  bool get pushAlertsEnabled => _pushAlertsEnabled;
  /// 实时读取的系统通知权限状态。
  PushPermissionStatus get pushPermission => _pushPermission;

  /// 用户尝试开启提醒但被系统通知权限拒绝 / 权限在系统设置里被撤回。
  bool get pushBlockedByPermission => _pushBlockedByPermission;

  /// 综合「用户偏好 / 系统通知权限 / 登录态」后的真实提醒状态。
  PushAlertState get pushAlertState {
    if (_pushBlockedByPermission) return PushAlertState.permissionDenied;
    if (!_pushAlertsEnabled) return PushAlertState.disabledByUser;
    if (_pushPermission == PushPermissionStatus.denied) return PushAlertState.permissionDenied;
    if (!isLoggedIn) return PushAlertState.waitingLogin;
    return PushAlertState.active;
  }

  /// 外观主题模式（浅色 / 深色 / 跟随系统），设备级持久化。
  ThemeMode get themeMode => _themeMode;

  Future<void> setThemeMode(ThemeMode mode) async {
    if (_themeMode == mode) return;
    _themeMode = mode;
    await prefs.writeThemeModeName(switch (mode) {
      ThemeMode.light => 'light',
      ThemeMode.dark => 'dark',
      ThemeMode.system => null,
    });
    notifyListeners();
  }

  /// 实时向原生层核对通知权限（如从系统设置返回后调用）。
  Future<PushPermissionStatus> refreshPushPermission() async {
    final status = await _pushHost.checkNotificationPermission();
    var changed = status != _pushPermission;
    _pushPermission = status;
    if (status == PushPermissionStatus.granted && _pushBlockedByPermission) {
      _pushBlockedByPermission = false;
      changed = true;
    } else if (status == PushPermissionStatus.denied && _pushAlertsEnabled) {
      _pushBlockedByPermission = true;
      _pushAlertsEnabled = false;
      await prefs.writePushAlertsEnabled(false);
      await _stopPushAlerts();
      changed = true;
    }
    if (changed) notifyListeners();
    return status;
  }

  /// 打开系统「应用通知设置」页。
  Future<bool> openNotificationSettings() => _pushHost.openNotificationSettings();

  /// 点系统通知要打开的条目 id；由根导航订阅（见 main.dart）。
  Stream<int> get pushOpenItems => _pushOpenItems.stream;

  /// 服务端推来的纯提示帧（`notice`）：只用来弹一句提示，没有条目、没有 id。
  /// 推送设置页订阅它弹 SnackBar；不接 `pushOpenItems`，永远不会跳详情。
  Stream<String> get pushNotices => _pushNotices.stream;

  /// 通知快捷动作（收藏 / 关闭）成功后的状态变更；列表页订阅后同步本地行。
  Stream<PushItemStateChanged> get pushItemStateChanges => _pushItemStateChanges.stream;

  /// 长连接推来的新条目；列表页订阅后做静默增量刷新（不切骨架、不清空旧行）。
  /// 长连接推来的新条目；列表页订阅后做静默增量刷新（不切骨架、不清空旧行）。
  Stream<PushItem> get pushNewItems => _pushNewItems.stream;

  /// 测试注入一条长连接新条目事件（走与真实 onItem 相同的广播流）。
  void emitPushNewItemForTest(PushItem item) {
    if (!_pushNewItems.isClosed) _pushNewItems.add(item);
  }
  /// 冷启动时通知点击可能早于订阅者：这里取一次排队的 id。
  int? takeQueuedPushItem() {
    final id = _queuedPushItemId;
    _queuedPushItemId = null;
    return id;
  }

  /// 冷启动时通知快捷动作可能早于列表订阅：把排队的事件一次取空。
  List<PushItemStateChanged> takeQueuedPushItemActions() {
    final queued = List<PushItemStateChanged>.of(_queuedPushItemActions);
    _queuedPushItemActions.clear();
    return queued;
  }

  AppUser? get user => _bootstrap?.user;

  bool get isLoggedIn => user != null;

  /// 登录墙生效且当前没登录：整站数据都取不到，只能先登录。
  bool get loginRequired => (_bootstrap?.loginRequired ?? false) && !isLoggedIn && !(_bootstrap?.isAdmin ?? false);

  /// 站点关了登录时，登录入口也没意义。
  bool get loginEnabled => _bootstrap?.loginEnabled ?? true;

  /// 首屏要用的三件事都拿到了才让列表去取数。
  bool get ready => !_loading && _taxonomy != null && _bootstrap != null;

  /// 首次加载：先游客偏好，再站点信息，最后按身份决定要不要拉词表。
  ///
  /// 顺序不能换也不能并行：站点开了登录墙（`LOGIN_REQUIRED=1`）时，未登录访客请求
  /// `/api/taxonomy` 会被 401，并行拉会让首屏先落到「初始化失败」而不是登录页。
  Future<void> start() async {
    _loading = true;
    notifyListeners();
    await _loadThemeMode();
    await _loadGuestRead();
    await _loadBootstrap();
    await _syncTaxonomy(force: false);
    await _initPushAlerts();
    _loading = false;
    notifyListeners();
    await _syncPushAlerts();
  }

  /// 把原生侧持久化队列里的通知快捷动作按 FIFO 顺序串行执行。
  ///
  /// 远端 API 执行成功才 `ack` 出队；网络/接口失败记一次 `fail`（持久化计数，达上限丢弃）。
  /// 每轮 drain 内同一个 `(itemId, action)` 最多尝试一次，失败项留给下次启动 / reload /
  /// 登录成功 / 回前台恢复网络时再重试，避免单轮空转。未登录时保留队列不执行。
  Future<void>? _drainFuture;

  /// 触发一轮 drain；若已有 drain 在跑则返回当前 drain 的 Future（不并发写接口）。
  Future<void> drainPendingNotificationActions() {
    if (!isLoggedIn || _disposed) return Future<void>.value();
    return _drainFuture ??= _runNotificationDrainLoop();
  }

  Future<void> _runNotificationDrainLoop() async {
    final attempted = <String>{};
    try {
      while (isLoggedIn && !_disposed) {
        final List<PendingNotificationAction> batch;
        try {
          batch = await _pushHost.snapshotPendingNotificationActions();
        } on Object {
          // 读队列失败（平台异常）：结束本轮 drain，剩余动作留给下次触发
          break;
        }
        PendingNotificationAction? next;
        for (final item in batch) {
          if (!attempted.contains('${item.itemId}:${item.action}')) {
            next = item;
            break;
          }
        }
        if (next == null) break;
        attempted.add('${next.itemId}:${next.action}');
        if (next.itemId <= 0 || (next.action != 'star' && next.action != 'hide')) {
          await _pushHost.ackPendingNotificationAction(next.itemId, next.action);
          continue;
        }
        final ok = await _executeNotificationAction(next.itemId, next.action);
        if (!ok) {
          await _pushHost.failPendingNotificationAction(next.itemId, next.action);
        }
        if (!isLoggedIn) break;
        if (ok) {
          await _pushHost.ackPendingNotificationAction(next.itemId, next.action);
        }
      }
    } finally {
      _drainFuture = null;
    }
  }

  /// 启动时的推送状态恢复：开关偏好、通知点击留下的 item id、常驻通知上的「关闭提醒」。
  Future<void> _initPushAlerts() async {
    _pushAlertsEnabled = await prefs.readPushAlertsEnabled();
    _lastSeenPushItemId = await prefs.readLastSeenPushItemId();
    _pushPermission = await _pushHost.checkNotificationPermission();
    if (_pushPermission == PushPermissionStatus.denied && _pushAlertsEnabled) {
      _pushBlockedByPermission = true;
      _pushAlertsEnabled = false;
      await prefs.writePushAlertsEnabled(false);
    }
    _pushHost.setOnOpenItem(_openPushItem);
    _pushHost.setOnDisabledByUser(() => unawaited(setPushAlertsEnabled(false)));
    _pushHost.setOnServiceState(_onPushServiceState);
    _pushHost.setOnNotificationAction(_handleNotificationAction);
    // 冷启动前可能连着点了好几条通知：原生侧是队列，这里按顺序取空，
    // 只取一个会让先点的那条永远打不开。
    while (true) {
      final pending = await _pushHost.takePendingItemId();
      if (pending == null) break;
      _openPushItem(pending);
    }
    // 不等 drain：队列里的动作要走网络（每条两次 15s 超时），不能卡住启动首屏
    unawaited(drainPendingNotificationActions());
    if (await _pushHost.takeDisabledByUser()) {
      _pushAlertsEnabled = false;
      await prefs.writePushAlertsEnabled(false);
    }
  }

  /// 原生服务被系统超时停服 / 划掉 / 销毁时同步 Dart 开关与长连接，杜绝假绿。
  void _onPushServiceState(bool running) {
    if (running || !_pushAlertsEnabled || _disposed) return;
    _pushAlertsEnabled = false;
    unawaited(prefs.writePushAlertsEnabled(false));
    unawaited(_stopPushAlerts());
    notifyListeners();
  }

  Future<void> _loadThemeMode() async {
    final name = await prefs.readThemeModeName();
    _themeMode = switch (name) {
      'light' => ThemeMode.light,
      'dark' => ThemeMode.dark,
      _ => ThemeMode.system,
    };
  }

  Future<void> _loadGuestRead() async {
    _guestReadIds = await prefs.readGuestReadIds(siteKey);
    _lastPreset = await prefs.readLastPreset();
  }

  Future<void> _loadBootstrap() async {
    try {
      _bootstrap = await _api.bootstrap();
      _bootstrapError = null;
    } on ApiFailure catch (error) {
      _bootstrap = null;
      _bootstrapError = error.message;
    } catch (error) {
      _bootstrap = null;
      _bootstrapError = '$error';
    }
  }

  Future<void> _loadTaxonomy() async {
    try {
      _taxonomy = await _api.taxonomy();
      _taxonomyError = null;
    } on ApiFailure catch (error) {
      _taxonomy = null;
      _taxonomyError = error.message;
    } catch (error) {
      _taxonomy = null;
      _taxonomyError = '$error';
    }
  }

  /// 词表只在「不是登录墙下的游客」时才取：
  /// 那种状态下接口是 401，提前拉等于给自己造一个假错误。
  Future<void> _syncTaxonomy({required bool force}) async {
    if (loginRequired) {
      _taxonomy = null;
      _taxonomyError = null;
      return;
    }
    if (force || _taxonomy == null) await _loadTaxonomy();
  }

  /// 重试首屏（详情/列表取数失败时也用它兜一次）。
  Future<void> reload() async {
    _loading = true;
    notifyListeners();
    await _loadBootstrap();
    await _syncTaxonomy(force: true);
    _loading = false;
    notifyListeners();
    unawaited(drainPendingNotificationActions());
  }

  /// 登录成功后刷新身份（`isAdmin`、游客隐藏分类都在 bootstrap 里）。
  Future<AppUser> login(String username, String password) async {
    final user = await _api.login(username, password);
    await _refreshAfterLogin();
    return user;
  }

  /// 登录之后的收尾：身份与登录墙状态变了，词表可能还一次都没拉过（登录墙下的游客没资格拉）。
  Future<void> _refreshAfterLogin() async {
    await _loadBootstrap();
    await _syncTaxonomy(force: false);
    notifyListeners();
    await _syncPushAlerts();
    // 登录页 _submitting 等的是 login() 返回，不能被队列动作的网络耗时卡住
    unawaited(drainPendingNotificationActions());
  }

  /// 发起第三方登录：生成 PKCE 凭据、把 verifier 落盘，返回要交给系统浏览器的地址。
  ///
  /// verifier 必须落盘（secure storage）而不是只放内存：浏览器授权期间系统可能把 App 杀掉，
  /// 冷启动由 deep link 拉起来时还要拿它去兑换。
  ///
  /// 防重入语义：**后一次 begin 作废旧 attempt**（生成新 verifier 覆盖旧的，旧 attempt token 失效）。
  /// 写盘通过 [_serializeVerifier] 串行化：若写入期间又被 cancel 或新 begin 取代，
  /// 旧调用抛 [ApiFailure] 而不再把已被覆盖的 challenge 交给调用方去开浏览器。
  Future<String> beginThirdPartyLogin(String provider) async {
    final attempt = ++_pkceAttempt;
    final pair = createPkcePair();
    final written = await _serializeVerifier(() async {
      if (attempt != _pkceAttempt) return false;
      await _verifiers.write(pair.verifier);
      return attempt == _pkceAttempt;
    });
    if (!written || attempt != _pkceAttempt) {
      throw const ApiFailure('这次第三方登录已被取消或更新，请重新点击登录。');
    }
    return buildThirdPartyLoginUrl(_baseUrl, provider, pair.challenge);
  }

  /// 取消进行中的第三方登录：作废 attempt token 并清掉安全存储里的 verifier，
  /// 迟到的 deep link 拿不到 verifier 就不会发起兑换。
  Future<void> cancelThirdPartyLogin() {
    _pkceAttempt += 1;
    return _serializeVerifier(() async {
      await _verifiers.take();
    });
  }

  Future<T> _serializeVerifier<T>(Future<T> Function() action) {
    final completer = Completer<T>();
    _pkceStorageQueue = _pkceStorageQueue.then((_) async {
      try {
        completer.complete(await action());
      } on Object catch (error, stackTrace) {
        completer.completeError(error, stackTrace);
      }
    });
    return completer.future;
  }

  /// 第三方登录的最后一步：deep link 里的一次性交接码 + 本地 verifier 换会话。
  ///
  /// 换完必须重新拉 bootstrap：`isAdmin`、游客隐藏分类、登录墙状态都在那份回包里，
  /// 只把用户对象塞进内存会让「已登录但界面还按游客渲染」。
  Future<AppUser> completeThirdPartyLogin(String code) async {
    final verifier = await _serializeVerifier(() => _verifiers.take());
    if (verifier == null || verifier.isEmpty) {
      throw const ApiFailure('这次登录的 PKCE 凭据已丢失，请重新点一次登录。');
    }
    final user = await _api.completeThirdPartyLogin(code, verifier);
    await _refreshAfterLogin();
    return user;
  }

  /// 站点要求的 LINUX DO 最低信任等级：只用来把服务端的拒绝写成具体文案。
  int get minTrustLevel => _bootstrap?.minTrustLevel ?? 0;

  Future<void> logout() async {
    try {
      await _api.logout();
    } finally {
      // `HttpRadarApi.logout` 在 finally 里清掉本地 Cookie 后仍会把网络异常抛出来：
      // 不管请求成没成，本地都已经是登出态，清理必须照做，否则断网退出会把
      // 旧账号的前台服务与长连接留在后台。
      //
      // 第一句直接停推送，不用 `_syncPushAlerts()`：它按 `isLoggedIn` 判断，
      // 而这里 `_bootstrap` 还留着旧用户，调用它等于什么都不做。
      await _stopPushAlerts();
      try {
        await _loadBootstrap();
      } catch (error) {
        // `_json` 抛的是 HttpException / SocketException，`_loadBootstrap` 只接了
        // ApiFailure；拉不到身份就按游客处理，不能让旧账号继续留在界面上。
        _bootstrap = null;
        _bootstrapError = error is ApiFailure ? error.message : '登出后刷新身份失败';
      }
      try {
        // 登出后如果站点有登录墙，词表就又变成「游客不该取」的状态
        await _syncTaxonomy(force: false);
      } catch (_) {
        _taxonomy = null;
      }
      notifyListeners();
    }
  }

  /// 换接口地址：持久化 + 换一套 API/会话/游客偏好。旧站点的状态一律不沿用。
  ///
  /// 旧站点排队的通知快捷动作按条目 id 在新站点毫无意义，换站前清空原生队列，
  /// 避免 reload() 里的 drain 把它们执行到新站点上。
  Future<void> changeBaseUrl(String raw) async {
    final next = AppConfig.normalize(raw);
    if (next.isEmpty || next == _baseUrl) return;
    await _stopPushAlerts();
    await _pushHost.clearPendingNotificationActions();
    _queuedPushItemActions.clear();
    _pkceAttempt += 1;
    _catchUpBanner = null;
    _baseUrl = next;
    await prefs.writeBaseUrl(next);
    _rebuildApi();
    _taxonomy = null;
    _bootstrap = null;
    _sources = null;
    _guestReadIds = <int>{};
    await _loadGuestRead();
    notifyListeners();
    await reload();
    await _syncPushAlerts();
  }

  void _rebuildApi() {
    final previous = _apiInitialized ? _api : null;
    _session = _sessionFactory(siteKey);
    _verifiers = _verifierFactory(siteKey);
    final next = _apiFactory(_baseUrl, _session);
    _api = next;
    _apiInitialized = true;
    if (previous is HttpRadarApi && !identical(previous, next)) previous.close();
    if (next is HttpRadarApi) {
      next.onUnauthorized = (failure) {
        unawaited(handleSessionUnauthorized(path: failure.uri?.path));
      };
    }
  }

  /* ------------------------------------------------------------------ *
   * 401 会话失效全局收敛
   * ------------------------------------------------------------------ */

  /// 会话失效通知流（用于全局 SnackBar「登录已过期，请重新登录」）。
  Stream<String> get sessionNotices => _sessionNotices.stream;

  /// 累计发出的会话过期提示次数（单测断言并发 401 只提示一次用）。
  int get sessionExpiredNoticeCount => _sessionExpiredNoticeCount;

  /// 401 收敛：仅在确实已登录或持有会话凭据时执行一次；未登录游客与登录/兑换接口豁免。
  Future<void> handleSessionUnauthorized({String? path}) {
    if (path != null && _isAuthFlowPath(path)) return Future<void>.value();
    if (_disposed) return Future<void>.value();
    final running = _sessionExpiryFuture;
    if (running != null) return running;
    final future = _runSessionExpiry();
    _sessionExpiryFuture = future;
    return future.whenComplete(() {
      if (identical(_sessionExpiryFuture, future)) _sessionExpiryFuture = null;
    });
  }

  static bool _isAuthFlowPath(String path) =>
      path.contains('/api/auth/password/login') ||
      path.contains('/api/auth/app/exchange') ||
      path.contains('/api/auth/logout');

  Future<void> _runSessionExpiry() async {
    if (_handlingSessionExpiry || _disposed) return;
    final storedSession = await _session.read();
    final api = _api;
    final hasApiSession = api is HttpRadarApi && api.hasSession;
    if (!isLoggedIn && (storedSession == null || storedSession.isEmpty) && !hasApiSession) {
      return;
    }
    if (_disposed) {
      return;
    }
    _handlingSessionExpiry = true;
    try {
      // 停推送 socket / 前台服务与自动重连，清掉本地会话凭据
      await _stopPushAlerts();
      await _session.write(null);
      if (api is HttpRadarApi) await api.clearLocalSession();
      if (_disposed) return;
      // 以游客身份静默重载 bootstrap（不动 _loading，不整屏跳启动页/红屏）
      await _loadBootstrap();
      await _syncTaxonomy(force: false);
      if (_disposed) return;
      notifyListeners();
      _sessionExpiredNoticeCount += 1;
      if (!_sessionNotices.isClosed) _sessionNotices.add('登录已过期，请重新登录');
    } finally {
      _handlingSessionExpiry = false;
    }
  }
  /* ------------------------------------------------------------------ *
   * App 长连接推送（后台服务 + WebSocket + 通知点击）
   * ------------------------------------------------------------------ */

  /// 打开/关闭「新条目提醒」：持久化偏好，然后按登录态启停前台服务与长连接。
  Future<void> setPushAlertsEnabled(bool enabled) async {
    if (!enabled) _pushBlockedByPermission = false;
    if (_pushAlertsEnabled == enabled && !(enabled && _pushBlockedByPermission)) {
      if (enabled) await _syncPushAlerts();
      return;
    }
    _pushAlertsEnabled = enabled;
    await prefs.writePushAlertsEnabled(enabled);
    notifyListeners();
    await _syncPushAlerts();
  }

  /// 前台恢复时核对系统通知权限，并跳过退避立即重连（网络切换同理）。
  Future<void> resumePushConnection() async {
    await refreshPushPermission();
    if (isLoggedIn && !_disposed) unawaited(drainPendingNotificationActions());
    if (!_pushAlertsEnabled || !isLoggedIn) return;
    await _pushSocket?.reconnectNow();
  }
  /// 让「前台服务 + 长连接」跟当前身份对齐：登录且开关打开才跑，其余情况全部停掉。
  Future<void> _syncPushAlerts() async {
    if (!_pushAlertsEnabled || !isLoggedIn) {
      await _stopPushAlerts();
      return;
    }
    // 通知权限被拒 / 前台服务起不来时如实回 false：开关必须跟着回到关闭，
    // 否则用户会以为「已开启」，实际上一条通知都发不出来。
    final started = await _pushHost.start();
    if (!started) {
      final permission = await _pushHost.checkNotificationPermission();
      _pushPermission = permission;
      _pushBlockedByPermission = permission == PushPermissionStatus.denied;
      _pushAlertsEnabled = false;
      await prefs.writePushAlertsEnabled(false);
      notifyListeners();
      await _stopPushAlerts();
      return;
    }
    _pushPermission = PushPermissionStatus.granted;
    _pushBlockedByPermission = false;
    final socket = _pushSocket ??= _pushSocketFactory(
      baseUrl: _baseUrl,
      session: _session,
      onItem: _onPushItem,
    );
    // notice 帧的回调挂在这里而不是工厂签名里：注入假连接的测试不用跟着改，
    // 而且「谁负责显示」只有一个答案（AppState 的 pushNotices 流）。
    socket.onNotice = _onPushNotice;
    socket.onAuthRejected = () => unawaited(handleSessionUnauthorized());
    await socket.start();
    if (!_pushCatchUpRan) {
      _pushCatchUpRan = true;
      // 进程被杀期间没有连接：启动时用现有接口补一次「有没有漏」
      unawaited(_catchUpPushItems());
    }
  }

  Future<void> _stopPushAlerts() async {
    final socket = _pushSocket;
    _pushSocket = null;
    _pushCatchUpRan = false;
    await socket?.stop();
    await _pushHost.stop();
  }

  /// 纯提示帧：只转给订阅者弹提示，不碰通知、不记 id、不跳详情。
  void _onPushNotice(String text) {
    if (_pushNotices.isClosed) return;
    _pushNotices.add(text);
  }

  void _onPushItem(PushItem item) {
    unawaited(_pushHost.notify(PushNotification(
      itemId: item.id,
      title: item.title,
      body: _pushBody(item),
    )));
    unawaited(_rememberPushItem(item.id));
    if (!_pushNewItems.isClosed) _pushNewItems.add(item);
  }

  String _pushBody(PushItem item) {
    final parts = [item.category, item.obtain]
        .whereType<String>()
        .map((value) => value.trim())
        .where((value) => value.isNotEmpty)
        .toList(growable: false);
    return parts.isEmpty ? '点击查看详情' : '${parts.join(' · ')} · 点击查看详情';
  }

  Future<void> _rememberPushItem(int id) async {
    if (id <= _lastSeenPushItemId) return;
    _lastSeenPushItemId = id;
    await prefs.writeLastSeenPushItemId(id);
  }

  /// 启动兜底：分页拉最新条目（直到覆盖上次已见 id 或累计 100 条封顶），汇总漏掉的条目。
  /// missed == 1 保持打开单条详情；missed > 1 写准确条数并在 Feed 顶部显示一次性汇总横幅。
  String? get catchUpBanner => _catchUpBanner;

  Stream<String> get catchUpSummaries => _catchUpSummaries.stream;

  void dismissCatchUpBanner() {
    if (_catchUpBanner == null) return;
    _catchUpBanner = null;
    if (!_disposed) notifyListeners();
  }

  Future<void> _catchUpPushItems() async {
    if (!_pushAlertsEnabled || !isLoggedIn) return;
    const pageSize = 20;
    const maxCatchUp = 100;
    final lastSeen = _lastSeenPushItemId;
    try {
      final collected = <RadarItem>[];
      final seenIds = <int>{};
      var offset = 0;
      while (offset < maxCatchUp) {
        final page = await _api.items(FeedQuery(preset: 'all', limit: pageSize, offset: offset, sort: FeedSort.newest));
        if (page.items.isEmpty) break;
        var reachedSeen = false;
        for (final item in page.items) {
          if (lastSeen > 0 && item.id <= lastSeen) reachedSeen = true;
          if (item.id > lastSeen && seenIds.add(item.id) && collected.length < maxCatchUp) {
            collected.add(item);
          }
        }
        offset += pageSize;
        if (reachedSeen || collected.length >= maxCatchUp || offset >= page.total) break;
      }
      final fresh = collected;
      if (fresh.isEmpty) return;
      final missed = fresh.length;
      final newest = fresh.first;
      await _pushHost.notify(PushNotification(
        itemId: newest.id,
        title: '错过 $missed 条更新',
        body: newest.title,
      ));
      var maxId = lastSeen;
      for (final item in fresh) {
        if (item.id > maxId) maxId = item.id;
      }
      _lastSeenPushItemId = maxId;
      await prefs.writeLastSeenPushItemId(maxId);
      if (missed > 1 && !_disposed) {
        _catchUpBanner = '离线期间还有 ${missed - 1} 条新福利，已为你刷新列表';
        if (!_catchUpSummaries.isClosed) _catchUpSummaries.add(_catchUpBanner!);
        notifyListeners();
      }
    } on ApiFailure {
      // 启动兜底失败不阻塞首屏；下次回前台 / 下一次通知会补上
    } catch (error) {
      debugPrint('启动补漏拉取异常：$error');
    }
  }

  void _openPushItem(int itemId) {
    if (itemId <= 0) return;
    if (_pushOpenItems.hasListener) {
      _pushOpenItems.add(itemId);
    } else {
      // 冷启动：通知点击早于根导航订阅，排队等 main.dart 取
      _queuedPushItemId = itemId;
    }
  }

  @override
  void dispose() {
    _disposed = true;
    final socket = _pushSocket;
    _pushSocket = null;
    unawaited(socket?.stop() ?? Future<void>.value());
    unawaited(_pushHost.stop());
    final api = _api;
    if (api is HttpRadarApi) api.close();
    unawaited(_pushOpenItems.close());
    unawaited(_pushNotices.close());
    unawaited(_pushItemStateChanges.close());
    unawaited(_pushNewItems.close());
    unawaited(_sessionNotices.close());
    unawaited(_catchUpSummaries.close());
    super.dispose();
  }

  /// 来源筛选的下拉数据，成功一次就缓存。
  Future<void> loadSources({bool force = false}) async {
    if (_sources != null && !force) return;
    try {
      final list = await _api.sources();
      _sources = list.where((source) => source.items > 0).toList()
        ..sort((a, b) => b.items.compareTo(a.items));
      _sourcesError = null;
    } on ApiFailure catch (error) {
      _sources = null;
      _sourcesError = error.message;
    } catch (error) {
      _sources = null;
      _sourcesError = '$error';
    }
    notifyListeners();
  }

  /// 条目是否已读：登录用户看服务端，游客看本地。
  bool isRead(RadarItem item) => isLoggedIn ? item.read : _guestReadIds.contains(item.id);

  /// 标记已读/未读。返回服务端状态；游客只落本地，返回 null。
  Future<ItemState?> setRead(RadarItem item, bool read) async {
    if (!isLoggedIn) {
      await _writeGuestRead(item.id, read);
      if (read) await _cancelPush(item.id);
      return null;
    }
    final state = await _api.patchState(item.id, read: read);
    if (read) await _cancelPush(item.id);
    return state;
  }

  /// 读后清掉本机通知；失败不影响已读主流程。
  Future<void> _cancelPush(int id) async {
    try {
      await _pushHost.cancel(id);
    } on Object {
      // 通知宿主不可用：忽略
    }
  }

  void _handleNotificationAction(int id, String action) {
    if (id <= 0 || !isLoggedIn) return;
    if (action != 'star' && action != 'hide') return;
    // 先落持久化队列再统一走串行 drain：网络失败时动作留在队列里下次重试
    unawaited(() async {
      await _pushHost.enqueuePendingNotificationAction(id, action);
      await drainPendingNotificationActions();
    }());
  }

  /// 执行一条通知快捷动作：返回 true 表示远端 API 成功（调用方据此 ack 出队）。
  Future<bool> _executeNotificationAction(int id, String action) async {
    if (id <= 0 || !isLoggedIn) return false;
    try {
      final item = await _api.item(id);
      switch (action) {
        case 'star':
          await setStarred(item, true);
        case 'hide':
          await setHidden(item, true);
      }
      await _cancelPush(id);
      if (!_disposed && !_pushItemStateChanges.isClosed) {
        final event = PushItemStateChanged(itemId: id, action: action);
        if (_pushItemStateChanges.hasListener) {
          _pushItemStateChanges.add(event);
        } else {
          // 冷启动：动作早于列表订阅，排队等 FeedPage 订阅后取空
          _queuedPushItemActions.add(event);
        }
      }
      return true;
    } catch (error) {
      // 网络失败 / 条目不存在 / 401：不吞掉队列项（由 drain 记失败次数），也不清通知。
      // HttpRadarApi 的 401 已由 onUnauthorized 触发收敛；测试用 Fake 抛 401 时也在这里兜底。
      if (error is ApiFailure && error.status == 401) {
        unawaited(handleSessionUnauthorized());
      }
      return false;
    }
  }

  Future<ItemState?> setStarred(RadarItem item, bool starred) async {
    _requireLogin('收藏');
    return _api.patchState(item.id, starred: starred);
  }

  Future<ItemState?> setHidden(RadarItem item, bool hidden) async {
    _requireLogin('关闭条目');
    return _api.patchState(item.id, hidden: hidden);
  }

  void _requireLogin(String action) {
    if (isLoggedIn) return;
    throw ApiFailure('$action需要登录后才能同步到账号', needLogin: true);
  }

  Future<void> _writeGuestRead(int id, bool read) async {
    final next = {..._guestReadIds};
    if (read) {
      next.add(id);
    } else {
      next.remove(id);
    }
    if (next.length == _guestReadIds.length && next.containsAll(_guestReadIds)) return;
    _guestReadIds = next;
    await prefs.writeGuestReadIds(siteKey, next);
    notifyListeners();
  }
}

/// 让页面拿到 [AppState]，并在它变化时重建。
class AppScope extends InheritedNotifier<AppState> {
  const AppScope({super.key, required AppState state, required super.child}) : super(notifier: state);

  static AppState of(BuildContext context) {
    final scope = context.dependOnInheritedWidgetOfExactType<AppScope>();
    assert(scope != null, 'AppScope 不在祖先上：页面必须在 RadarApp 之内使用');
    return scope!.notifier!;
  }

  /// 只想拿对象、不想跟着重建时用（比如按钮回调里）。
  static AppState read(BuildContext context) {
    final scope = context.getInheritedWidgetOfExactType<AppScope>();
    assert(scope != null, 'AppScope 不在祖先上：页面必须在 RadarApp 之内使用');
    return scope!.notifier!;
  }
}
