import 'dart:io';
import 'dart:ui' as ui;

import 'package:flutter/rendering.dart';
import 'package:flutter/services.dart';
import 'package:flutter_test/flutter_test.dart';
import 'package:material_ui/material_ui.dart';
import 'package:radar/api.dart';
import 'package:radar/app_state.dart';
import 'package:radar/design/tokens.dart';
import 'package:radar/models.dart';
import 'package:radar/pages/app_shell.dart';
import 'package:radar/pages/login_page.dart';
import 'package:radar/pages/push_settings_page.dart';
import 'package:radar/push_notifications.dart';
import 'package:radar/storage.dart';
import 'package:radar/theme.dart';
import 'package:radar/widgets/app_choice_chip.dart';

import 'support/fake_api.dart';

/// 仅在设置环境变量 `WAVE2_SHOTS_DIR` 时渲染 Wave 2 截图到指定仓库外目录（平时 skip）。
Future<void> _loadFonts() async {
  final regular = File(r'C:\Windows\Fonts\Deng.ttf');
  if (regular.existsSync()) {
    final bytes = regular.readAsBytesSync();
    for (final family in [
      'Ahem',
      'FlutterTest',
      'Roboto',
      '.SF UI Text',
      'Segoe UI',
      'Arial',
      'sans-serif',
      'monospace',
    ]) {
      final loader = FontLoader(family)..addFont(Future.value(ByteData.sublistView(bytes)));
      await loader.load();
    }
  }
  final icons = File(r'D:\flutter\bin\cache\artifacts\material_fonts\MaterialIcons-Regular.otf');
  if (icons.existsSync()) {
    final loader = FontLoader('MaterialIcons')..addFont(Future.value(ByteData.sublistView(icons.readAsBytesSync())));
    await loader.load();
  }
}

/// 截图专用主题：App 代码保持系统无衬线字体栈（不写死 fontFamily），
/// 但 flutter_tester 对 `fontFamily == null` 会回退到内置方框字体而不走 FontLoader，
/// 所以这里给按钮/chip/SnackBar 的 textStyle 补上测试字体族 `'Roboto'`（已注册为 Deng.ttf），
/// 确保截图中文不是豆腐块。
ThemeData _shotTheme(Brightness brightness) {
  final base = buildTheme(brightness);
  const family = 'Roboto';
  ButtonStyle? fontButtonStyle(ButtonStyle? s) {
    if (s == null) return null;
    return s.copyWith(
      textStyle: WidgetStateTextStyle.resolveWith((states) {
        final resolved = s.textStyle?.resolve(states) ?? AppType.body;
        return resolved.copyWith(fontFamily: family);
      }),
    );
  }

  return base.copyWith(
    textTheme: base.textTheme.apply(fontFamily: family),
    appBarTheme: base.appBarTheme.copyWith(
      titleTextStyle: base.appBarTheme.titleTextStyle?.copyWith(fontFamily: family),
    ),
    filledButtonTheme: FilledButtonThemeData(style: fontButtonStyle(base.filledButtonTheme.style)),
    textButtonTheme: TextButtonThemeData(style: fontButtonStyle(base.textButtonTheme.style)),
    outlinedButtonTheme: OutlinedButtonThemeData(style: fontButtonStyle(base.outlinedButtonTheme.style)),
    chipTheme: base.chipTheme.copyWith(
      labelStyle: base.chipTheme.labelStyle?.copyWith(fontFamily: family),
      secondaryLabelStyle: base.chipTheme.secondaryLabelStyle?.copyWith(fontFamily: family),
    ),
    snackBarTheme: base.snackBarTheme.copyWith(
      contentTextStyle: base.snackBarTheme.contentTextStyle?.copyWith(fontFamily: family),
    ),
  );
}

