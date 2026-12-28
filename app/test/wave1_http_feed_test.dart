import 'dart:async';
import 'dart:convert';
import 'dart:io';

import 'package:flutter_test/flutter_test.dart';
import 'package:radar/api.dart';
import 'package:radar/feed_controller.dart';
import 'package:radar/feed_query.dart';
import 'package:radar/models.dart';

import 'support/fake_api.dart';

/// 极简原始 HTTP 服务：按连接序号回调 handler，可直接掐断 TCP 模拟 keep-alive 断连。
Future<ServerSocket> startRawServer(Future<void> Function(Socket socket, int index) onConn) async {
  final server = await ServerSocket.bind(InternetAddress.loopbackIPv4, 0);
  var index = 0;
  server.listen((socket) {
    final current = index++;
    unawaited(onConn(socket, current));
  });
  return server;
}

Future<String> readRequestHead(Socket socket) async {
  final completer = Completer<String>();
  final buffer = StringBuffer();
  late StreamSubscription<List<int>> sub;
  sub = socket.listen((data) {
    buffer.write(utf8.decode(data, allowMalformed: true));
    if (buffer.toString().contains('\r\n\r\n')) {
      sub.cancel();
      if (!completer.isCompleted) completer.complete(buffer.toString());
    }
  });
  return completer.future;
}

void writeHttpJson(Socket socket, Object json) {
  final body = utf8.encode(jsonEncode(json));
  socket.add(utf8.encode(
    'HTTP/1.1 200 OK\r\nContent-Type: application/json\r\nContent-Length: ${body.length}\r\nConnection: close\r\n\r\n',
  ));
  socket.add(body);
  socket.close();
}

class _BadJsonApi extends FakeRadarApi {
  _BadJsonApi({super.items});
  Object? itemsThrow;
  Object? moreThrow;

  @override
  Future<ItemPage> items(FeedQuery query) async {
    if (query.offset > 0 && moreThrow != null) throw moreThrow!;
    if (query.offset == 0 && itemsThrow != null) throw itemsThrow!;
    return super.items(query);
  }
}

void main() {
  group('Wave 1 · HttpClient 复用与 GET 幂等重试', () {
    test('GET 第一次连接被掐断抛异常、第二次成功：自动重试 1 次并返回数据（恰好 2 次连接）', () async {
      var connections = 0;
      final server = await startRawServer((socket, index) async {
        await readRequestHead(socket);
        connections += 1;
        if (index == 0) {
          socket.destroy(); // 第一次直接掐 TCP，不返回任何 HTTP 响应头
          return;
        }
        writeHttpJson(socket, {
          'total': 1,
          'limit': 20,
          'offset': 0,
          'items': [
            {'id': 9, 'source_id': 's', 'title': '重试成功', 'tags': <String>[]},
          ],
        });
      });
      addTearDown(() => server.close());

      final api = HttpRadarApi(baseUrl: 'http://127.0.0.1:${server.port}', session: MemorySessionCookieStore());
      addTearDown(api.close);

      final page = await api.items(const FeedQuery(preset: 'all'));
      expect(page.items.single.id, 9);
      expect(page.items.single.title, '重试成功');
      expect(connections, 2, reason: '第一次断连重试 1 次，总共恰好 2 次');
    });

    test('GET 连续两次连接失败：最多尝试 2 次后抛 ApiFailure（不会无限重试）', () async {
      var connections = 0;
      final server = await startRawServer((socket, index) async {
        await readRequestHead(socket);
        connections += 1;
        socket.destroy();
      });
      addTearDown(() => server.close());

      final api = HttpRadarApi(baseUrl: 'http://127.0.0.1:${server.port}', session: MemorySessionCookieStore());
      addTearDown(api.close);

      await expectLater(api.items(const FeedQuery(preset: 'all')), throwsA(isA<ApiFailure>()));
      expect(connections, 2);
    });

    test('POST 抛网络异常绝不自动重试：只发起 1 次连接', () async {
      var connections = 0;
      final server = await startRawServer((socket, index) async {
        await readRequestHead(socket);
        connections += 1;
        socket.destroy();
      });
      addTearDown(() => server.close());

      final api = HttpRadarApi(baseUrl: 'http://127.0.0.1:${server.port}', session: MemorySessionCookieStore());
      addTearDown(api.close);

      await expectLater(api.login('lan', 'secret'), throwsA(isA<ApiFailure>()));
      expect(connections, 1);
    });

    test('HttpClient 复用与 clearLocalSession：清会话后不再带旧 Cookie', () async {
      final cookies = <String?>[];
      final server = await HttpServer.bind(InternetAddress.loopbackIPv4, 0);
      addTearDown(() => server.close(force: true));
      server.listen((req) async {
        cookies.add(req.headers.value(HttpHeaders.cookieHeader));
        req.response.headers.contentType = ContentType.json;
        if (req.uri.path == '/api/auth/password/login') {
          req.response.headers.add(HttpHeaders.setCookieHeader, 'radar_session=s1; Path=/');
          req.response.write(jsonEncode({'user': {'id': 1, 'username': 'lan'}}));
        } else {
          req.response.write(jsonEncode({'ok': true, 'id': 1, 'starred': true}));
        }
        await req.response.close();
      });

      final store = MemorySessionCookieStore();
      final api = HttpRadarApi(baseUrl: 'http://127.0.0.1:${server.port}', session: store);
      addTearDown(api.close);

      await api.login('lan', 'secret');
      expect(api.hasSession, isTrue);
      await api.patchState(1, starred: true);
      expect(cookies.last, 'radar_session=s1');

      await api.clearLocalSession();
      expect(api.hasSession, isFalse);
      expect(await store.read(), isNull);
      await api.patchState(1, starred: true);
      expect(cookies.last, isNull, reason: '会话清除后后续请求不携带旧 Cookie');
    });
  });

  group('Wave 1 · FeedController 解析异常兜底', () {
    test('items 抛 FormatException 坏 JSON 异常：进入 error 态而非未捕获抛出', () async {
      final api = _BadJsonApi()..itemsThrow = const FormatException('Unexpected character');
      final controller = FeedController(api: api, initialQuery: const FeedQuery(preset: 'all'));
      addTearDown(controller.dispose);

      await controller.load(); // 不向外抛未捕获异常
      expect(controller.loading, isFalse);
      expect(controller.error, isNotNull);
      expect(controller.error, contains('Unexpected character'));
      expect(controller.items, isEmpty);
    });

    test('items 抛非 ApiFailure 普通异常（TypeError/StateError）：load 与 loadMore 都兜成 error 态', () async {
      final api = _BadJsonApi(items: [for (var i = 1; i <= 30; i += 1) fakeItem(id: i)]);
      api.itemsThrow = StateError('type cast failed');
      final controller = FeedController(api: api, initialQuery: const FeedQuery(preset: 'all'));
      addTearDown(controller.dispose);

      await controller.load();
      expect(controller.loading, isFalse);
      expect(controller.error, contains('type cast failed'));

      api.itemsThrow = null;
      await controller.load();
      expect(controller.error, isNull);
      expect(controller.items, hasLength(20));

      api.moreThrow = ArgumentError('bad json page 2');
      await controller.loadMore();
      expect(controller.loadingMore, isFalse);
      expect(controller.error, contains('bad json page 2'));
    });
  });
}
