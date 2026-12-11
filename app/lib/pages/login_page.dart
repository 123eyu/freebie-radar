import 'dart:async';

import 'package:material_ui/material_ui.dart';
import 'package:url_launcher/url_launcher.dart';

import '../api.dart';
import '../app_state.dart';
import '../auth_links.dart';
import '../design/tokens.dart';

/// 登录页：LINUX DO / GitHub 两个第三方入口 + 本站账号密码。
///
/// 服务端只做登录不做注册（本地账号由站长在后台创建，OAuth 新用户走邀请码/名额准入），
/// 密码只跟着这一次请求走，不落盘。
///
/// 第三方登录为什么要绕一圈浏览器：OAuth 的授权页必须由第三方域名承载，App 内嵌
/// WebView 拿 token 既过不了应用商店审核，也会把用户凭据暴露给 App 进程。所以这里
/// 用系统浏览器打开授权入口，服务端回调成功后 302 回 `radar://auth/callback`，
/// App 拿一次性交接码换会话 Cookie（见 `src/server/auth.ts` 的 `/api/auth/app/exchange`）。
class LoginPage extends StatefulWidget {
  const LoginPage({super.key, this.links, this.openUrl});

  /// 测试注入：deep link 来源。为空时用平台通道。
  final AuthLinkSource? links;

  /// 测试注入：打开浏览器的动作。返回 false 表示没打开。
  final Future<bool> Function(Uri uri)? openUrl;

  @override
  State<LoginPage> createState() => _LoginPageState();
}

class _LoginPageState extends State<LoginPage> with WidgetsBindingObserver {
  /// 授权超时：超过这个时间没收到回调就放弃等待（浏览器被切走、页面卡住都算）。
  static const _callbackTimeout = Duration(minutes: 3);
  static const _providers = <String, String>{'linuxdo': 'LINUX DO', 'github': 'GitHub'};

  final _username = TextEditingController();
  final _password = TextEditingController();
  bool _submitting = false;
  String? _error;

  /// 正在等哪个渠道的回调；为空表示没有进行中的第三方登录。
  String? _awaiting;
  Timer? _timeout;
  bool _polling = false;

  AuthLinkSource get _links => widget.links ?? const PlatformAuthLinkSource();

  @override
  void initState() {
    super.initState();
    WidgetsBinding.instance.addObserver(this);
  }

  @override
  void dispose() {
    WidgetsBinding.instance.removeObserver(this);
    _timeout?.cancel();
    _username.dispose();
    _password.dispose();
    super.dispose();
  }

  @override
  void didChangeAppLifecycleState(AppLifecycleState state) {
    // 从浏览器回到 App 的瞬间取一次，别等用户手动点刷新。
    if (state == AppLifecycleState.resumed) unawaited(_pollPendingLink());
  }

  Future<void> _submit() async {
    if (_submitting) return;
    final username = _username.text.trim();
    final password = _password.text;
    if (username.isEmpty || password.isEmpty) {
      setState(() => _error = '请输入用户名与密码');
      return;
    }
    final state = AppScope.read(context);
    setState(() {
      _submitting = true;
      _error = null;
    });
    try {
      await state.login(username, password);
      if (!mounted) return;
      Navigator.of(context).pop(true);
    } on ApiFailure catch (error) {
      if (!mounted) return;
      setState(() => _error = error.message);
    } finally {
      if (mounted) setState(() => _submitting = false);
    }
  }

  Future<bool> _openInBrowser(Uri uri) => launchUrl(uri, mode: LaunchMode.externalApplication);

