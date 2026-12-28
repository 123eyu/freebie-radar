import 'package:flutter_test/flutter_test.dart';
import 'package:material_ui/material_ui.dart';
import 'package:radar/api.dart';
import 'package:radar/app_state.dart';
import 'package:radar/models.dart';
import 'package:radar/pages/block_rules_page.dart';
import 'package:radar/pages/subscriptions_page.dart';
import 'package:radar/storage.dart';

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

void main() {
  testWidgets('关注词删除先弹确认：取消不删，输入计数可见', (tester) async {
    final api = FakeRadarApi()
      ..loggedIn = true
      ..subscriptionList = [UserSubscription(id: 7, keyword: 'Steam', createdAt: DateTime(2026, 12, 1))];
    final state = await _state(api);
    await tester.pumpWidget(AppScope(state: state, child: MaterialApp(home: const SubscriptionsPage())));
    await tester.pumpAndSettle();

    expect(find.textContaining('/40'), findsOneWidget, reason: '输入框显示字数计数');
    await tester.tap(find.byTooltip('删除 Steam'));
    await tester.pumpAndSettle();
    expect(find.text('删除规则？'), findsOneWidget);
    expect(api.deletedSubscriptions, isEmpty);

    await tester.tap(find.text('取消'));
    await tester.pumpAndSettle();
    expect(api.deletedSubscriptions, isEmpty);
    expect(find.text('Steam'), findsOneWidget);

    await tester.tap(find.byTooltip('删除 Steam'));
    await tester.pumpAndSettle();
    await tester.tap(find.widgetWithText(FilledButton, '删除'));
    await tester.pumpAndSettle();
    expect(api.deletedSubscriptions, [7]);
  });

  testWidgets('屏蔽词删除先弹确认且字数计数可见', (tester) async {
    final api = FakeRadarApi()
      ..loggedIn = true
      ..blockRuleList = [UserBlockRule(id: 9, pattern: '广告', createdAt: DateTime(2026, 12, 1))];
    final state = await _state(api);
    await tester.pumpWidget(AppScope(state: state, child: MaterialApp(home: const BlockRulesPage())));
    await tester.pumpAndSettle();

    expect(find.textContaining('/80'), findsOneWidget);
    await tester.tap(find.byTooltip('删除 广告'));
    await tester.pumpAndSettle();
    expect(find.text('删除规则？'), findsOneWidget);
    await tester.tap(find.text('取消'));
    await tester.pumpAndSettle();
    expect(api.deletedBlockRules, isEmpty);

    await tester.tap(find.byTooltip('删除 广告'));
    await tester.pumpAndSettle();
    await tester.tap(find.widgetWithText(FilledButton, '删除'));
    await tester.pumpAndSettle();
    expect(api.deletedBlockRules, [9]);
  });
}
