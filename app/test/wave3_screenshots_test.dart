import 'dart:async';
import 'dart:io';
import 'dart:ui' as ui;

import 'package:flutter/painting.dart' as painting;
import 'package:flutter/rendering.dart';
import 'package:flutter/services.dart';
import 'package:flutter_test/flutter_test.dart';
import 'package:material_ui/material_ui.dart';
import 'package:radar/api.dart';
import 'package:radar/app_state.dart';
import 'package:radar/design/tokens.dart';
import 'package:radar/models.dart';
import 'package:radar/pages/app_shell.dart';
import 'package:radar/pages/item_detail_page.dart';
import 'package:radar/pages/push_settings_page.dart';
import 'package:radar/push_notifications.dart';
import 'package:radar/push_socket.dart';
import 'package:radar/storage.dart';
import 'package:radar/theme.dart';
import 'package:radar/widgets/item_tile.dart';

import 'support/fake_api.dart';

/// 仅在环境变量 `WAVE3_SHOTS_DIR` 非空时把 9 张 Wave 3 验收截图写到该仓库外目录。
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
    listTileTheme: base.listTileTheme.copyWith(
      titleTextStyle: base.listTileTheme.titleTextStyle?.copyWith(fontFamily: family),
      subtitleTextStyle: base.listTileTheme.subtitleTextStyle?.copyWith(fontFamily: family),
    ),
    snackBarTheme: base.snackBarTheme.copyWith(
      contentTextStyle: base.snackBarTheme.contentTextStyle?.copyWith(fontFamily: family),
    ),
  );
}

