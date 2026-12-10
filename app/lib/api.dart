import 'dart:async';
import 'dart:convert';
import 'dart:io';

import 'app_config.dart';
import 'models.dart';

/// 接口失败。
///
/// [message] 是给用户直接看的原文，不加「请稍后重试」这类兜底话术，
/// 免得排查时看不出到底是连不上、404 还是响应不是 JSON。
class ApiFailure implements Exception {
  const ApiFailure(this.message);

  final String message;

  @override
  String toString() => message;
}

/// 拉 `GET /api/items?limit=<limit>`。任何失败都抛 [ApiFailure]，不吞异常。
Future<List<RadarItem>> fetchItems(String baseUrl, {int limit = 20}) async {
  final base = AppConfig.normalize(baseUrl);
  final uri = Uri.parse('$base/api/items?limit=$limit');
  final client = HttpClient()..connectionTimeout = const Duration(seconds: 10);

  try {
    final request = await client.getUrl(uri);
    request.headers.set(HttpHeaders.acceptHeader, 'application/json');
    final response = await request.close().timeout(const Duration(seconds: 15));
    final body = await response.transform(utf8.decoder).join();

    if (response.statusCode != HttpStatus.ok) {
      throw ApiFailure(
        'HTTP ${response.statusCode} ${response.reasonPhrase}\n$uri\n\n'
        '${_snippet(body)}',
      );
    }

    final Object? decoded = jsonDecode(body);
    if (decoded is! Map<String, dynamic>) {
      throw ApiFailure('响应不是 JSON 对象\n$uri\n\n${_snippet(body)}');
    }
    final Object? items = decoded['items'];
    if (items is! List) {
      throw ApiFailure('响应里没有 items 数组\n$uri\n\n${_snippet(body)}');
    }

    return items
        .whereType<Map<String, dynamic>>()
        .map(RadarItem.fromJson)
        .toList(growable: false);
  } on ApiFailure {
    rethrow;
  } on SocketException catch (error) {
    final reason = error.osError == null
        ? error.message
        : '${error.message}（${error.osError!.message}）';
    throw ApiFailure('连不上 $uri\n$reason');
  } on TimeoutException {
    throw ApiFailure('请求超时：$uri');
  } on HandshakeException catch (error) {
    throw ApiFailure('TLS 握手失败：$uri\n$error');
  } on FormatException catch (error) {
    throw ApiFailure('响应不是合法 JSON：$uri\n${error.message}');
  } finally {
    client.close(force: true);
  }
}

/// 错误态里贴一小段原始响应体，够定位又不至于刷屏。
String _snippet(String body) {
  final text = body.trim();
  if (text.isEmpty) return '(响应体为空)';
  return text.length <= 300 ? text : '${text.substring(0, 300)}…';
}
