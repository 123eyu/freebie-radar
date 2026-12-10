import 'package:flutter_test/flutter_test.dart';
import 'package:material_ui/material_ui.dart';
import 'package:radar/api.dart';
import 'package:radar/models.dart';
import 'package:radar/pages/items_page.dart';

void main() {
  Widget wrap(ItemsFetcher fetcher) {
    return MaterialApp(home: ItemsPage(fetcher: fetcher));
  }

  testWidgets('接口失败时把原始错误原文显示出来，不当成空列表', (tester) async {
    await tester.pumpWidget(
      wrap(
        (_) async => throw const ApiFailure(
          'HTTP 500 Internal Server Error\n'
          'http://10.0.2.2:8788/api/items?limit=20\n\nboom',
        ),
      ),
    );
    await tester.pumpAndSettle();

    expect(find.text('加载失败'), findsOneWidget);
    expect(find.textContaining('HTTP 500'), findsOneWidget);
    // 错误态不该被空列表文案兜掉。
    expect(find.text('这一批没有条目'), findsNothing);
  });

  testWidgets('拿到数据后按标题、来源、时间渲染', (tester) async {
    final published = DateTime.now().subtract(const Duration(hours: 3));
    await tester.pumpWidget(
      wrap(
        (_) async => [
          RadarItem(
            id: 1,
            title: 'Epic 喜加一：Alan Wake 2',
            sourceId: 'epic',
            publishedAt: published,
          ),
        ],
      ),
    );
    await tester.pumpAndSettle();

    expect(find.text('Epic 喜加一：Alan Wake 2'), findsOneWidget);
    expect(find.textContaining('epic'), findsOneWidget);
    expect(find.textContaining('3 小时前'), findsOneWidget);
  });

  test('formatTime 对空时间与一周以上给确定文案', () {
    expect(formatTime(null), '时间未知');
    expect(
      formatTime(DateTime.now().subtract(const Duration(minutes: 30))),
      '30 分钟前',
    );
    expect(formatTime(DateTime(2026, 1, 2, 3, 4)), '2026-01-02');
  });
}
