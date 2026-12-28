import 'dart:async';
import 'dart:convert';
import 'dart:io';

import 'package:flutter_test/flutter_test.dart';
import 'package:radar/api.dart';
import 'package:radar/app_state.dart';
import 'package:radar/feed_query.dart';
import 'package:radar/models.dart';
import 'package:radar/push_notifications.dart';
import 'package:radar/push_socket.dart';
import 'package:radar/storage.dart';

import 'support/fake_api.dart';

class _MemPushSocket implements PushSocket {
  final StreamController<String> _frames = StreamController<String>.broadcast();
  final Completer<void> _closed = Completer<void>();

  @override
  Stream<String> get frames => _frames.stream;
  @override
  Future<void> get closed => _closed.future;
  @override
  void send(String data) {}
  @override
  Future<void> close() async {
    if (!_closed.isCompleted) _closed.complete();
    if (!_frames.isClosed) await _frames.close();
  }
}

Future<void> waitUntil(bool Function() predicate, {Duration timeout = const Duration(seconds: 3)}) async {
  final start = DateTime.now();
  while (!predicate()) {
    if (DateTime.now().difference(start) > timeout) throw StateError('等待条件超时');
    await Future<void>.delayed(const Duration(milliseconds: 5));
  }
}

void main() {
  group('Wave 1 · 401 会话失效全局收敛', () {
    late HttpServer server;
    late String baseUrl;
    Map<String, dynamic>? currentUser;
    int bootstrapCount = 0;
    var alwaysFailMe = false;

    setUp(() async {
      currentUser = null;
      bootstrapCount = 0;
      alwaysFailMe = false;
      server = await HttpServer.bind(InternetAddress.loopbackIPv4, 0);
      baseUrl = 'http://127.0.0.1:${server.port}';
      server.listen((request) async {
        final path = request.uri.path;
        request.response.headers.contentType = ContentType.json;
        Future<void> send(int status, Object body, [String? setCookie]) async {
          request.response.statusCode = status;
          if (setCookie != null) request.response.headers.add(HttpHeaders.setCookieHeader, setCookie);
          request.response.write(jsonEncode(body));
          await request.response.close();
        }

        if (path == '/api/site/bootstrap') {
          bootstrapCount += 1;
          return send(200, {'siteMode': 'selfhost', 'loginEnabled': true, 'user': currentUser});
        }
        if (path == '/api/taxonomy') {
          return send(200, fakeTaxonomyJson());
        }
        if (path == '/api/auth/password/login') {
          final body = await utf8.decoder.bind(request).join();
          if (body.contains('"wrong"')) {
            return send(401, {'error': '用户名或密码错误', 'needLogin': true});
          }
          currentUser = {'id': 1, 'username': 'lan'};
          return send(200, {'ok': true, 'user': currentUser}, 'radar_session=sid-1; Path=/');
        }
        if (path == '/api/auth/app/exchange') {
          return send(401, {'error': '登录凭证已过期', 'needLogin': true});
        }
        if (path == '/api/me/push') {
          // 已登录用户访问时返回 401 并让服务端身份失效（模拟会话被服务端吊销）
          if (alwaysFailMe || currentUser != null) {
            currentUser = null;
            return send(401, {'error': '会话已过期', 'needLogin': true});
          }
          return send(401, {'error': '需要登录', 'needLogin': true});
        }
        return send(404, {'error': 'no route'});
      });
    });

    tearDown(() async {
      await server.close(force: true);
    });

    Future<Object?> captureError(Future<Object?> future) async {
      try {
        return await future;
      } on Object catch (error) {
        return error;
      }
    }

    test('已登录业务接口并发 3 个 401：清 session、停推送、只重载一次 bootstrap、只提示一次', () async {
      final session = MemorySessionCookieStore();
      final host = NoopPushNotificationHost();
      final notices = <String>[];
      PushSocketClient? socketClient;
      final state = AppState(
        prefs: LocalPrefs(MemoryKeyValueStore()),
        baseUrl: baseUrl,
        sessionFactory: (_) => session,
        pushHost: host,
        pushSocketFactory: ({required String baseUrl, required SessionCookieStore session, required void Function(PushItem item) onItem}) {
          final client = PushSocketClient(
            baseUrl: baseUrl,
            session: session,
            onItem: onItem,
            opener: (_, _) async => _MemPushSocket(),
            backoff: (_) => const Duration(milliseconds: 20),
          );
          socketClient = client;
          return client;
        },
      );
      final sub = state.sessionNotices.listen(notices.add);
      addTearDown(() async {
        await sub.cancel();
        state.dispose();
      });

      await state.start();
      await state.login('lan', 'secret');
      await state.setPushAlertsEnabled(true);
      expect(state.isLoggedIn, isTrue);
      expect(await session.read(), isNotNull);
      expect(host.running, isTrue);
      expect(socketClient!.isRunning, isTrue);
      final bootstrapBefore401 = bootstrapCount;

      // 并发 3 个业务请求同时收到 401
      final results = await Future.wait([
        for (var i = 0; i < 3; i += 1) captureError(state.api.getMyPush()),
      ]);
      expect(results.every((e) => e is ApiFailure && e.status == 401), isTrue);
      await state.handleSessionUnauthorized();
      await Future<void>.delayed(const Duration(milliseconds: 50));

      expect(await session.read(), isNull, reason: '本地会话凭据已清');
      expect(state.isLoggedIn, isFalse, reason: 'bootstrap 已按游客身份重载');
      expect(state.loading, isFalse, reason: '收敛不打 _loading 旗标，不跳整屏启动页/红屏');
      expect(host.running, isFalse, reason: '推送前台服务已停');
      expect(socketClient!.isRunning, isFalse, reason: '推送 socket 已停且不再重连');
      expect(state.sessionExpiredNoticeCount, 1);
      expect(notices, ['登录已过期，请重新登录']);
      expect(bootstrapCount - bootstrapBefore401, 1, reason: '并发 401 只重载一次 bootstrap');

      // 收敛完成后游客再撞 401：不再触发「登录已过期」提示，也不再循环重载 bootstrap
      expect(await captureError(state.api.getMyPush()), isA<ApiFailure>());

      await Future<void>.delayed(const Duration(milliseconds: 80));
      expect(notices, hasLength(1));
      expect(state.sessionExpiredNoticeCount, 1);
    });

    test('未登录游客收到 401：不提示过期、不清 bootstrap、不循环重载', () async {
      final session = MemorySessionCookieStore();
      final host = NoopPushNotificationHost();
      final state = AppState(
        prefs: LocalPrefs(MemoryKeyValueStore()),
        baseUrl: baseUrl,
        sessionFactory: (_) => session,
        pushHost: host,
      );
      addTearDown(state.dispose);
      await state.start();
      final before = bootstrapCount;

      await expectLater(state.api.getMyPush(), throwsA(isA<ApiFailure>()));
      await state.handleSessionUnauthorized(path: '/api/me/push');
      await Future<void>.delayed(const Duration(milliseconds: 50));

      expect(state.sessionExpiredNoticeCount, 0);
      expect(bootstrapCount, before, reason: '游客 401 不重载 bootstrap');
      expect(state.bootstrap, isNotNull);
      expect(state.isLoggedIn, isFalse);
    });

    test('登录接口与第三方兑换接口返回 401：只作为表单错误，不触发全局会话收敛', () async {
      final session = MemorySessionCookieStore();
      final host = NoopPushNotificationHost();
      final notices = <String>[];
      final state = AppState(
        prefs: LocalPrefs(MemoryKeyValueStore()),
        baseUrl: baseUrl,
        sessionFactory: (_) => session,
        pushHost: host,
      );
      final sub = state.sessionNotices.listen(notices.add);
      addTearDown(() async {
        await sub.cancel();
        state.dispose();
      });
      await state.start();
      await state.login('lan', 'secret');
      expect(state.isLoggedIn, isTrue);

      await expectLater(state.api.login('lan', 'wrong'), throwsA(isA<ApiFailure>()));
      await expectLater(
        state.api.completeThirdPartyLogin('expired-code', 'v'),
        throwsA(isA<ApiFailure>()),
      );
      await state.handleSessionUnauthorized(path: '/api/auth/password/login');
      await state.handleSessionUnauthorized(path: '/api/auth/app/exchange');
      await Future<void>.delayed(const Duration(milliseconds: 50));

      expect(state.sessionExpiredNoticeCount, 0);
      expect(notices, isEmpty);
      expect(state.isLoggedIn, isTrue, reason: '输错密码 401 不能把当前已登录会话清掉');
      expect(await session.read(), 'sid-1');
    });

    test('持有会话凭据但 bootstrap 未恢复时收到 401 同样收敛（清理会话凭据）', () async {
      final session = MemorySessionCookieStore('stale-session');
      currentUser = null; // 服务端会话已失效，但本地还存着旧 Cookie
      final state = AppState(
        prefs: LocalPrefs(MemoryKeyValueStore()),
        baseUrl: baseUrl,
        sessionFactory: (_) => session,
        pushHost: NoopPushNotificationHost(),
      );
      addTearDown(state.dispose);
      await state.start();
      expect(state.isLoggedIn, isFalse);

      await state.handleSessionUnauthorized();
      expect(await session.read(), isNull);
      expect(state.sessionExpiredNoticeCount, 1);
    });
  });

  group('Wave 1 · WebSocket 握手超时与 401/403 拒绝', () {
    test('永不 complete 的握手在超时后触发退避重试，不永久卡在 _connecting', () async {
      var calls = 0;
      final client = PushSocketClient(
        baseUrl: 'https://radar.test',
        session: MemorySessionCookieStore('sid'),
        onItem: (_) {},
        handshakeTimeout: const Duration(milliseconds: 60),
        backoff: (_) => const Duration(milliseconds: 20),
        opener: (_, _) {
          calls += 1;
          return Completer<PushSocket>().future; // 永不完成
        },
      );
      addTearDown(client.stop);
      await client.start();
      await waitUntil(() => calls >= 3, timeout: const Duration(seconds: 2));
      expect(client.retryAttempt, greaterThanOrEqualTo(1), reason: '超时后进入退避节奏而不是卡死');

      // stop 后不再重连
      await client.stop();
      final atStop = calls;
      await Future<void>.delayed(const Duration(milliseconds: 180));
      expect(calls, atStop, reason: 'stop() 之后不再发起握手');
      expect(client.isRunning, isFalse);
    });

    test('握手挂起期间调用 stop()：超时到期后也不重连', () async {
      var calls = 0;
      final client = PushSocketClient(
        baseUrl: 'https://radar.test',
        session: MemorySessionCookieStore('sid'),
        onItem: (_) {},
        handshakeTimeout: const Duration(milliseconds: 80),
        backoff: (_) => const Duration(milliseconds: 20),
        opener: (_, _) {
          calls += 1;
          return Completer<PushSocket>().future;
        },
      );
      final started = client.start();
      await Future<void>.delayed(const Duration(milliseconds: 20));
      await client.stop();
      await started;
      await Future<void>.delayed(const Duration(milliseconds: 200));
      expect(calls, 1);
      expect(client.isRunning, isFalse);
    });

    test('WS 握手 401/403：停止退避重连并回调 onAuthRejected（AppState 据此收敛）', () async {
      var calls = 0;
      var rejected = 0;
      final client = PushSocketClient(
        baseUrl: 'https://radar.test',
        session: MemorySessionCookieStore('sid'),
        onItem: (_) {},
        backoff: (_) => const Duration(milliseconds: 10),
        opener: (_, _) async {
          calls += 1;
          throw const WebSocketException('Connection to ws://radar.test/api/push/ws was not upgraded to websocket, HTTP status code: 401');
        },
      );
      client.onAuthRejected = () => rejected += 1;
      await client.start();
      await Future<void>.delayed(const Duration(milliseconds: 80));

      expect(calls, 1, reason: '401 不能无限退避重连');
      expect(client.isRunning, isFalse);
      expect(rejected, 1);
      await client.stop();

      expect(isWebSocketAuthError('HttpException: handshake failed, status code: 403'), isTrue);
      expect(isWebSocketAuthError('SocketException: Connection refused'), isFalse);
    });
  });

  group('Wave 1 · 通知快捷动作队列重试与毒丸保护', () {
    test('第一次 star 网络失败动作仍在队列，第二次成功才出队且不重复执行', () async {
      final api = FakeRadarApi(items: [fakeItem(id: 11)])..loggedIn = true;
      final host = NoopPushNotificationHost()
        ..pendingActions.add(const PendingNotificationAction(itemId: 11, action: 'star'));
      api.patchError = 'HTTP 500\n/api/me/items/11\nboom';

      final state = AppState(
        prefs: LocalPrefs(MemoryKeyValueStore()),
        baseUrl: 'http://radar.test',
        apiFactory: (_, _) => api,
        sessionFactory: (_) => MemorySessionCookieStore('sid'),
        pushHost: host,
      );
      addTearDown(state.dispose);
      await state.start();
      await state.drainPendingNotificationActions();

      expect(host.pendingActions, hasLength(1), reason: '失败后仍留在队列');
      expect(host.pendingActions.single.failures, 1);
      expect(host.cancelledIds, isEmpty, reason: '失败不清通知');
      expect(api.patches, hasLength(1));

      api.patchError = null;
      await state.drainPendingNotificationActions();
      expect(host.pendingActions, isEmpty, reason: '成功后 ack 出队');
      expect(host.cancelledIds, [11]);
      expect(api.patches, hasLength(2), reason: '总共 1 次失败 + 1 次成功，无重复乱序执行');
    });

    test('连续失败达到 5 次按毒丸丢弃且不再重试；存活期点击失败也落队列', () async {
      final api = FakeRadarApi(items: [fakeItem(id: 22)])..loggedIn = true;
      final host = NoopPushNotificationHost();
      final state = AppState(
        prefs: LocalPrefs(MemoryKeyValueStore()),
        baseUrl: 'http://radar.test',
        apiFactory: (_, _) => api,
        sessionFactory: (_) => MemorySessionCookieStore('sid'),
        pushHost: host,
      );
      addTearDown(state.dispose);
      await state.start();

      // 模拟 App 存活时点击通知上的 star：入持久化队列后执行失败 → 仍在队列
      api.patchError = 'HTTP 500 network';
      host.triggerNotificationAction(22, 'star');
      await waitUntil(() => host.pendingActions.isNotEmpty);
      await state.drainPendingNotificationActions();
      expect(host.pendingActions, hasLength(1));
      expect(host.pendingActions.single.failures, 1);

      // 继续失败到第 5 次被丢弃
      for (var i = 0; i < 4; i += 1) {
        await state.drainPendingNotificationActions();
      }
      expect(host.pendingActions, isEmpty, reason: '5 次失败毒丸丢弃');
      expect(host.cancelledIds, isEmpty);
      final patchCountAtDrop = api.patches.length;
      await state.drainPendingNotificationActions();
      expect(api.patches, hasLength(patchCountAtDrop), reason: '丢弃后不再产生重试');
    });
  });

  group('Wave 1 · 启动补漏分页与汇总提示', () {
    Future<(AppState, NoopPushNotificationHost, List<String>)> runCatchUp(
      List<RadarItem> items, {
      required int lastSeen,
      bool enabled = true,
    }) async {
      final prefs = LocalPrefs(MemoryKeyValueStore());
      await prefs.writeLastSeenPushItemId(lastSeen);
      if (enabled) await prefs.writePushAlertsEnabled(true);
      final host = NoopPushNotificationHost();
      final api = FakeRadarApi(items: items)..loggedIn = true;
      final state = AppState(
        prefs: prefs,
        baseUrl: 'http://radar.test',
        apiFactory: (_, _) => api,
        sessionFactory: (_) => MemorySessionCookieStore('sid'),
        pushHost: host,
        pushSocketFactory: ({required String baseUrl, required SessionCookieStore session, required void Function(PushItem item) onItem}) =>
            PushSocketClient(baseUrl: baseUrl, session: session, onItem: onItem, opener: (_, _) async => _MemPushSocket()),
      );
      addTearDown(state.dispose);
      await state.start();
      await waitUntil(() => host.notifications.isNotEmpty || api.itemQueries.isNotEmpty);
      await Future<void>.delayed(const Duration(milliseconds: 30));
      return (state, host, <String>[]);
    }

    test('跨两页共 25 条漏掉：分页拉取 >=2 次、missed 计全 25、文案准确且给出 Feed 汇总横幅', () async {
      final items = [for (var id = 125; id >= 90; id -= 1) fakeItem(id: id, title: '福利 $id')];
      final (state, host, _) = await runCatchUp(items, lastSeen: 100);

      final catchUpQueries = apiQueriesOfCatchUp(state);
      expect(catchUpQueries.map((q) => q.offset).toList(), [0, 20], reason: '第一页全是新条目，拉第二页遇到已见 id 才停');
      expect(host.notifications, hasLength(1));
      expect(host.notifications.single.title, '错过 25 条更新');
      expect(host.notifications.single.itemId, 125, reason: '通知点开最新一条');
      expect(state.catchUpBanner, '离线期间还有 24 条新福利，已为你刷新列表');
      expect(await state.prefs.readLastSeenPushItemId(), 125);
      expect(catchUpQueries, isNotEmpty);
    });

    test('超过 100 条未读在上限 100 处停止分页（5 页）', () async {
      final items = [for (var id = 250; id >= 1; id -= 1) fakeItem(id: id)];
      final (state, host, _) = await runCatchUp(items, lastSeen: 1);

      final catchUpQueries = apiQueriesOfCatchUp(state);
      expect(catchUpQueries, hasLength(5));
      expect(catchUpQueries.last.offset, 80);
      expect(host.notifications.single.title, '错过 100 条更新');
      expect(state.catchUpBanner, '离线期间还有 99 条新福利，已为你刷新列表');
    });

    test('missed == 1 保持原单条行为：无横幅、一条拉完即停', () async {
      final items = [fakeItem(id: 101, title: '唯一新福利'), fakeItem(id: 100), fakeItem(id: 99)];
      final (state, host, _) = await runCatchUp(items, lastSeen: 100);

      expect(apiQueriesOfCatchUp(state), hasLength(1));
      expect(host.notifications.single.title, '错过 1 条更新');
      expect(host.notifications.single.itemId, 101);
      expect(host.notifications.single.body, '唯一新福利');
      expect(state.catchUpBanner, isNull);
    });

  });
}

List<FeedQuery> apiQueriesOfCatchUp(AppState state) {
  final api = state.api as FakeRadarApi;
  return api.itemQueries.where((q) => q.preset == 'all' && q.limit == 20).toList();
}
