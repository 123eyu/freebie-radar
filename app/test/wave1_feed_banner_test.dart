import 'dart:async';

import 'package:flutter_test/flutter_test.dart';
import 'package:radar/api.dart';
import 'package:radar/app_state.dart';
import 'package:radar/main.dart';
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

void main() {
  testWidgets('Feed 顶部展示一次性汇总横幅并支持关闭', (tester) async {
    final prefs = LocalPrefs(MemoryKeyValueStore());
    await prefs.writeLastSeenPushItemId(100);
    await prefs.writePushAlertsEnabled(true);
    final items = [for (var id = 125; id >= 90; id -= 1) fakeItem(id: id, title: '福利 $id')];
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

    await tester.pumpWidget(RadarApp(state: state));
    await tester.pumpAndSettle();

    expect(find.text('离线期间还有 24 条新福利，已为你刷新列表'), findsOneWidget);
    await tester.tap(find.byTooltip('关闭提示'));
    await tester.pumpAndSettle();
    expect(find.text('离线期间还有 24 条新福利，已为你刷新列表'), findsNothing);
    expect(tester.takeException(), isNull);
  });
}
