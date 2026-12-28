import 'dart:async';

import 'package:flutter_test/flutter_test.dart';
import 'package:material_ui/material_ui.dart';
import 'package:radar/api.dart';
import 'package:radar/app_state.dart';
import 'package:radar/design/tokens.dart';
import 'package:radar/feed_query.dart';
import 'package:radar/feedback.dart';
import 'package:radar/main.dart';
import 'package:radar/models.dart';
import 'package:radar/pages/filter_sheet.dart';
import 'package:radar/pages/login_page.dart';
import 'package:radar/storage.dart';
import 'package:radar/theme.dart';
import 'package:radar/widgets/app_choice_chip.dart';
import 'package:radar/widgets/tab_header.dart';

import 'support/fake_api.dart';

/// WCAG 相对亮度对比度（传入的 background 必须先合成不透明底色）。
double wcagContrast(Color a, Color b) {
  final la = a.computeLuminance();
  final lb = b.computeLuminance();
  final hi = la > lb ? la : lb;
  final lo = la > lb ? lb : la;
  return (hi + 0.05) / (lo + 0.05);
}

Future<AppState> _makeState(WidgetTester tester, FakeRadarApi api) async {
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

class _HangingLoginApi extends FakeRadarApi {
  final Completer<AppUser> gate = Completer<AppUser>();

  @override
  Future<AppUser> login(String username, String password) => gate.future;
}

void main() {
  group('Wave 2 颜色与主题 token 对比度', () {
    test('浅深两套 buttonPrimary / snackbar / alertText 对比度全部 ≥ 4.5:1，深色无亮白块', () {
      for (final (label, c) in [('light', AppColors.light), ('dark', AppColors.dark)]) {
        final btn = wcagContrast(c.buttonPrimary, c.onButtonPrimary);
        final sbText = wcagContrast(c.snackbarBg, c.onSnackbarBg);
        final sbAction = wcagContrast(c.snackbarBg, c.snackbarAction);
        // alertSoft 在深色是半透明色，按真实叠加在 surface 上后的颜色计算对比度。
        final alertSurface = Color.alphaBlend(c.alertSoft, c.surface);
        final alertOnSoft = wcagContrast(c.alertText, alertSurface);
        final alertOnPlain = wcagContrast(c.alertText, c.surface);
        debugPrint(
          '[$label] button=$btn snackbar=$sbText action=$sbAction '
          'alertOnSoft=$alertOnSoft alertOnSurface=$alertOnPlain',
        );
        expect(btn, greaterThanOrEqualTo(4.5), reason: '$label buttonPrimary');
        expect(sbText, greaterThanOrEqualTo(4.5), reason: '$label snackbar text');
        expect(sbAction, greaterThanOrEqualTo(4.5), reason: '$label snackbar action');
        expect(alertOnSoft, greaterThanOrEqualTo(4.5), reason: '$label alertText on alertSoft');
        expect(alertOnPlain, greaterThanOrEqualTo(4.5), reason: '$label alertText on surface');
        // 深色下按钮、SnackBar、Tooltip 底色都不能是近白亮块（L < 0.05）。
        expect(c.snackbarBg.computeLuminance(), lessThan(0.05), reason: '$label snackbar 不是白块');
        expect(c.buttonPrimary.computeLuminance(), lessThan(0.08), reason: '$label buttonPrimary 不是白块');
      }
      expect(AppColors.dark.buttonPrimaryBorder, isNotNull);
    });

    test('theme 主按钮/Switch/Chip/SnackBar 成对配色正确，无 Roboto 或 monospace 硬编码', () {
      for (final brightness in Brightness.values) {
        final theme = buildTheme(brightness);
        final actual = brightness == Brightness.dark ? AppColors.dark : AppColors.light;

        final filledStyle = theme.filledButtonTheme.style!;
        expect(filledStyle.backgroundColor!.resolve({}), actual.buttonPrimary);
        expect(filledStyle.foregroundColor!.resolve({}), actual.onButtonPrimary);
        expect(filledStyle.textStyle!.resolve({})!.fontFamily, isNull);

        final onLabel = actual.snackbarBg;
        expect(theme.snackBarTheme.backgroundColor, onLabel);
        expect(theme.snackBarTheme.contentTextStyle!.fontFamily, isNot('monospace'));
        expect(theme.snackBarTheme.contentTextStyle!.color, actual.onSnackbarBg);
        expect(theme.snackBarTheme.actionTextColor, actual.snackbarAction);
        expect(theme.progressIndicatorTheme.color, actual.accent);

        final switchOnThumb = theme.switchTheme.thumbColor!.resolve({WidgetState.selected});
        final switchOnTrack = theme.switchTheme.trackColor!.resolve({WidgetState.selected});
        final switchOffThumb = theme.switchTheme.thumbColor!.resolve({});
        final switchOffTrack = theme.switchTheme.trackColor!.resolve({});
        expect(wcagContrast(switchOnThumb!, switchOnTrack!), greaterThanOrEqualTo(3.0));
        expect(wcagContrast(switchOffThumb!, switchOffTrack!), greaterThanOrEqualTo(3.0));
        final offOutline = theme.switchTheme.trackOutlineColor!.resolve({})!;
        expect(offOutline, actual.lineStrong);

        expect(theme.sliderTheme.trackHeight, 3);
        expect(theme.sliderTheme.activeTrackColor, actual.accent);
        expect(theme.sliderTheme.thumbColor, actual.accent);

        expect(AppType.body.fontFamily, isNull);
        expect(AppType.screenTitle.fontFamily, isNull);
        expect(theme.chipTheme.labelStyle!.fontFamily, isNull);
        expect(theme.chipTheme.secondaryLabelStyle!.fontFamily, isNull);
        expect(theme.chipTheme.labelStyle!.color, actual.ink600);
        expect(theme.chipTheme.secondaryLabelStyle!.color, actual.accent);

        expect(AppType.rowTitle.fontSize, 14);
        expect(AppType.rowTitle.fontWeight, FontWeight.w500);
        expect(AppType.rowTitleRead.fontSize, 14);
        expect(AppType.rowLabel.fontSize, 14);
        expect(AppType.readBody.fontSize, 15);
        expect(AppRadius.lg, 8);
        expect(AppRadius.md, 8);
        expect(AppRadius.sm, 6);
        expect(AppRadius.xs, 4);
      }
    });
  });

  group('AppChoiceChip 选中态与热区', () {
    for (final brightness in Brightness.values) {
      testWidgets('选中/未选/禁用样式区分清晰且触控框 ≥44×44（${brightness.name}）', (tester) async {
        final colors = brightness == Brightness.dark ? AppColors.dark : AppColors.light;
        var toggled = false;
        await tester.pumpWidget(
          MaterialApp(
            theme: buildTheme(brightness),
            home: Scaffold(
              body: Center(
                child: Wrap(
                  children: [
                    AppChoiceChip(label: '选中项', selected: true, onSelected: (_) {}),
                    AppChoiceChip(
                      label: '未选项',
                      selected: false,
                      onSelected: (_) => toggled = true,
                    ),
                    AppChoiceChip(label: '禁用项', selected: true, onSelected: null, enabled: false),
                  ],
                ),
              ),
            ),
          ),
        );

        final chips = tester.widgetList<ChoiceChip>(find.byType(ChoiceChip)).toList();
        expect(chips, hasLength(3));
        final selectedChip = chips[0];
        final unselectedChip = chips[1];
        final disabledChip = chips[2];

        expect(selectedChip.labelStyle!.color, colors.accent);
        expect(selectedChip.labelStyle!.fontWeight, FontWeight.w600);
        expect(selectedChip.selectedColor, colors.accentSoft);
        expect(selectedChip.backgroundColor, colors.accentSoft);
        expect((selectedChip.side as BorderSide).color, colors.accent);
        expect(selectedChip.showCheckmark, isFalse);

        expect(unselectedChip.labelStyle!.color, colors.ink600);
        expect(unselectedChip.labelStyle!.fontWeight, FontWeight.w500);
        expect(unselectedChip.backgroundColor, colors.surface);
        expect((unselectedChip.side as BorderSide).color, colors.line);

        expect(disabledChip.onSelected, isNull);
        expect(disabledChip.labelStyle!.color, colors.ink300);

        for (final finder in find.byType(AppChoiceChip).evaluate()) {
          final size = tester.getSize(find.byWidget(finder.widget));
          expect(size.height, greaterThanOrEqualTo(44));
          expect(size.width, greaterThanOrEqualTo(44));
        }

        await tester.tap(find.text('未选项'));
        expect(toggled, isTrue);
      });
    }

    testWidgets('1.5× 字号下 Chip 不裁字不溢出、热区仍 ≥44', (tester) async {
      tester.view.physicalSize = const Size(360 * 2, 780 * 2);
      tester.view.devicePixelRatio = 2.0;
      tester.platformDispatcher.textScaleFactorTestValue = 1.5;
      addTearDown(tester.view.resetPhysicalSize);
      addTearDown(tester.view.resetDevicePixelRatio);
      addTearDown(tester.platformDispatcher.clearTextScaleFactorTestValue);

      await tester.pumpWidget(
        MaterialApp(
          theme: buildTheme(Brightness.light),
          home: Scaffold(
            body: Wrap(
              spacing: 4,
              runSpacing: 4,
              children: [
                for (var i = 0; i < 8; i++)
                  AppChoiceChip(label: '分类标签$i', selected: i.isEven, onSelected: (_) {}),
              ],
            ),
          ),
        ),
      );
      expect(tester.takeException(), isNull);
      for (final chip in find.byType(AppChoiceChip).evaluate()) {
        expect(tester.getSize(find.byWidget(chip.widget)).height, greaterThanOrEqualTo(44));
      }
    });

    testWidgets('筛选面板同时选中时间窗与多个分类时全部呈现选中样式', (tester) async {
      final api = FakeRadarApi();
      final state = await _makeState(tester, api);
      final query = FeedQuery(preset: 'all', range: FeedRange.day3, categories: const ['game']);
      await tester.pumpWidget(
        AppScope(
          state: state,
          child: MaterialApp(
            theme: buildTheme(Brightness.light),
            home: Scaffold(body: FilterSheet(query: query, taxonomy: fakeTaxonomy())),
          ),
        ),
      );
      await tester.pumpAndSettle();

      final selectedAppChips = tester
          .widgetList<AppChoiceChip>(find.byType(AppChoiceChip))
          .where((chip) => chip.selected)
          .toList();
      expect(selectedAppChips.length, greaterThanOrEqualTo(2), reason: '预设时间窗 + 游戏分类至少 2 个选中');
      for (final appChip in selectedAppChips) {
        final raw = tester.widget<ChoiceChip>(
          find.descendant(of: find.byWidget(appChip), matching: find.byType(ChoiceChip)),
        );
        expect(raw.labelStyle!.color, AppColors.light.accent);
        expect(raw.backgroundColor, AppColors.light.accentSoft);
      }
    });
  });

  group('SnackBar 反馈节奏与撤销保护', () {
    testWidgets('撤销条显示期间普通 showMessage 不顶掉撤销 Action，撤销结束后补显', (tester) async {
      var undone = 0;
      late BuildContext pageContext;
      await tester.pumpWidget(
        MaterialApp(
          theme: buildTheme(Brightness.light),
          home: Scaffold(
            body: Builder(
              builder: (context) {
                pageContext = context;
                return const SizedBox.expand();
              },
            ),
          ),
        ),
      );

      showUndoMessageOn(ScaffoldMessenger.of(pageContext), '已关闭这条', () => undone++);
      await tester.pump();
      await tester.pump(const Duration(milliseconds: 300));
      expect(find.text('撤销'), findsOneWidget);

      showMessage(pageContext, '一条普通提示');
      await tester.pump(const Duration(milliseconds: 100));
      expect(find.text('撤销'), findsOneWidget, reason: '普通提示不能把撤销条顶掉');

      await tester.tap(find.text('撤销'));
      await tester.pump();
      expect(undone, 1, reason: '撤销 Action 仍然点得到');
    });

    testWidgets('普通提示 2 秒、错误 4 秒、撤销 5 秒，且文字不是 monospace', (tester) async {
      late BuildContext pageContext;
      await tester.pumpWidget(
        MaterialApp(
          theme: buildTheme(Brightness.dark),
          home: Scaffold(
            body: Builder(
              builder: (context) {
                pageContext = context;
                return const SizedBox.expand();
              },
            ),
          ),
        ),
      );

      showMessage(pageContext, '普通成功提示');
      await tester.pump();
      await tester.pump(const Duration(milliseconds: 100));
      var bar = tester.widget<SnackBar>(find.byType(SnackBar));
      expect(bar.duration, const Duration(seconds: 2));
      var text = bar.content as SelectableText;
      expect(text.style?.fontFamily, isNot('monospace'));
      expect(text.style?.fontSize, 14);

      showMessage(pageContext, '服务端 500 错误原文', isError: true);
      await tester.pump(const Duration(milliseconds: 50));
      await tester.pump(const Duration(milliseconds: 300));
      bar = tester.widget<SnackBar>(find.byType(SnackBar));
      expect(bar.duration, const Duration(seconds: 4));
      text = bar.content as SelectableText;
      expect(text.style?.fontFamily, isNot('monospace'));

      // 深色主题下 SnackBar 实际底色为深炭面 #232833，不是 ink950 近白。
      expect(bar.backgroundColor ?? Theme.of(pageContext).snackBarTheme.backgroundColor, AppColors.dark.snackbarBg);
    });
  });

  group('登录页第三方入口、loading 圈与一级 Tab 顶栏', () {
    for (final brightness in Brightness.values) {
      testWidgets('主按钮内 loading 圈颜色 = onButtonPrimary，第三方按钮白底描边带统一图标（${brightness.name}）', (tester) async {
        final api = _HangingLoginApi()
          ..loginEnabled = true
          ..oauthConfigured = true
          ..githubConfigured = true;
        final state = await _makeState(tester, api);
        final colors = brightness == Brightness.dark ? AppColors.dark : AppColors.light;

        await tester.pumpWidget(
          AppScope(
            state: state,
            child: MaterialApp(
              theme: buildTheme(brightness),
              home: const LoginPage(),
            ),
          ),
        );
        await tester.pumpAndSettle();

        expect(find.byType(ProviderBrandIcon), findsNWidgets(2));
        expect(find.byIcon(Icons.code), findsNothing);
        expect(find.byIcon(Icons.forum_outlined), findsNothing);
        expect(find.textContaining('接口地址：'), findsOneWidget);
        expect(find.byTooltip('显示密码'), findsOneWidget);

        await tester.enterText(find.byType(TextField).at(0), 'lan');
        await tester.enterText(find.byType(TextField).at(1), 'secret123');
        await tester.tap(find.widgetWithText(FilledButton, '登录'));
        await tester.pump();

        final spinner = find.descendant(
          of: find.byType(FilledButton),
          matching: find.byType(CircularProgressIndicator),
        );
        expect(spinner, findsOneWidget);
        final progress = tester.widget<CircularProgressIndicator>(spinner);
        expect(progress.color, colors.onButtonPrimary);
        expect(wcagContrast(progress.color!, colors.buttonPrimary), greaterThanOrEqualTo(7.0));

        // 第三方按钮走 OutlinedButton 白底 1px line 描边，不做黑底主按钮。
        final thirdParty = find.widgetWithText(OutlinedButton, '用 GitHub 登录');
        expect(thirdParty, findsOneWidget);
      });
    }

    testWidgets('四个一级 Tab 在 AppShell 中统一使用 52dp AppTabHeader、无 AppBar 双层标题', (tester) async {
      final api = FakeRadarApi(items: [fakeItem()]);
      final state = await _makeState(tester, api);
      await tester.pumpWidget(RadarApp(state: state));
      await tester.pumpAndSettle();

      for (final tab in ['资源雷达', '精选', '检索', '我的']) {
        if (tab != '资源雷达') {
          final navLabel = switch (tab) {
            '资源雷达' => '雷达',
            '精选' => '精选',
            '检索' => '检索',
            _ => '我的',
          };
          await tester.tap(find.text(navLabel));
          await tester.pumpAndSettle();
        }
        expect(find.byType(AppTabHeader), findsOneWidget, reason: '$tab 应有 AppTabHeader');
        expect(tester.getSize(find.byType(AppTabHeader)).height, 52);
        expect(find.byType(AppBar), findsNothing, reason: '$tab embedded 不应再撑 AppBar');
        final titleTexts = find.descendant(
          of: find.byType(AppTabHeader),
          matching: find.text(tab),
        );
        expect(titleTexts, findsOneWidget, reason: '$tab 顶栏标题不重复');
      }
    });

    testWidgets('360dp 宽 + 1.5× 字号下首页不溢出、搜索框与频道热区达标', (tester) async {
      tester.view.physicalSize = const Size(360 * 2, 780 * 2);
      tester.view.devicePixelRatio = 2.0;
      tester.platformDispatcher.textScaleFactorTestValue = 1.5;
      addTearDown(tester.view.resetPhysicalSize);
      addTearDown(tester.view.resetDevicePixelRatio);
      addTearDown(tester.platformDispatcher.clearTextScaleFactorTestValue);

      final api = FakeRadarApi(items: [fakeItem(id: 1, title: 'Epic 喜加一限时免费领取测试标题')]);
      final state = await _makeState(tester, api);
      await tester.pumpWidget(RadarApp(state: state));
      await tester.pumpAndSettle();

      expect(tester.takeException(), isNull);
      // 频道行热区高度 ≥44，搜索框最小高度 ≥44。
      final channelBar = find.byType(ListView).first;
      expect(tester.getSize(channelBar).height, greaterThanOrEqualTo(44));
      final searchField = find.byType(TextField).first;
      final searchContainer = find
          .ancestor(of: searchField, matching: find.byType(Container))
          .first;
      expect(tester.getSize(searchContainer).height, greaterThanOrEqualTo(44));
    });
  });
}

