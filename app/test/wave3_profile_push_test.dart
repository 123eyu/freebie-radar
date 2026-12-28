import 'dart:async';

import 'package:flutter_test/flutter_test.dart';
import 'package:material_ui/material_ui.dart';
import 'package:radar/api.dart';
import 'package:radar/app_state.dart';
import 'package:radar/models.dart';
import 'package:radar/pages/profile_page.dart';
import 'package:radar/push_notifications.dart';
import 'package:radar/push_socket.dart';
import 'package:radar/storage.dart';

import 'support/fake_api.dart';

class _FailingSwitchApi extends FakeRadarApi {
  String? failOnKey;

  @override
  Future<MyPushConfig> patchMyPush(Map<String, dynamic> patch) async {
    if (failOnKey != null && patch.containsKey(failOnKey)) {
      throw const ApiFailure('模拟开启失败', status: 500);
    }
    return super.patchMyPush(patch);
  }
}

class _TestPushSocket implements PushSocket {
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

void main() {
  Future<(AppState, NoopPushNotificationHost, Future<void> Function())> pumpProfile(
    WidgetTester tester,
    FakeRadarApi api,
  ) async {
    tester.view.physicalSize = const Size(420, 1600);
    tester.view.devicePixelRatio = 1.0;
    addTearDown(tester.view.reset);

    final host = NoopPushNotificationHost();
    final state = AppState(
      prefs: LocalPrefs(MemoryKeyValueStore()),
      baseUrl: 'http://radar.test',
      apiFactory: (_, _) => api,
      sessionFactory: (_) => MemorySessionCookieStore('session-1'),
      pushHost: host,
      // 测试不连真实 ws://radar.test：用内存假 socket，避免真实握手超时计时器在 CI 上残留
      pushSocketFactory: ({
        required String baseUrl,
        required SessionCookieStore session,
        required void Function(PushItem item) onItem,
      }) =>
          PushSocketClient(
        baseUrl: baseUrl,
        session: session,
        onItem: onItem,
        opener: (uri, headers) async => _TestPushSocket(),
        backoff: (_) => const Duration(milliseconds: 20),
      ),
    );
    var closed = false;
    Future<void> closeState() async {
      if (closed) return;
      closed = true;
      state.dispose();
    }
    addTearDown(closeState);
    await state.start();
    await tester.pumpWidget(
      AppScope(
        state: state,
        child: const MaterialApp(home: Scaffold(body: ProfilePage())),
      ),
    );
    await tester.pumpAndSettle();
    return (state, host, closeState);
  }

  testWidgets('我的页 Telegram 用户开启 App 推送：弹确认，确认后走 关→切→开 并置真本地开关', (tester) async {
    final api = FakeRadarApi()
      ..loggedIn = true
      ..pushSettings = const MyPushSettings(
        kinds: ['freebie'],
        obtainModes: [],
        categories: [],
        instantScore: 70,
        batchScore: 60,
        deliverVia: 'telegram',
        enabled: true,
      );
    final (state, host, closeState) = await pumpProfile(tester, api);

    expect(tester.widget<Switch>(find.byType(Switch)).value, isFalse);
    await tester.tap(find.byType(Switch));
    await tester.pumpAndSettle();

    expect(find.text('开启 App 推送？'), findsOneWidget);
    expect(find.textContaining('Telegram 将不再接收同一份个人推送'), findsOneWidget);
    expect(api.pushPatches, isEmpty);

    await tester.tap(find.text('确定开启'));
    await tester.pumpAndSettle();
    // 等真实异步 setPushAlertsEnabled 完成。
    await tester.runAsync(() => Future<void>.delayed(const Duration(milliseconds: 30)));
    await tester.pumpAndSettle();

    expect(api.pushPatches.length, 3);
    expect(api.pushPatches[0], {'enabled': false});
    expect(api.pushPatches[1], {'deliverVia': 'app'});
    expect(api.pushPatches[2]['enabled'], true);
    expect(api.pushSettings.deliverVia, 'app');
    expect(api.pushSettings.enabled, isTrue);
    expect(state.pushAlertsEnabled, isTrue);
    expect(host.running, isTrue);
    expect(tester.widget<Switch>(find.byType(Switch)).value, isTrue);

    // 原生服务停止回调同步把「我的」页 Switch 打回 false。
    host.emitServiceState(false);
    await tester.pumpAndSettle();
    expect(state.pushAlertsEnabled, isFalse);
    expect(tester.widget<Switch>(find.byType(Switch)).value, isFalse);
    await tester.runAsync(() async {
      await closeState();
      await Future<void>.delayed(const Duration(milliseconds: 50));
    });
  });

  testWidgets('我的页取消确认：一个 PATCH 都不发，开关保持关闭', (tester) async {
    final api = FakeRadarApi()
      ..loggedIn = true
      ..pushSettings = const MyPushSettings(
        kinds: ['freebie'],
        obtainModes: [],
        categories: [],
        instantScore: 70,
        batchScore: 60,
        deliverVia: 'telegram',
        enabled: true,
      );
    final (state, _, closeState) = await pumpProfile(tester, api);

    await tester.tap(find.byType(Switch));
    await tester.pumpAndSettle();
    await tester.tap(find.text('取消'));
    await tester.pumpAndSettle();

    expect(api.pushPatches, isEmpty);
    expect(state.pushAlertsEnabled, isFalse);
    expect(tester.widget<Switch>(find.byType(Switch)).value, isFalse);
    await tester.runAsync(() async {
      await closeState();
      await Future<void>.delayed(const Duration(milliseconds: 50));
    });
  });

  testWidgets('我的页开启接口失败：开关回弹为 false 并提示错误，不假绿', (tester) async {
    final api = _FailingSwitchApi()
      ..loggedIn = true
      ..failOnKey = 'deliverVia'
      ..pushSettings = const MyPushSettings(
        kinds: ['freebie'],
        obtainModes: [],
        categories: [],
        instantScore: 70,
        batchScore: 60,
        deliverVia: 'telegram',
        enabled: false,
      );
    final (state, host, closeState) = await pumpProfile(tester, api);

    await tester.tap(find.byType(Switch));
    await tester.pumpAndSettle();
    await tester.tap(find.text('确定开启'));
    await tester.pumpAndSettle();
    await tester.runAsync(() => Future<void>.delayed(const Duration(milliseconds: 30)));
    await tester.pumpAndSettle();

    expect(state.pushAlertsEnabled, isFalse);
    expect(host.running, isFalse);
    expect(tester.widget<Switch>(find.byType(Switch)).value, isFalse);
    await tester.runAsync(() async {
      await closeState();
      await Future<void>.delayed(const Duration(milliseconds: 50));
    });
  });
}
