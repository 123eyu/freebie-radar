import 'package:flutter_test/flutter_test.dart';
import 'package:material_ui/material_ui.dart';
import 'package:radar/api.dart';
import 'package:radar/app_state.dart';
import 'package:radar/main.dart';
import 'package:radar/models.dart';
import 'package:radar/pages/curated_page.dart';
import 'package:radar/storage.dart';
import 'package:radar/theme.dart';
import 'package:radar/widgets/app_choice_chip.dart';
import 'package:radar/widgets/item_tile.dart';

import 'support/fake_api.dart';

Future<AppState> _state(FakeRadarApi api) async {
  final state = AppState(
    prefs: LocalPrefs(MemoryKeyValueStore()),
    baseUrl: 'http://radar.test',
    apiFactory: (_, _) => api,
    sessionFactory: (_) => MemorySessionCookieStore(),
  );
  await state.start();
  addTearDown(state.dispose);
  return state;
}

HotTopItem _hot(int id, String title) =>
    HotTopItem(id: id, title: title, sourceId: 'linuxdo', url: 'https://example.com/$id', score: 92);

void main() {
  testWidgets('390×844 精选首屏至少完整看到前 2 条 ItemTile，热词点击跳雷达并带 search', (tester) async {
    tester.view.physicalSize = const Size(390, 844);
    tester.view.devicePixelRatio = 1;
    addTearDown(tester.view.reset);

    final api = FakeRadarApi(items: [fakeItem(id: 1, title: '雷达原条目')])
      ..hotReport = const HotReport(
        windowHours: 24,
        scope: 'all',
        scanned: 120,
        rawScanned: 360,
        words: [HotWord(word: '艾尔登', count: 9), HotWord(word: '阿里云', count: 6)],
        top: [],
      );
    api.hotReport = HotReport(
      windowHours: 24,
      scope: 'all',
      scanned: 120,
      rawScanned: 360,
      words: const [HotWord(word: '艾尔登', count: 9), HotWord(word: '阿里云', count: 6)],
      top: [_hot(11, '精选第一条福利'), _hot(12, '精选第二条福利'), _hot(13, '精选第三条福利')],
    );
    final state = await _state(api);
    await tester.pumpWidget(RadarApp(state: state));
    await tester.pumpAndSettle();

    await tester.tap(find.text('精选').last);
    await tester.pumpAndSettle();

    final tiles = find.byType(ItemTile);
    expect(tiles, findsWidgets);
    expect(tester.getBottomLeft(tiles.at(0)).dy, lessThanOrEqualTo(844));
    expect(tester.getBottomLeft(tiles.at(1)).dy, lessThanOrEqualTo(844));

    await tester.tap(find.widgetWithText(AppChoiceChip, '艾尔登'));
    await tester.pumpAndSettle();

    // 切回底栏第 0 个雷达 Tab，搜索框已填热词并触发查询。
    final searchField = tester.widget<TextField>(find.byType(TextField).first);
    expect(searchField.controller!.text, '艾尔登');
    expect(api.itemQueries.last.search, '艾尔登');
    expect(find.widgetWithText(AppChoiceChip, '艾尔登'), findsNothing, reason: '应已切离精选 Tab');
  });

  testWidgets('ProfilePage onOpenPreset「我的收藏」跳转不回归', (tester) async {
    final api = FakeRadarApi(items: [fakeItem(id: 1)])..loggedIn = true;
    final state = await _state(api);
    await tester.pumpWidget(RadarApp(state: state));
    await tester.pumpAndSettle();

    await tester.tap(find.text('我的'));
    await tester.pumpAndSettle();
    await tester.tap(find.text('我的收藏'));
    await tester.pumpAndSettle();

    expect(api.itemQueries.last.preset, 'starred');
  });

  testWidgets('日报正文默认折叠可展开；详情返回的收藏/关闭回写同步到日报条目', (tester) async {
    const longText = '这是日报里很长的一段总结正文，默认不应该直接铺在条目列表上面占地方。';
    final item1 = fakeItem(id: 21, title: '日报第一条条目');
    final item2 = fakeItem(id: 22, title: '日报第二条条目');
    final api = FakeRadarApi(items: [item1, item2])
      ..loggedIn = true
      ..digestDetails['2026-12-11'] = DigestDetail(
        date: '2026-12-11',
        text: longText,
        count: 2,
        items: [item1, item2],
      );
    final summary = DigestSummary(date: '2026-12-11', kind: 'daily', count: 2);
    final state = await _state(api);

    await tester.pumpWidget(
      AppScope(
        state: state,
        child: MaterialApp(theme: buildTheme(Brightness.light), home: DigestDetailPage(summary: summary)),
      ),
    );
    await tester.pumpAndSettle();

    expect(find.text(longText), findsNothing, reason: '正文默认折叠');
    await tester.tap(find.text('查看今日日报正文'));
    await tester.pumpAndSettle();
    expect(find.text(longText), findsOneWidget);

    // 收藏第一条后返回：星标同步为 true。
    await tester.tap(find.text('日报第一条条目'));
    await tester.pumpAndSettle();
    await tester.tap(find.text('收藏'));
    await tester.pumpAndSettle();
    await tester.pageBack();
    await tester.pumpAndSettle();
    final firstTile = tester.widget<ItemTile>(find.byKey(const ValueKey('digest-item-21')));
    expect(firstTile.item.starred, isTrue);

    // 关闭第一条后返回：该项从本地日报列表移除。
    await tester.tap(find.text('日报第一条条目'));
    await tester.pumpAndSettle();
    await tester.tap(find.text('关闭'));
    await tester.pumpAndSettle();
    expect(find.text('日报第一条条目'), findsNothing);
    expect(find.text('日报第二条条目'), findsOneWidget);
  });
}
