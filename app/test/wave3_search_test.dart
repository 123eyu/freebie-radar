import 'package:flutter_test/flutter_test.dart';
import 'package:material_ui/material_ui.dart';
import 'package:radar/api.dart';
import 'package:radar/app_state.dart';
import 'package:radar/pages/search_page.dart';
import 'package:radar/storage.dart';
import 'package:radar/theme.dart';
import 'package:radar/widgets/app_choice_chip.dart';
import 'package:radar/widgets/item_tile.dart';

import 'support/fake_api.dart';

Future<AppState> _pumpSearch(
  WidgetTester tester,
  FakeRadarApi api, {
  MemoryKeyValueStore? store,
}) async {
  tester.view.physicalSize = const Size(390, 844);
  tester.view.devicePixelRatio = 1;
  addTearDown(tester.view.reset);
  final state = AppState(
    prefs: LocalPrefs(store ?? MemoryKeyValueStore()),
    baseUrl: 'http://radar.test',
    apiFactory: (_, _) => api,
    sessionFactory: (_) => MemorySessionCookieStore(),
  );
  await state.start();
  addTearDown(state.dispose);
  await tester.pumpWidget(
    AppScope(
      state: state,
      child: MaterialApp(theme: buildTheme(Brightness.light), home: SearchPage(embedded: true)),
    ),
  );
  await tester.pumpAndSettle();
  return state;
}

void main() {
  test('LocalPrefs 最近搜索去重置顶、上限 10 条', () async {
    final store = MemoryKeyValueStore();
    final prefs = LocalPrefs(store);
    for (var i = 1; i <= 12; i++) {
      await prefs.writeRecentSearches(['词$i', ...await prefs.readRecentSearches()]);
    }
    await prefs.writeRecentSearches(['词5', ...await prefs.readRecentSearches()]);
    final list = await prefs.readRecentSearches();
    expect(list, hasLength(10));
    expect(list.first, '词5');
    expect(list.where((w) => w == '词5'), hasLength(1));
  });

  testWidgets('默认站内模式，输入 400ms 防抖后发出带 search 的查询并显示结果', (tester) async {
    final api = FakeRadarApi(items: [fakeItem(id: 1, title: '站内福利 pump')]);
    await _pumpSearch(tester, api);
    expect(find.text('站内'), findsOneWidget);
    expect(find.text('外部'), findsOneWidget);
    expect(find.text('搜索站内福利标题与摘要'), findsOneWidget);

    await tester.enterText(find.byType(TextField).first, 'pump');
    await tester.pump(const Duration(milliseconds: 300));
    expect(api.itemQueries, isEmpty, reason: '300ms 还在防抖窗口内');

    await tester.pump(const Duration(milliseconds: 150));
    await tester.pumpAndSettle();
    expect(api.itemQueries, hasLength(1));
    expect(api.itemQueries.single.search, 'pump');
    expect(api.itemQueries.single.limit, 30);
    expect(find.byType(ItemTile), findsOneWidget);
    expect(find.text('站内福利 pump'), findsOneWidget);
  });

  testWidgets('站内空结果点「去外部搜」切到外部并自动检索', (tester) async {
    final api = FakeRadarApi(items: const []);
    await _pumpSearch(tester, api);
    await tester.enterText(find.byType(TextField).first, '稀缺资源');
    await tester.pump(const Duration(milliseconds: 450));
    await tester.pumpAndSettle();

    expect(find.text('站内没有找到相关福利'), findsOneWidget);
    await tester.tap(find.textContaining('去外部搜'));
    await tester.pumpAndSettle();

    expect(api.externalCalls, isNotEmpty);
    expect(api.externalCalls.last.query, '稀缺资源');
    expect(find.text('全部来源'), findsOneWidget, reason: '已切到外部模式显示 provider 栏');
  });

  testWidgets('历史写入 prefs、重进页面可见、点击回填搜索、清空消失', (tester) async {
    final store = MemoryKeyValueStore();
    final api = FakeRadarApi(items: [fakeItem()]);
    await _pumpSearch(tester, api, store: store);
    await tester.enterText(find.byType(TextField).first, '艾尔登');
    await tester.pump(const Duration(milliseconds: 450));
    await tester.pumpAndSettle();
    expect(await LocalPrefs(store).readRecentSearches(), contains('艾尔登'));

    // 模拟重新进入页面（同一 prefs store，新 State）。
    await tester.pumpWidget(const SizedBox.shrink());
    await tester.pumpAndSettle();
    await _pumpSearch(tester, api, store: store);

    expect(find.text('最近搜索'), findsOneWidget);
    await tester.tap(find.widgetWithText(AppChoiceChip, '艾尔登'));
    await tester.pumpAndSettle();
    expect(tester.widget<TextField>(find.byType(TextField).first).controller!.text, '艾尔登');
    expect(api.itemQueries.last.search, '艾尔登');
    expect(find.text('最近搜索'), findsNothing, reason: '有搜索词时让位给结果');

    // 清掉输入框让历史区重新出现，再点历史区的「清空」。
    await tester.enterText(find.byType(TextField).first, '');
    await tester.pump(const Duration(milliseconds: 450));
    await tester.pumpAndSettle();
    expect(find.text('最近搜索'), findsOneWidget);
    await tester.tap(find.widgetWithText(TextButton, '清空'));
    await tester.pumpAndSettle();
    expect(find.text('最近搜索'), findsNothing);
    expect(await LocalPrefs(store).readRecentSearches(), isEmpty);
  });

  testWidgets('外部模式输入防抖，切换 provider chip 立即用新源重搜', (tester) async {
    final api = FakeRadarApi();
    await _pumpSearch(tester, api);
    await tester.tap(find.text('外部'));
    await tester.pumpAndSettle();
    expect(api.externalCalls, isEmpty);

    await tester.enterText(find.byType(TextField).first, ' Switch ');
    await tester.pump(const Duration(milliseconds: 200));
    expect(api.externalCalls, isEmpty);
    await tester.pump(const Duration(milliseconds: 250));
    await tester.pumpAndSettle();
    expect(api.externalCalls, hasLength(1));

    await tester.tap(find.widgetWithText(AppChoiceChip, '示例检索源'));
    await tester.pumpAndSettle();
    expect(api.externalCalls, hasLength(2), reason: '输入非空时切源立即重搜');
    expect(api.externalCalls.last.providerIds, ['demo-search']);
    expect(api.externalCalls.last.query, 'Switch');
  });
}
