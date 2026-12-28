import 'dart:convert';
import 'package:crypto/crypto.dart';
import 'package:flutter_test/flutter_test.dart';
import 'package:material_ui/material_ui.dart';
import 'package:radar/api.dart';
import 'package:radar/app_state.dart';
import 'package:radar/auth_links.dart';
import 'package:radar/main.dart';
import 'package:radar/models.dart';
import 'package:radar/pages/change_password_page.dart';
import 'package:radar/pages/login_page.dart';
import 'package:radar/push_notifications.dart';
import 'package:radar/storage.dart';
import 'package:radar/widgets/error_view.dart';

import 'support/fake_api.dart';
import 'support/fake_links.dart';

class _CountingFakeApi extends FakeRadarApi {
  int bootstrapCalls = 0;

  @override
  Future<SiteBootstrap> bootstrap() {
    bootstrapCalls += 1;
    return super.bootstrap();
  }
}

String _challengeOf(String verifier) =>
    base64Url.encode(sha256.convert(utf8.encode(verifier)).bytes).replaceAll('=', '');

void main() {
  group('Wave 1 · 接口地址弹窗与登录页入口', () {
    testWidgets('初始化失败页打开 BaseUrlDialog 不抛异常，非法地址拦截、合法地址保存并刷新 bootstrap', (tester) async {
      final api = _CountingFakeApi()..bootstrapError = 'offline';
      final sessions = <String, MemorySessionCookieStore>{};
      final state = AppState(
        prefs: LocalPrefs(MemoryKeyValueStore()),
        baseUrl: 'http://a.test',
        apiFactory: (_, _) => api,
        sessionFactory: (key) => sessions.putIfAbsent(key, MemorySessionCookieStore.new),
        verifierFactory: (_) => MemoryPkceVerifierStore(),
        pushHost: NoopPushNotificationHost(),
      );
      await tester.pumpWidget(RadarApp(state: state));
      await tester.pumpAndSettle();

      expect(find.text('初始化失败'), findsOneWidget);
      await tester.tap(find.text('修改接口地址'));
      await tester.pumpAndSettle();
      expect(tester.takeException(), isNull, reason: 'BaseUrlDialog initState 不再抛 LateInitializationError');
      expect(find.byType(BaseUrlDialog), findsOneWidget);

      final field = find.descendant(of: find.byType(BaseUrlDialog), matching: find.byType(TextField));
      await tester.enterText(field, 'not-a-valid-url');
      await tester.tap(find.text('保存并重载'));
      await tester.pumpAndSettle();
      expect(find.textContaining('请输入合法的接口地址'), findsOneWidget);
      expect(state.baseUrl, 'http://a.test');
      expect(find.byType(BaseUrlDialog), findsOneWidget, reason: '非法地址不关闭弹窗');

      api.bootstrapError = null;
      await tester.enterText(field, 'http://192.168.1.50:8788/');
      await tester.tap(find.text('保存并重载'));
      await tester.pumpAndSettle();
      expect(tester.takeException(), isNull);
      expect(state.baseUrl, 'http://192.168.1.50:8788');
      expect(find.byType(BaseUrlDialog), findsNothing);
      expect(api.bootstrapCalls, greaterThan(1), reason: '换地址后重新拉了 bootstrap');
      expect(await state.prefs.readBaseUrl(), 'http://192.168.1.50:8788');
    });

    testWidgets('登录页底部接口地址入口在登录墙场景可点可改（热区 >=44dp）', (tester) async {
      final api = _CountingFakeApi()..loginWall = true;
      final state = AppState(
        prefs: LocalPrefs(MemoryKeyValueStore()),
        baseUrl: 'http://wall.test',
        apiFactory: (_, _) => api,
        sessionFactory: (_) => MemorySessionCookieStore(),
        verifierFactory: (_) => MemoryPkceVerifierStore(),
        pushHost: NoopPushNotificationHost(),
      );
      await state.start();
      expect(state.loginRequired, isTrue);

      await tester.pumpWidget(
        AppScope(
          state: state,
          child: const MaterialApp(home: LoginPage()),
        ),
      );
      await tester.pumpAndSettle();

      final entry = find.textContaining('接口地址：');
      expect(entry, findsOneWidget);
      final size = tester.getSize(find.ancestor(of: entry, matching: find.byType(TextButton)));
      expect(size.height, greaterThanOrEqualTo(44));

      await tester.ensureVisible(entry);
      await tester.tap(entry);
      await tester.pumpAndSettle();
      expect(tester.takeException(), isNull);
      expect(find.byType(BaseUrlDialog), findsOneWidget);

      final callsBefore = api.bootstrapCalls;
      await tester.enterText(
        find.descendant(of: find.byType(BaseUrlDialog), matching: find.byType(TextField)),
        'http://127.0.0.1:8788',
      );
      await tester.tap(find.text('保存并重载'));
      await tester.pumpAndSettle();

      expect(tester.takeException(), isNull);
      expect(state.baseUrl, 'http://127.0.0.1:8788');
      expect(api.bootstrapCalls, greaterThan(callsBefore), reason: '登录页改地址后 AppState 重新拉取 bootstrap');
    });
  });

  group('Wave 1 · 密码显隐与 autofillHints', () {
    testWidgets('登录页密码眼睛切换 obscureText、保持焦点并带正确 autofillHints', (tester) async {
      final api = FakeRadarApi();
      final state = AppState(
        prefs: LocalPrefs(MemoryKeyValueStore()),
        baseUrl: 'http://radar.test',
        apiFactory: (_, _) => api,
        sessionFactory: (_) => MemorySessionCookieStore(),
        verifierFactory: (_) => MemoryPkceVerifierStore(),
        pushHost: NoopPushNotificationHost(),
      );
      await state.start();
      await tester.pumpWidget(AppScope(state: state, child: const MaterialApp(home: LoginPage())));
      await tester.pumpAndSettle();

      final usernameField = tester.widget<TextField>(find.byType(TextField).at(0));
      expect(usernameField.autofillHints, contains(AutofillHints.username));

      expect(tester.widget<TextField>(find.byType(TextField).at(1)).obscureText, isTrue);
      expect(tester.widget<TextField>(find.byType(TextField).at(1)).autofillHints, contains(AutofillHints.password));

      await tester.tap(find.byType(TextField).at(1));
      await tester.pump();
      expect(tester.widget<TextField>(find.byType(TextField).at(1)).focusNode!.hasFocus, isTrue);

      await tester.tap(find.byTooltip('显示密码'));
      await tester.pump();
      final shown = tester.widget<TextField>(find.byType(TextField).at(1));
      expect(shown.obscureText, isFalse);
      expect(shown.focusNode!.hasFocus, isTrue, reason: '点眼睛后密码框焦点保持');
      expect(find.byTooltip('隐藏密码'), findsOneWidget);
      expect(find.bySemanticsLabel('隐藏密码'), findsWidgets);

      await tester.tap(find.byTooltip('隐藏密码'));
      await tester.pump();
      expect(tester.widget<TextField>(find.byType(TextField).at(1)).obscureText, isTrue);
      expect(tester.takeException(), isNull);
    });

    testWidgets('修改密码页三个密码框各自显隐、保持焦点与 autofillHints', (tester) async {
      final api = FakeRadarApi()..loggedIn = true;
      final state = AppState(
        prefs: LocalPrefs(MemoryKeyValueStore()),
        baseUrl: 'http://radar.test',
        apiFactory: (_, _) => api,
        sessionFactory: (_) => MemorySessionCookieStore('sid'),
        pushHost: NoopPushNotificationHost(),
      );
      await state.start();
      await tester.pumpWidget(AppScope(state: state, child: const MaterialApp(home: ChangePasswordPage())));
      await tester.pumpAndSettle();

      for (var i = 0; i < 3; i += 1) {
        expect(tester.widget<TextField>(find.byType(TextField).at(i)).obscureText, isTrue);
      }
      expect(tester.widget<TextField>(find.byType(TextField).at(0)).autofillHints, contains(AutofillHints.password));
      expect(tester.widget<TextField>(find.byType(TextField).at(1)).autofillHints, contains(AutofillHints.newPassword));
      expect(tester.widget<TextField>(find.byType(TextField).at(2)).autofillHints, contains(AutofillHints.newPassword));

      await tester.tap(find.byType(TextField).at(0));
      await tester.pump();
      await tester.tap(find.byTooltip('显示密码').at(0));
      await tester.pump();
      expect(tester.widget<TextField>(find.byType(TextField).at(0)).obscureText, isFalse);
      expect(tester.widget<TextField>(find.byType(TextField).at(0)).focusNode!.hasFocus, isTrue);
      expect(tester.widget<TextField>(find.byType(TextField).at(1)).obscureText, isTrue, reason: '互不影响');

      await tester.tap(find.byTooltip('显示密码').at(0)); // 第二个密码框
      await tester.pump();
      await tester.tap(find.byTooltip('显示密码').at(0)); // 第三个密码框
      await tester.pump();
      for (var i = 0; i < 3; i += 1) {
        expect(tester.widget<TextField>(find.byType(TextField).at(i)).obscureText, isFalse);
      }
      expect(find.byTooltip('隐藏密码'), findsNWidgets(3));
    });
  });

  group('Wave 1 · OAuth 取消提示与 PKCE 凭据清理', () {
    Future<(AppState, MemoryPkceVerifierStore)> pumpOAuth(
      WidgetTester tester,
      FakeRadarApi api, {
      FakeAuthLinkSource? links,
    }) async {
      final verifiers = MemoryPkceVerifierStore();
      final state = AppState(
        prefs: LocalPrefs(MemoryKeyValueStore()),
        baseUrl: 'http://radar.test',
        apiFactory: (_, _) => api,
        sessionFactory: (_) => MemorySessionCookieStore(),
        verifierFactory: (_) => verifiers,
        pushHost: NoopPushNotificationHost(),
      );
      await state.start();
      await tester.pumpWidget(
        AppScope(
          state: state,
          child: MaterialApp(
            home: LoginPage(
              links: links ?? FakeAuthLinkSource(),
              openUrl: (_) async => true,
            ),
          ),
        ),
      );
      await tester.pumpAndSettle();
      return (state, verifiers);
    }

    testWidgets('用户点取消：给中性提示不显示红色「登录失败：」，verifier 已清除', (tester) async {
      final api = FakeRadarApi()..oauthConfigured = true;
      final (_, verifiers) = await pumpOAuth(tester, api);

      await tester.tap(find.text('用 LINUX DO 登录'));
      await tester.pump();
      expect(find.widgetWithText(TextButton, '取消'), findsOneWidget);
      await tester.tap(find.widgetWithText(TextButton, '取消'));
      await tester.pumpAndSettle();
      expect(find.text('登录失败：'), findsNothing);
      expect(find.text('已取消第三方登录。'), findsOneWidget);
      expect(await verifiers.take(), isNull, reason: '取消后 verifier 已清出存储');
      expect(api.exchangedCodes, isEmpty);
    });

    testWidgets('回调 error=login-failed（浏览器里取消）不显示红色登录失败，verifier 清理', (tester) async {
      final api = FakeRadarApi()..oauthConfigured = true;
      final links = FakeAuthLinkSource([Uri.parse('radar://auth/callback?error=login-failed')]);
      final (_, verifiers) = await pumpOAuth(tester, api, links: links);

      await tester.tap(find.text('用 LINUX DO 登录'));
      await tester.pump();
      tester.binding.handleAppLifecycleStateChanged(AppLifecycleState.resumed);
      await tester.pumpAndSettle();

      expect(find.text('登录失败：'), findsNothing);
      expect(find.textContaining('授权没有完成'), findsOneWidget);
      expect(await verifiers.take(), isNull);
    });

    test('cancelThirdPartyLogin 后迟到的回调兑换被拦截（兑换调用 0 次）', () async {
      final api = FakeRadarApi();
      final verifiers = MemoryPkceVerifierStore();
      final state = AppState(
        prefs: LocalPrefs(MemoryKeyValueStore()),
        baseUrl: 'http://radar.test',
        apiFactory: (_, _) => api,
        sessionFactory: (_) => MemorySessionCookieStore(),
        verifierFactory: (_) => verifiers,
        pushHost: NoopPushNotificationHost(),
      );
      await state.start();
      await state.beginThirdPartyLogin('linuxdo');
      await state.cancelThirdPartyLogin();
      expect(await verifiers.take(), isNull);

      await expectLater(state.completeThirdPartyLogin('late-code'), throwsA(isA<ApiFailure>()));
      expect(api.exchangedCodes, isEmpty, reason: '取消后迟到 deep link 不能发起兑换请求');
    });

    testWidgets('3 分钟超时路径同样清掉 verifier，超时后不兑换', (tester) async {
      final api = FakeRadarApi()..oauthConfigured = true;
      final (_, verifiers) = await pumpOAuth(tester, api);

      await tester.tap(find.text('用 LINUX DO 登录'));
      await tester.pump();
      await tester.pump(const Duration(minutes: 3, seconds: 1));
      await tester.pumpAndSettle();

      expect(find.textContaining('授权超时'), findsOneWidget);
      expect(find.text('登录失败：'), findsNothing);
      expect(await verifiers.take(), isNull);
      expect(api.exchangedCodes, isEmpty);
    });

    test('连续两次 beginThirdPartyLogin：后一次胜出，只有后一个 challenge 对应 verifier 能兑换', () async {
      final api = FakeRadarApi();
      final verifiers = MemoryPkceVerifierStore();
      final state = AppState(
        prefs: LocalPrefs(MemoryKeyValueStore()),
        baseUrl: 'http://radar.test',
        apiFactory: (_, _) => api,
        sessionFactory: (_) => MemorySessionCookieStore(),
        verifierFactory: (_) => verifiers,
        pushHost: NoopPushNotificationHost(),
      );
      await state.start();
      final url1 = Uri.parse(await state.beginThirdPartyLogin('linuxdo'));
      final url2 = Uri.parse(await state.beginThirdPartyLogin('linuxdo'));
      final challenge1 = url1.queryParameters['challenge'];
      final challenge2 = url2.queryParameters['challenge'];
      expect(challenge2, isNot(challenge1));

      await state.completeThirdPartyLogin('second-code');
      expect(api.exchangedVerifiers, hasLength(1));
      expect(_challengeOf(api.exchangedVerifiers.single), challenge2);
      expect(_challengeOf(api.exchangedVerifiers.single), isNot(challenge1));
      expect(state.isLoggedIn, isTrue);
    });
  });
}