Future<void> _capture(WidgetTester tester, GlobalKey key, String dir, String name, {bool settle = true}) async {
  if (settle) await tester.pumpAndSettle();
  expect(tester.takeException(), isNull, reason: '$name 渲染不得有溢出或异常');
  await tester.runAsync(() async {
    final boundary = key.currentContext!.findRenderObject()! as RenderRepaintBoundary;
    final image = await boundary.toImage(pixelRatio: 2.0);
    final byteData = await image.toByteData(format: ui.ImageByteFormat.png);
    final file = File('$dir/$name');
    await file.parent.create(recursive: true);
    await file.writeAsBytes(byteData!.buffer.asUint8List());
    image.dispose();
  });
}

List<RadarItem> _richItems() => [
      RadarItem(
        id: 1,
        title: 'Epic 喜加一：《心灵杀手 2》豪华版限时免费领，入库永久保留',
        sourceId: 'epic-games',
        category: 'game',
        kind: 'freebie',
        obtain: 'free',
        isFree: true,
        score: 95,
        summary: '原价 ¥200，本周五 23:00 前领取入库永久保留，支持跨平台激活。',
        codes: const ['RADAR-FREE-26'],
        tags: const ['epic', '限免'],
        url: 'https://example.com/offer-1',
        publishedAt: DateTime(2026, 12, 24, 9, 30),
      ),
      RadarItem(
        id: 2,
        title: 'B站大会员联合福利：会员积分兑换 3 个月延长卡',
        sourceId: 'bilibili-act',
        category: 'vip',
        kind: 'freebie',
        obtain: 'conditional',
        score: 72,
        summary: '需要大会员身份参与，兑换后即刻到账。',
        url: 'https://example.com/offer-2',
        publishedAt: DateTime(2026, 12, 24, 8, 20),
      ),
      RadarItem(
        id: 3,
        title: 'NVIDIA 云游戏会员周卡抽奖活动（每日 1000 份）',
        sourceId: 'linuxdo',
        category: 'game',
        kind: 'freebie',
        obtain: 'lottery',
        score: 45,
        summary: '回复抽奖，每日 10 点开奖。',
        url: 'https://example.com/offer-3',
        publishedAt: DateTime(2026, 12, 24, 7, 5),
        read: true,
      ),
      RadarItem(
        id: 4,
        title: 'GitHub 学生开发者包新增 JetBrains 全家桶授权',
        sourceId: 'github-edu',
        category: 'software',
        kind: 'freebie',
        obtain: 'free',
        isFree: true,
        score: 91,
        summary: '认证学生身份即可免费领取，有效期一年。',
        url: 'https://example.com/offer-4',
        publishedAt: DateTime(2026, 12, 23, 22, 10),
      ),
    ];

Future<AppState> _buildState(FakeRadarApi api, {ThemeMode themeMode = ThemeMode.light}) async {
  final state = AppState(
    prefs: LocalPrefs(MemoryKeyValueStore()),
    baseUrl: 'https://radar.zichuanlan.top',
    apiFactory: (_, _) => api,
    sessionFactory: (_) => MemorySessionCookieStore('demo'),
    pushHost: NoopPushNotificationHost(),
  );
  await state.start();
  await state.setThemeMode(themeMode);
  return state;
}


