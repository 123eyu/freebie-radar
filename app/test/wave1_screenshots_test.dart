import 'dart:io';
import 'dart:ui' as ui;

import 'package:flutter/rendering.dart';
import 'package:flutter/services.dart';
import 'package:flutter_test/flutter_test.dart';
import 'package:material_ui/material_ui.dart';
import 'package:radar/api.dart';
import 'package:radar/app_state.dart';
import 'package:radar/pages/login_page.dart';
import 'package:radar/push_notifications.dart';
import 'package:radar/storage.dart';
import 'package:radar/theme.dart';

import 'support/fake_api.dart';

/// 仅在设置环境变量 `WAVE1_SHOTS_DIR` 时渲染 Wave 1 截图到指定仓库外目录。
Future<void> _loadFonts() async {
  final regular = File(r'C:\Windows\Fonts\Deng.ttf');
  if (regular.existsSync()) {
    final bytes = regular.readAsBytesSync();
    for (final family in ['Ahem', 'FlutterTest', 'Roboto', '.SF UI Text', 'Segoe UI', 'Arial', 'sans-serif', 'monospace']) {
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

Future<void> _capture(WidgetTester tester, GlobalKey key, String dir, String fileName) async {
  await tester.pumpAndSettle();
  expect(tester.takeException(), isNull, reason: '$fileName 渲染不得有溢出或异常');
  await tester.runAsync(() async {
    final boundary = key.currentContext!.findRenderObject()! as RenderRepaintBoundary;
    final image = await boundary.toImage(pixelRatio: 2.0);
    final byteData = await image.toByteData(format: ui.ImageByteFormat.png);
    final file = File('$dir/$fileName');
    await file.parent.create(recursive: true);
    await file.writeAsBytes(byteData!.buffer.asUint8List());
    image.dispose();
  });
}

void main() {
  final outDir = Platform.environment['WAVE1_SHOTS_DIR'];
  testWidgets(
    '渲染 Wave 1 登录与接口地址弹窗截图',
    skip: outDir == null || outDir.isEmpty,
    (tester) async {
      await _loadFonts();

      Future<void> pumpLogin({
        required GlobalKey key,
        required AppState state,
        required Brightness brightness,
        Size logicalSize = const Size(390, 844),
        double textScale = 1.0,
      }) async {
        tester.view.physicalSize = Size(logicalSize.width * 2, logicalSize.height * 2);
        tester.view.devicePixelRatio = 2.0;
        await tester.pumpWidget(
          RepaintBoundary(
            key: key,
            child: AppScope(
              state: state,
              child: MaterialApp(
                debugShowCheckedModeBanner: false,
                theme: buildTheme(Brightness.light).copyWith(
                  dialogTheme: buildTheme(Brightness.light).dialogTheme.copyWith(
                    contentTextStyle: const TextStyle(fontFamily: 'Roboto', fontSize: 14, height: 1.6),
                  ),
                ),
                darkTheme: buildTheme(Brightness.dark),
                themeMode: brightness == Brightness.dark ? ThemeMode.dark : ThemeMode.light,
                locale: const Locale('zh', 'CN'),
                supportedLocales: const [Locale('zh', 'CN')],
                localizationsDelegates: GlobalMaterialLocalizations.delegates,
                builder: (context, child) => MediaQuery(
                  data: MediaQuery.of(context).copyWith(textScaler: TextScaler.linear(textScale)),
                  child: DefaultTextStyle.merge(
                    style: const TextStyle(fontFamily: 'Roboto'),
                    child: child!,
                  ),
                ),
                home: const LoginPage(),
              ),
            ),
          ),
        );
        await tester.pumpAndSettle();
      }

      addTearDown(tester.view.resetPhysicalSize);
      addTearDown(tester.view.resetDevicePixelRatio);

      final api = FakeRadarApi()..loginEnabled = true;
      final state = AppState(
        prefs: LocalPrefs(MemoryKeyValueStore()),
        baseUrl: 'https://radar.zichuanlan.top',
        apiFactory: (_, _) => api,
        sessionFactory: (_) => MemorySessionCookieStore(),
        pushHost: NoopPushNotificationHost(),
      );
      await state.start();
      addTearDown(state.dispose);

      // 1. 登录页浅色（密码眼睛图标、可点接口地址入口）
      final shot1Key = GlobalKey();
      await pumpLogin(key: shot1Key, state: state, brightness: Brightness.light);
      await _capture(tester, shot1Key, outDir!, 'login-light.png');

      // 2. 深色 + 密码显为明文 + 接口地址入口
      await tester.enterText(find.byType(TextField).at(1), 'Radar#Demo2026');
      await tester.tap(find.byTooltip('显示密码'));
      await tester.pump();
      final shot2Key = GlobalKey();
      await pumpLogin(key: shot2Key, state: state, brightness: Brightness.dark);
      // pumpLogin 重建了 widget 树，重新输入密码并切明文
      await tester.enterText(find.byType(TextField).at(1), 'Radar#Demo2026');
      await tester.tap(find.byTooltip('显示密码'));
      await tester.pumpAndSettle();
      expect(tester.widget<TextField>(find.byType(TextField).at(1)).obscureText, isFalse);
      await _capture(tester, shot2Key, outDir, 'login-password-shown-dark.png');

      // 3. 修复后的接口地址弹窗正常打开（浅色）
      final shot3Key = GlobalKey();
      await pumpLogin(key: shot3Key, state: state, brightness: Brightness.light);
      await tester.tap(find.textContaining('接口地址：'));
      await tester.pumpAndSettle();
      expect(find.text('保存并重载'), findsOneWidget);
      expect(tester.takeException(), isNull);
      await _capture(tester, shot3Key, outDir, 'baseurl-dialog-fixed-light.png');

      // 4. 360dp 宽 + 1.5x 字号：登录页不 overflow
      final shot4Key = GlobalKey();
      await pumpLogin(key: shot4Key, state: state, brightness: Brightness.light, logicalSize: const Size(360, 844), textScale: 1.5);
      await _capture(tester, shot4Key, outDir, 'login-360-scale15.png');
    },
  );
}