Future<void> _capture(WidgetTester tester, GlobalKey key, String dir, String name) async {
  // 给本地假 HTTP 图片一次真实事件循环完成请求与解码，再推进帧。
  await tester.runAsync(() => Future<void>.delayed(const Duration(milliseconds: 100)));
  await tester.pumpAndSettle();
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

/// 给截图提供一张本地绘制的真实 PNG，避免测试环境网络图片加载失败退成占位图。
Future<Uint8List> _makeDemoImageBytes(WidgetTester tester) async {
  late Uint8List bytes;
  await tester.runAsync(() async {
    final recorder = ui.PictureRecorder();
    const rect = Rect.fromLTWH(0, 0, 640, 360);
    final canvas = Canvas(recorder, rect);
    canvas.drawRect(rect, Paint()..color = const Color(0xFF1E293B));
    canvas.drawCircle(const Offset(520, 80), 110, Paint()..color = const Color(0xFF2563EB));
    canvas.drawRRect(
      RRect.fromRectAndRadius(const Rect.fromLTWH(48, 220, 360, 28), const Radius.circular(8)),
      Paint()..color = const Color(0xFF38BDF8),
    );
    canvas.drawRRect(
      RRect.fromRectAndRadius(const Rect.fromLTWH(48, 264, 240, 20), const Radius.circular(6)),
      Paint()..color = const Color(0xFF64748B),
    );
    final image = await recorder.endRecording().toImage(640, 360);
    final data = await image.toByteData(format: ui.ImageByteFormat.png);
    image.dispose();
    bytes = data!.buffer.asUint8List();
  });
  return bytes;
}

class _DemoHttpClient implements HttpClient {
  _DemoHttpClient(this.bytes);
  final Uint8List bytes;

  @override
  Future<HttpClientRequest> openUrl(String method, Uri url) async => _DemoHttpRequest(bytes);

  @override
  Future<HttpClientRequest> getUrl(Uri url) => openUrl('GET', url);

  @override
  dynamic noSuchMethod(Invocation invocation) => null;
}

class _DemoHttpRequest implements HttpClientRequest {
  _DemoHttpRequest(this.bytes);
  final Uint8List bytes;

  @override
  HttpHeaders get headers => _DemoHttpHeaders();

  @override
  Future<HttpClientResponse> close() async => _DemoHttpResponse(bytes);

  @override
  dynamic noSuchMethod(Invocation invocation) => null;
}

class _DemoHttpResponse extends Stream<List<int>> implements HttpClientResponse {
  _DemoHttpResponse(this.bytes);
  final Uint8List bytes;

  @override
  int get statusCode => 200;

  @override
  int get contentLength => bytes.length;

  @override
  bool get persistentConnection => false;

  @override
  HttpClientResponseCompressionState get compressionState => HttpClientResponseCompressionState.notCompressed;

  @override
  HttpHeaders get headers => _DemoHttpHeaders();

  @override
  StreamSubscription<List<int>> listen(
    void Function(List<int> event)? onData, {
    Function? onError,
    void Function()? onDone,
    bool? cancelOnError,
  }) =>
      Stream<List<int>>.fromIterable([bytes]).listen(onData, onError: onError, onDone: onDone, cancelOnError: cancelOnError);

  @override
  dynamic noSuchMethod(Invocation invocation) => null;
}

class _DemoHttpHeaders implements HttpHeaders {
  @override
  dynamic noSuchMethod(Invocation invocation) => null;
}

List<RadarItem> _richItems() {
  final now = DateTime.now();
  return [
    RadarItem(
      id: 1,
      title: 'Epic 喜加一：《心灵杀手 2》豪华版限时免费领，入库永久保留',
      sourceId: 'epic-games',
      category: 'game',
      kind: 'freebie',
      obtain: 'free',
      isFree: true,
      score: 95,
      codes: const ['RADAR-2026-FREE'],
      aiVerdict: '值得领，官方直发无套路',
      aiReason: '官方直发且门槛低，值得领。领取后永久入库，支持跨平台激活，无隐藏付费门槛。',
      imageUrl: 'https://img.example/cover-1.png',
      summary: '原价 ¥200，限时 72 小时内免费领取入库，支持跨平台激活。\n\n领取步骤：登录 Epic 账号后点击获取即可。',
      tags: const ['限免', '3A大作'],
      url: 'https://example.com/offer-1',
      publishedAt: now.subtract(const Duration(minutes: 12)),
      expiresAt: now.add(const Duration(hours: 3)),
    ),
    RadarItem(
      id: 2,
      title: 'B站大会员积分兑换 3 个月延长卡（限大会员参与）',
      sourceId: 'bilibili',
      category: 'vip',
      kind: 'freebie',
      obtain: 'conditional',
      score: 72,
      summary: '需要大会员身份参与，使用 200 积分即可兑换延长卡，兑换后即刻到账。',
      url: 'https://example.com/offer-2',
      publishedAt: now.subtract(const Duration(minutes: 28)),
      expiresAt: now.add(const Duration(days: 2)),
    ),
    RadarItem(
      id: 3,
      title: 'LINUX DO 社区联名云游戏周卡抽奖（每日 1000 份）',
      sourceId: 'linuxdo',
      category: 'game',
      kind: 'freebie',
      obtain: 'lottery',
      score: 45,
      summary: '社区回帖参与抽奖，每日 10 点开奖。',
      url: 'https://example.com/offer-3',
      publishedAt: now.subtract(const Duration(hours: 1, minutes: 15)),
      expiresAt: now.add(const Duration(hours: 9)),
      read: true,
    ),
    RadarItem(
      id: 4,
      title: 'GitHub 学生开发者包新增 JetBrains 全家桶授权',
      sourceId: 'github',
      category: 'software',
      kind: 'freebie',
      obtain: 'free',
      isFree: true,
      score: 91,
      imageUrl: 'https://img.example/cover-4.png',
      summary: '认证学生身份即可免费领取，有效期一年。',
      url: 'https://example.com/offer-4',
      publishedAt: now.subtract(const Duration(hours: 2)),
      expiresAt: now.add(const Duration(days: 5)),
      starred: true,
    ),
    RadarItem(
      id: 5,
      title: '阿里云盘 1TB 月度扩容兑换码限量放送',
      sourceId: 'linuxdo',
      category: 'software',
      kind: 'freebie',
      obtain: 'free',
      isFree: true,
      score: 78,
      summary: '先到先得，兑换码在详情页直接复制。',
      codes: const ['PAN-1TB-2026'],
      url: 'https://example.com/offer-5',
      publishedAt: now.subtract(const Duration(hours: 3)),
      expiresAt: now.add(const Duration(hours: 5)),
    ),
    RadarItem(
      id: 6,
      title: 'Notion Plus 教育版一年免费订阅申请通道开启',
      sourceId: 'notion-blog',
      category: 'software',
      kind: 'freebie',
      obtain: 'conditional',
      score: 68,
      summary: '使用 edu 教育邮箱验证即可开通。',
      url: 'https://example.com/offer-6',
      publishedAt: now.subtract(const Duration(hours: 4)),
      expiresAt: now.add(const Duration(days: 6)),
      read: true,
    ),
    for (var i = 7; i <= 30; i++)
      RadarItem(
        id: i,
        title: '限时福利活动第 $i 波：周边好礼与会员体验卡免费领',
        sourceId: i.isEven ? 'linuxdo' : 'bilibili',
        category: 'vip',
        kind: 'freebie',
        obtain: i.isEven ? 'free' : 'conditional',
        isFree: i.isEven,
        score: 60 + (i % 35),
        summary: '社区精选福利第 $i 条。',
        url: 'https://example.com/offer-$i',
        publishedAt: now.subtract(Duration(hours: i)),
        expiresAt: now.add(Duration(hours: i + 2)),
      ),
  ];
}

void main() {
  final outDir = Platform.environment['WAVE3_SHOTS_DIR'];
  testWidgets(
    '渲染 Wave 3 的 9 张验收截图（390×844 / 360×780，pixelRatio 2.0）',
    skip: outDir == null || outDir.isEmpty,
    (tester) async {
      await _loadFonts();
      final imageBytes = await _makeDemoImageBytes(tester);
      painting.debugNetworkImageHttpClientProvider = () => _DemoHttpClient(imageBytes);
      addTearDown(() {
        painting.debugNetworkImageHttpClientProvider = null;
        painting.PaintingBinding.instance.imageCache.clear();
      });
      addTearDown(tester.view.resetPhysicalSize);
      addTearDown(tester.view.resetDevicePixelRatio);
      addTearDown(tester.platformDispatcher.clearTextScaleFactorTestValue);

      Widget shotApp(AppState s, Brightness b, Widget home) {
        return AppScope(
          state: s,
          child: MaterialApp(
            debugShowCheckedModeBanner: false,
            theme: _shotTheme(Brightness.light),
            darkTheme: _shotTheme(Brightness.dark),
            themeMode: b == Brightness.dark ? ThemeMode.dark : ThemeMode.light,
            locale: const Locale('zh', 'CN'),
            supportedLocales: const [Locale('zh', 'CN')],
            localizationsDelegates: GlobalMaterialLocalizations.delegates,
            home: home,
          ),
        );
      }

      Future<AppState> buildState(FakeRadarApi api, {ThemeMode mode = ThemeMode.light}) async {
        final state = AppState(
          prefs: LocalPrefs(MemoryKeyValueStore()),
          baseUrl: 'https://radar.zichuanlan.top',
          apiFactory: (_, _) => api,
          sessionFactory: (_) => MemorySessionCookieStore('demo'),
          pushHost: NoopPushNotificationHost(),
        );
        await state.start();
        await state.setThemeMode(mode);
        addTearDown(state.dispose);
        return state;
      }

      void phoneSize({double width = 390, double height = 844}) {
        tester.view.physicalSize = Size(width * 2, height * 2);
        tester.view.devicePixelRatio = 2.0;
      }

      // 1) feed-tile-light.png & 2) feed-tile-dark.png
      phoneSize();
      final feedLightKey = GlobalKey();
      final lightApi = FakeRadarApi(items: _richItems());
      final lightState = await buildState(lightApi);
      await tester.pumpWidget(RepaintBoundary(key: feedLightKey, child: shotApp(lightState, Brightness.light, const AppShell())));
      await tester.pumpAndSettle();
      await _capture(tester, feedLightKey, outDir!, 'feed-tile-light.png');

      final feedDarkKey = GlobalKey();
      final darkApi = FakeRadarApi(items: _richItems())..loggedIn = true;
      final darkState = await buildState(darkApi, mode: ThemeMode.dark);
      await tester.pumpWidget(RepaintBoundary(key: feedDarkKey, child: shotApp(darkState, Brightness.dark, const AppShell())));
      await tester.pumpAndSettle();
      await _capture(tester, feedDarkKey, outDir, 'feed-tile-dark.png');

      // 3) feed-new-items-pill.png（阅读中收到 3 条新福利，不顶走原列表）
      final pillKey = GlobalKey();
      await tester.pumpWidget(RepaintBoundary(key: pillKey, child: shotApp(lightState, Brightness.light, const AppShell())));
      await tester.pumpAndSettle();
      final feedList = tester.widget<ListView>(
        find.byWidgetPredicate((w) => w is ListView && w.scrollDirection == Axis.vertical && w.controller != null).first,
      );
      feedList.controller!.jumpTo(260);
      await tester.pumpAndSettle();
      final beforeFirstId = tester.widgetList<ItemTile>(find.byType(ItemTile)).first.item.id;
      for (var i = 101; i <= 103; i++) {
        lightState.emitPushNewItemForTest(PushItem(id: i, title: '刚推送的新福利 $i'));
        await tester.pump();
      }
      await tester.pumpAndSettle();
      expect(find.text('↑ 3 条新福利'), findsOneWidget);
      expect(tester.widgetList<ItemTile>(find.byType(ItemTile)).first.item.id, beforeFirstId);
      await _capture(tester, pillKey, outDir, 'feed-new-items-pill.png');

      // 4) detail-code-first-light.png（兑换码在封面图上方、首屏可见，AI 结论露出）
      final detailItem = _richItems().first;
      final detailApi = FakeRadarApi(items: [detailItem])..details[detailItem.id] = detailItem;
      final detailState = await buildState(detailApi);
      final detailKey = GlobalKey();
      await tester.pumpWidget(
        RepaintBoundary(
          key: detailKey,
          child: shotApp(
            detailState,
            Brightness.light,
            ItemDetailPage(item: detailItem, onChanged: (_, {removed = false, restored = false}) {}),
          ),
        ),
      );
      await tester.runAsync(() => Future<void>.delayed(const Duration(milliseconds: 120)));
      await tester.pumpAndSettle();
      // 给网络图解码一点时间。
      await tester.runAsync(() => Future<void>.delayed(const Duration(milliseconds: 80)));
      await tester.pumpAndSettle();
      final codeFinder = find.byKey(const ValueKey('detail-code-0'));
      final coverFinder = find.byKey(const ValueKey('detail-cover'));
      expect(codeFinder, findsOneWidget);
      expect(coverFinder, findsOneWidget);
      expect(tester.getTopLeft(codeFinder).dy, lessThan(tester.getTopLeft(coverFinder).dy));
      expect(tester.getTopLeft(codeFinder).dy, lessThan(844));
      expect(find.textContaining('AI 判定'), findsOneWidget);
      await _capture(tester, detailKey, outDir, 'detail-code-first-light.png');

      // 5) detail-bottom-dark-scale15.png（360dp 宽 + 1.5× 字号，深色底栏上下两层）
      phoneSize(width: 360, height: 780);
      tester.platformDispatcher.textScaleFactorTestValue = 1.5;
      final detailDarkState = await buildState(FakeRadarApi(items: [detailItem])..details[detailItem.id] = detailItem, mode: ThemeMode.dark);
      final detailDarkKey = GlobalKey();
      await tester.pumpWidget(
        RepaintBoundary(
          key: detailDarkKey,
          child: shotApp(
            detailDarkState,
            Brightness.dark,
            ItemDetailPage(item: detailItem, onChanged: (_, {removed = false, restored = false}) {}),
          ),
        ),
      );
      await tester.pumpAndSettle();
      expect(tester.takeException(), isNull, reason: '360dp + 1.5× 详情底栏不得 overflow');
      expect(find.text('打开原帖领取'), findsOneWidget);
      await _capture(tester, detailDarkKey, outDir, 'detail-bottom-dark-scale15.png');
      tester.platformDispatcher.clearTextScaleFactorTestValue();

      // 6) push-settings-step1-folded-light.png
      phoneSize();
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
      final pushState = await buildState(pushApi);
      final pushFoldedKey = GlobalKey();
      await tester.pumpWidget(
        RepaintBoundary(key: pushFoldedKey, child: shotApp(pushState, Brightness.light, const PushSettingsPage())),
      );
      await tester.pumpAndSettle();
      expect(find.text('① 渠道与测试'), findsOneWidget);
      expect(find.text('发送测试推送'), findsOneWidget);
      expect(find.text('② 开启本机提醒'), findsOneWidget);
      expect(find.text('③ 接收范围'), findsOneWidget);
      expect(find.text('使用说明与更多操作'), findsOneWidget);
      await _capture(tester, pushFoldedKey, outDir, 'push-settings-step1-folded-light.png');

      // 7) push-settings-expanded-dark.png
      final pushDarkState = await buildState(pushApi, mode: ThemeMode.dark);
      final pushExpandedKey = GlobalKey();
      await tester.pumpWidget(
        RepaintBoundary(key: pushExpandedKey, child: shotApp(pushDarkState, Brightness.dark, const PushSettingsPage())),
      );
      await tester.pumpAndSettle();
      await tester.tap(find.text('③ 接收范围'));
      await tester.pumpAndSettle();
      await tester.ensureVisible(find.byType(Slider));
      await tester.pumpAndSettle();
      await _capture(tester, pushExpandedKey, outDir, 'push-settings-expanded-dark.png');

      // 8) search-inapp-light.png
      final searchApi = FakeRadarApi(items: _richItems());
      final searchState = await buildState(searchApi);
      final searchKey = GlobalKey();
      await tester.pumpWidget(
        RepaintBoundary(key: searchKey, child: shotApp(searchState, Brightness.light, const AppShell(initialIndex: 2))),
      );
      await tester.pumpAndSettle();
      await tester.enterText(find.byType(TextField).first, '大会员');
      await tester.pump(const Duration(milliseconds: 450));
      await tester.pumpAndSettle();
      expect(find.text('站内'), findsOneWidget);
      expect(find.text('外部'), findsOneWidget);
      expect(find.byType(ItemTile), findsWidgets);
      await _capture(tester, searchKey, outDir, 'search-inapp-light.png');

      // 9) curated-firstscreen-light.png
      final curatedApi = FakeRadarApi(items: _richItems())
        ..hotReport = HotReport(
          windowHours: 24,
          scope: 'all',
          scanned: 128,
          rawScanned: 420,
          words: const [
            HotWord(word: 'Epic喜加一', count: 12),
            HotWord(word: '大会员', count: 9),
            HotWord(word: 'JetBrains', count: 7),
            HotWord(word: '阿里云盘', count: 6),
            HotWord(word: '兑换码', count: 5),
            HotWord(word: '学生包', count: 4),
          ],
          top: [
            for (var i = 0; i < 6; i++)
              HotTopItem(
                id: i + 1,
                title: _richItems()[i].title,
                sourceId: _richItems()[i].sourceId,
                url: _richItems()[i].url!,
                category: _richItems()[i].category,
                kind: _richItems()[i].kind,
                obtain: _richItems()[i].obtain,
                score: _richItems()[i].score ?? 80,
              ),
          ],
        );
      final curatedState = await buildState(curatedApi);
      final curatedKey = GlobalKey();
      await tester.pumpWidget(
        RepaintBoundary(key: curatedKey, child: shotApp(curatedState, Brightness.light, const AppShell(initialIndex: 1))),
      );
      await tester.pumpAndSettle();
      expect(tester.getBottomLeft(find.byType(ItemTile).at(1)).dy, lessThanOrEqualTo(844));
      await _capture(tester, curatedKey, outDir, 'curated-firstscreen-light.png');
    },
  );
}