void main() {
  final outDir = Platform.environment['WAVE2_SHOTS_DIR'];
  testWidgets(
    '渲染 Wave 2 的 8 张验收截图（390×844 与 360×780，pixelRatio 2.0）',
    skip: outDir == null || outDir.isEmpty,
    (tester) async {
      await _loadFonts();
      addTearDown(tester.view.resetPhysicalSize);
      addTearDown(tester.view.resetDevicePixelRatio);
      addTearDown(tester.platformDispatcher.clearTextScaleFactorTestValue);

      // 1) 首页浅色（390×844）
      tester.view.physicalSize = const Size(780, 1688);
      tester.view.devicePixelRatio = 2.0;

      final lightState = await _buildState(FakeRadarApi(items: _richItems()));
      addTearDown(lightState.dispose);
      final feedLightKey = GlobalKey();
      Widget wrapShell(AppState s, Brightness b, {int initialIndex = 0}) {
        final core = AppScope(
          state: s,
          child: MaterialApp(
            debugShowCheckedModeBanner: false,
            theme: _shotTheme(Brightness.light),
            darkTheme: _shotTheme(Brightness.dark),
            themeMode: b == Brightness.dark ? ThemeMode.dark : ThemeMode.light,
            locale: const Locale('zh', 'CN'),
            supportedLocales: const [Locale('zh', 'CN')],
            localizationsDelegates: GlobalMaterialLocalizations.delegates,
            home: AppShell(initialIndex: initialIndex),
          ),
        );
        return core;
      }

      await tester.pumpWidget(RepaintBoundary(key: feedLightKey, child: wrapShell(lightState, Brightness.light)));
      await tester.pumpAndSettle();
      await _capture(tester, feedLightKey, outDir!, 'feed-channels-light.png');

      // 3) 筛选面板预选 ≥2 项（浅色）
      await tester.tap(find.byTooltip('筛选'));
      await tester.pumpAndSettle();
      await tester.tap(find.widgetWithText(AppChoiceChip, '近 3 天'));
      await tester.ensureVisible(find.text('游戏').first);
      await tester.pumpAndSettle();
      await tester.tap(find.widgetWithText(AppChoiceChip, '游戏'));
      await tester.tap(find.widgetWithText(AppChoiceChip, '软件'));
      await tester.pumpAndSettle();
      final selectedCount = tester
          .widgetList<AppChoiceChip>(find.byType(AppChoiceChip))
          .where((chip) => chip.selected)
          .length;
      expect(selectedCount, greaterThanOrEqualTo(2), reason: '筛选面板至少 2 个选中 chip');
      await _capture(tester, feedLightKey, outDir, 'filter-sheet-selected-light.png');

      // 2) 首页深色
      final darkApi = FakeRadarApi(items: _richItems())
        ..loggedIn = true
        ..user = const AppUser(id: 1, username: 'lan', name: '子川');
      final darkState = await _buildState(darkApi, themeMode: ThemeMode.dark);
      addTearDown(darkState.dispose);
      final feedDarkKey = GlobalKey();
      await tester.pumpWidget(RepaintBoundary(key: feedDarkKey, child: wrapShell(darkState, Brightness.dark)));
      await tester.pumpAndSettle();
      await _capture(tester, feedDarkKey, outDir, 'feed-dark.png');

      // 4) 「我的」页浅色（embedded 在 AppShell 内，含底栏、白画布细分隔线、关闭态 Switch）
      final guestState = await _buildState(FakeRadarApi(items: _richItems()));
      addTearDown(guestState.dispose);
      final profileGuestKey = GlobalKey();
      await tester.pumpWidget(
        RepaintBoundary(key: profileGuestKey, child: wrapShell(guestState, Brightness.light, initialIndex: 3)),
      );
      await tester.pumpAndSettle();
      await _capture(tester, profileGuestKey, outDir, 'profile-guest-light.png');

      // 5) 「我的」页深色 + 深色 SnackBar 同帧
      final darkProfileState = await _buildState(FakeRadarApi(items: _richItems()), themeMode: ThemeMode.dark);
      addTearDown(darkProfileState.dispose);
      final profileDarkKey = GlobalKey();
      await tester.pumpWidget(
        RepaintBoundary(key: profileDarkKey, child: wrapShell(darkProfileState, Brightness.dark, initialIndex: 3)),
      );
      await tester.pumpAndSettle();
      final messenger = tester.state<ScaffoldMessengerState>(find.byType(ScaffoldMessenger).first);
      messenger.showSnackBar(
        SnackBar(
          content: const Text('已保存外观设置（深炭底浅字）'),
          action: SnackBarAction(label: '撤销', onPressed: () {}),
          duration: const Duration(seconds: 30),
        ),
      );
      await tester.pump();
      await tester.pump(const Duration(milliseconds: 600));
      expect(find.byType(SnackBar), findsOneWidget);
      final barRect = tester.getRect(find.byType(SnackBar));
      expect(barRect.top, greaterThanOrEqualTo(0));
      expect(barRect.bottom, lessThanOrEqualTo(844), reason: 'SnackBar 必须在 844 视口内可见');
      await _capture(tester, profileDarkKey, outDir, 'profile-dark.png', settle: false);

      // 6) 推送设置页深色（部分 chip 选中、Slider 中间值；附一张顶部 Switch 开启帧）
      final pushApi = FakeRadarApi(items: _richItems())
        ..loggedIn = true
        ..user = const AppUser(id: 1, username: 'lan', name: '子川')
        ..pushSettings = const MyPushSettings(
          kinds: ['freebie'],
          obtainModes: ['free', 'conditional', 'lottery'],
          categories: ['game', 'software'],
          instantScore: 60,
          batchScore: 50,
          deliverVia: 'app',
          enabled: false,
        );
      final pushState = await _buildState(pushApi, themeMode: ThemeMode.dark);
      addTearDown(pushState.dispose);
      final pushKey = GlobalKey();
      await tester.pumpWidget(
        RepaintBoundary(
          key: pushKey,
          child: AppScope(
            state: pushState,
            child: MaterialApp(
              debugShowCheckedModeBanner: false,
              theme: _shotTheme(Brightness.dark),
              darkTheme: _shotTheme(Brightness.dark),
              themeMode: ThemeMode.dark,
              locale: const Locale('zh', 'CN'),
              supportedLocales: const [Locale('zh', 'CN')],
              localizationsDelegates: GlobalMaterialLocalizations.delegates,
              home: const PushSettingsPage(),
            ),
          ),
        ),
      );
      await tester.pumpAndSettle();
      await tester.pumpAndSettle();
      final pos = tester.state<ScrollableState>(find.byType(Scrollable).first).position;
      // 「形态」卡外框顶初始在 ~397dp，滚到 333dp 让卡片顶边恰好落在 AppBar 下方 64dp，且最低分 Slider 仍在首屏。
      pos.jumpTo(333);
      await tester.pumpAndSettle();
      await _capture(tester, pushKey, outDir, 'push-settings-dark.png');

      // 7) 登录页深色（OAuth 第三方按钮 + 密码眼睛 + 接口地址入口 + 主按钮）
      final loginApi = FakeRadarApi()
        ..loginEnabled = true
        ..oauthConfigured = true
        ..githubConfigured = true;
      final loginState = await _buildState(loginApi, themeMode: ThemeMode.dark);
      addTearDown(loginState.dispose);
      final loginKey = GlobalKey();
      await tester.pumpWidget(
        RepaintBoundary(
          key: loginKey,
          child: AppScope(
            state: loginState,
            child: MaterialApp(
              debugShowCheckedModeBanner: false,
              theme: _shotTheme(Brightness.light),
              darkTheme: _shotTheme(Brightness.dark),
              themeMode: ThemeMode.dark,
              locale: const Locale('zh', 'CN'),
              supportedLocales: const [Locale('zh', 'CN')],
              localizationsDelegates: GlobalMaterialLocalizations.delegates,
              home: const LoginPage(),
            ),
          ),
        ),
      );
      await tester.pumpAndSettle();
      await tester.enterText(find.byType(TextField).at(0), 'zichuanlan');
      await tester.enterText(find.byType(TextField).at(1), 'Radar#Demo2026');
      await tester.pumpAndSettle();
      FocusManager.instance.primaryFocus?.unfocus();
      await tester.pumpAndSettle();
      await _capture(tester, loginKey, outDir, 'login-dark.png');

      // 8) 360dp 宽 + 1.5× 字号首页（断言零异常零 overflow）
      tester.view.physicalSize = const Size(720, 1560);
      tester.view.devicePixelRatio = 2.0;
      tester.platformDispatcher.textScaleFactorTestValue = 1.5;
      final scaleState = await _buildState(FakeRadarApi(items: _richItems()));
      addTearDown(scaleState.dispose);
      final scaleKey = GlobalKey();
      await tester.pumpWidget(RepaintBoundary(key: scaleKey, child: wrapShell(scaleState, Brightness.light)));
      await tester.pumpAndSettle();
      expect(tester.takeException(), isNull, reason: '360dp + 1.5× 首页不得有 RenderFlex overflow');
      await _capture(tester, scaleKey, outDir, 'feed-360-scale15-light.png');
      tester.platformDispatcher.clearTextScaleFactorTestValue();
    },
  );
}