  Future<void> _startThirdParty(String provider) async {
    if (_submitting || _awaiting != null) return;
    final state = AppScope.read(context);
    final opener = widget.openUrl ?? _openInBrowser;

    // 「正在发起授权」必须在**第一个 await 之前**同步置位：
    // 连点两个入口时，第二次点击要在这里就被挡住。否则两次各自生成 verifier 落盘，
    // 存储里只剩最后一个，先回来的那条授权会因为 verifier 对不上被服务端拒掉，
    // 用户看到的是莫名其妙的「登录失败」。
    setState(() {
      _error = null;
      _awaiting = provider;
    });

    // PKCE：先让 AppState 生成 verifier 并落盘，再拿它算出的 challenge 去开浏览器
    final String url;
    try {
      url = await state.beginThirdPartyLogin(provider);
    } on ApiFailure catch (error) {
      if (!mounted) return;
      // 凭据没存成 / 地址没拼出来：把状态放回去，让用户能重试
      setState(() {
        _awaiting = null;
        _error = error.message;
      });
      return;
    }
    // 等落盘期间用户点了「取消」：凭据已经写好，但不要再把浏览器拉起来
    if (!mounted || _awaiting != provider) return;

    _timeout?.cancel();
    _timeout = Timer(_callbackTimeout, () {
      if (!mounted || _awaiting == null) return;
      setState(() {
        _awaiting = null;
        _error = '授权超时：3 分钟内没有收到回调，请重新登录。';
      });
    });

    final opened = await opener(Uri.parse(url));
    if (!mounted || _awaiting == null) return;
    if (!opened) {
      _timeout?.cancel();
      setState(() {
        _awaiting = null;
        _error = '打不开浏览器：请检查系统里是否装了浏览器，或改用账号密码登录。';
      });
    }
  }

  /// 取一次 deep link。刚回到前台时系统可能还没把 Intent 交过来，所以轮询几次；
  /// 都没拿到就按「取消了」处理——继续假装在等会让用户一直看转圈。
  Future<void> _pollPendingLink() async {
    if (_awaiting == null || _polling) return;
    _polling = true;
    try {
      for (var attempt = 0; attempt < 5; attempt += 1) {
        final link = await _links.takePending();
        if (link != null) {
          await _handleCallback(link);
          return;
        }
        await Future<void>.delayed(const Duration(milliseconds: 200));
        if (!mounted || _awaiting == null) return;
      }
      if (!mounted || _awaiting == null) return;
      _timeout?.cancel();
      setState(() {
        _awaiting = null;
        _error = '已取消第三方登录：没有收到授权结果。';
      });
    } on ApiFailure catch (error) {
      _timeout?.cancel();
      if (!mounted) return;
      setState(() {
        _awaiting = null;
        _error = error.message;
      });
    } finally {
      _polling = false;
    }
  }

  Future<void> _handleCallback(Uri link) async {
    final callback = parseAuthCallback(link);
    if (callback == null) return;
    final state = AppScope.read(context);

    if (!callback.hasCode) {
      _timeout?.cancel();
      if (!mounted) return;
      setState(() {
        _awaiting = null;
        _error = describeAuthError(callback.error ?? 'login-failed', minTrustLevel: state.minTrustLevel);
      });
      return;
    }

    try {
      await state.completeThirdPartyLogin(callback.code!);
      _timeout?.cancel();
      if (!mounted) return;
      Navigator.of(context).pop(true);
    } on ApiFailure catch (error) {
      _timeout?.cancel();
      if (!mounted) return;
      setState(() {
        _awaiting = null;
        _error = error.message;
      });
    }
  }

  void _cancelPending() {
    _timeout?.cancel();
    setState(() {
      _awaiting = null;
      _error = '已取消第三方登录。';
    });
  }

  @override
  Widget build(BuildContext context) {
    final theme = Theme.of(context);
    final state = AppScope.of(context);
    final enabled = state.loginEnabled;
    final bootstrap = state.bootstrap;
    final providers = <String>[
      if (bootstrap?.oauthConfigured ?? false) 'linuxdo',
      if (bootstrap?.githubConfigured ?? false) 'github',
    ];
    final busy = _awaiting != null;

    return Scaffold(
      appBar: AppBar(title: const Text('登录')),
      body: ListView(
        padding: const EdgeInsets.fromLTRB(20, 16, 20, 32),
        children: [
          Text('登录后可以跨设备同步', style: theme.textTheme.titleMedium),
          const SizedBox(height: 6),
          Text(
            '收藏、已读、关闭都会记在账号上；不登录也能浏览，已读只存在这台设备里。',
            style: theme.textTheme.bodyMedium?.copyWith(color: theme.colorScheme.onSurfaceVariant),
          ),
          const SizedBox(height: 22),
          if (!enabled)
            Card(
              color: theme.colorScheme.surfaceContainerHighest,
              child: Padding(
                padding: const EdgeInsets.all(14),
                child: Text('站点当前已关闭登录，无法在这里登录。', style: theme.textTheme.bodyMedium),
              ),
            )
          else ...[
            if (providers.isNotEmpty) ...[
              Text(
                '第三方账号（和网站同一个登录态）',
                style: theme.textTheme.labelLarge?.copyWith(color: theme.colorScheme.onSurfaceVariant),
              ),
              const SizedBox(height: 10),
              for (final provider in providers) ...[
                OutlinedButton.icon(
                  onPressed: busy || _submitting ? null : () => _startThirdParty(provider),
                  icon: Icon(
                    provider == 'github' ? Icons.code : Icons.forum_outlined,
                    size: 20,
                  ),
                  label: Text('用 ${_providers[provider]} 登录'),
                ),
                const SizedBox(height: 8),
              ],
              const SizedBox(height: 12),
              Row(
                children: [
                  const Expanded(child: Divider()),
                  Padding(
                    padding: const EdgeInsets.symmetric(horizontal: 12),
                    child: Text(
                      '或者用账号密码',
                      style: theme.textTheme.bodySmall?.copyWith(color: theme.colorScheme.onSurfaceVariant),
                    ),
                  ),
                  const Expanded(child: Divider()),
                ],
              ),
              const SizedBox(height: 14),
            ] else
              Padding(
                padding: const EdgeInsets.only(bottom: 16),
                child: Text(
                  '这个站点没有开启第三方登录，请用账号密码登录。',
                  style: theme.textTheme.bodyMedium?.copyWith(color: theme.colorScheme.onSurfaceVariant),
                ),
              ),
            TextField(
              controller: _username,
              autocorrect: false,
              enableSuggestions: false,
              textInputAction: TextInputAction.next,
              decoration: const InputDecoration(labelText: '用户名', border: OutlineInputBorder()),
            ),
            const SizedBox(height: 14),
            TextField(
              controller: _password,
              obscureText: true,
              autocorrect: false,
              enableSuggestions: false,
              textInputAction: TextInputAction.done,
              onSubmitted: (_) => _submit(),
              decoration: const InputDecoration(labelText: '密码', border: OutlineInputBorder()),
            ),
            const SizedBox(height: 20),
            FilledButton(
              onPressed: _submitting || busy ? null : _submit,
              child: _submitting
                  ? const SizedBox(width: 18, height: 18, child: CircularProgressIndicator(strokeWidth: 2))
                  : const Text('登录'),
            ),
          ],
          if (busy) ...[
            const SizedBox(height: 18),
            Card(
              color: theme.colorScheme.surfaceContainerHighest,
              child: Padding(
                padding: const EdgeInsets.fromLTRB(14, 10, 6, 10),
                child: Row(
                  children: [
                    const SizedBox(width: 16, height: 16, child: CircularProgressIndicator(strokeWidth: 2)),
                    const SizedBox(width: 12),
                    Expanded(
                      child: Text(
                        '正在等浏览器里完成 ${_providers[_awaiting]} 授权…\n授权完会自动回到 App。',
                        style: theme.textTheme.bodyMedium,
                      ),
                    ),
                    TextButton(onPressed: _cancelPending, child: const Text('取消')),
                  ],
                ),
              ),
            ),
          ],
          if (_error != null) ...[
            const SizedBox(height: 18),
            Text('登录失败：', style: theme.textTheme.bodySmall?.copyWith(color: theme.colorScheme.error)),
            const SizedBox(height: 6),
            Container(
              width: double.infinity,
              padding: const EdgeInsets.all(12),
              decoration: BoxDecoration(
                color: theme.colorScheme.surfaceContainerHighest,
                borderRadius: AppRadius.lgAll,
              ),
              child: SelectableText(
                _error!,
                style: theme.textTheme.bodyMedium,
              ),
            ),
          ],
          const SizedBox(height: 24),
          Text(
            '接口地址：${state.baseUrl}',
            style: theme.textTheme.bodySmall?.copyWith(color: theme.colorScheme.onSurfaceVariant),
          ),
        ],
      ),
    );
  }
}
