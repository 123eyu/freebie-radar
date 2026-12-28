import 'package:flutter/services.dart';
import 'package:material_ui/material_ui.dart';
import 'package:url_launcher/url_launcher.dart';

import 'design/tokens.dart';

/// 轻触反馈（列表行、卡片、频道切换）。
void hapticSelection() => HapticFeedback.selectionClick();

/// 状态动作反馈（收藏、已读、关闭、撤销）。
void hapticImpact() => HapticFeedback.lightImpact();

/// 用系统浏览器打开链接（原文/正文里的外链都走这里）。
///
/// 返回 false 表示没打开：调用方要把这件事告诉用户，
/// 不要静默失败——点了没反应比报错更难查。
Future<bool> openExternalUrl(String url) async {
  final uri = Uri.tryParse(url.trim());
  if (uri == null || !(uri.isScheme('http') || uri.isScheme('https') || uri.isScheme('mailto'))) {
    return false;
  }
  try {
    return await launchUrl(uri, mode: LaunchMode.externalApplication);
  } on Object {
    return false;
  }
}

const MethodChannel _shareChannel = MethodChannel('top.zichuanlan.radar/share');

/// 调起系统分享表发送「标题 + 原文链接」。
///
/// 返回 false 表示无法调起分享表；调用方要把这件事告诉用户，不静默失败。
Future<bool> shareItem(String title, String url) async {
  final cleanUrl = url.trim();
  if (cleanUrl.isEmpty) return false;
  try {
    return await _shareChannel.invokeMethod<bool>('share', {
          'title': title.trim(),
          'url': cleanUrl,
        }) ??
        false;
  } on PlatformException {
    return false;
  } on MissingPluginException {
    return false;
  }
}

/// 记录每个 `ScaffoldMessengerState` 当前仍在显示期的「带 Action 提示」数量。
///
/// 用 `Expando` 跟随 messenger 生命周期自动回收；用 `ScaffoldFeatureController.closed`
/// 精确追踪显隐（包括被关闭、超时、页面销毁），不靠魔法定时器猜时间。
final Expando<_ActionBarCounter> _actionCounters = Expando<_ActionBarCounter>('snackbarActionCounters');

class _ActionBarCounter {
  int active = 0;
}

_ActionBarCounter _counterFor(ScaffoldMessengerState messenger) =>
    _actionCounters[messenger] ??= _ActionBarCounter();

void _trackActionBar(ScaffoldMessengerState messenger, ScaffoldFeatureController<SnackBar, SnackBarClosedReason> controller) {
  final counter = _counterFor(messenger);
  counter.active += 1;
  controller.closed.then((_) {
    counter.active -= 1;
  }, onError: (_) {
    counter.active -= 1;
  });
}

/// 内部统一入口。
///
/// - 带 action（如撤销/去登录）：5 秒；若当前已有 action 条，只排队不 `hideCurrentSnackBar`。
/// - 普通信息：2 秒；错误：4 秒。
/// - **撤销条保护**：当前有 action 条在显示时，普通提示**绝不调用 `hideCurrentSnackBar()`**
///   （直接交给 `ScaffoldMessenger` 原生队列，排在撤销条结束后再显示），避免「撤销」被顶掉。
/// - 无 action 条时普通提示直接替换上一条普通提示，连续操作时屏幕只留最新一条。
void _showBar(
  ScaffoldMessengerState messenger, {
  required String message,
  SnackBarAction? action,
  bool isError = false,
}) {
  final counter = _counterFor(messenger);
  final hasActiveAction = counter.active > 0;
  if (!hasActiveAction) messenger.hideCurrentSnackBar();

  final duration = action != null
      ? const Duration(seconds: 5)
      : (isError ? const Duration(seconds: 4) : const Duration(seconds: 2));
  final bar = SnackBar(
    content: action != null
        ? Text(message)
        : SelectableText(message, maxLines: 6, style: AppType.body),
    action: action,
    duration: duration,
  );
  final controller = messenger.showSnackBar(bar);
  if (action != null) _trackActionBar(messenger, controller);
}

/// 提示「这个动作需要登录」，并给一个直达登录页的按钮。
void showLoginPrompt(BuildContext context, {required String action, required VoidCallback onLogin}) {
  _showBar(
    ScaffoldMessenger.of(context),
    message: '$action需要登录',
    action: SnackBarAction(label: '去登录', onPressed: onLogin),
  );
}

/// 可撤销操作后的提示：弹一条带「撤销」按钮的 SnackBar（5 秒）。
/// 需要「先关页面再弹提示」时用：先把 messenger 抓在手里，pop 之后再调用。
void showUndoMessageOn(ScaffoldMessengerState messenger, String message, VoidCallback onUndo) {
  // 新产生的可撤销动作优先级最高：直接顶掉旧提示（若旧的是撤销条则由用户新动作接替）。
  messenger.hideCurrentSnackBar();
  final controller = messenger.showSnackBar(
    SnackBar(
      content: Text(message),
      action: SnackBarAction(label: '撤销', onPressed: onUndo),
      duration: const Duration(seconds: 5),
    ),
  );
  _trackActionBar(messenger, controller);
}

/// 把一条原文弹出来（错误原文、操作成功提示都走它）。
///
/// 普通信息停 2 秒、`isError: true` 停 4 秒；文字用 `AppType.body`（非等宽字体），
/// 颜色由 `SnackBarThemeData` 的 `contentTextStyle`（onSnackbarBg）控制。
/// 若当前有撤销/操作条正在显示，本条进入 messenger 队列等待，不顶掉它。
void showMessage(BuildContext context, String message, {bool isError = false}) {
  showMessageOn(ScaffoldMessenger.of(context), message, isError: isError);
}

/// 需要「先关页面再弹提示」时用：先把 messenger 抓在手里，pop 之后再调用。
void showMessageOn(ScaffoldMessengerState messenger, String message, {bool isError = false}) {
  _showBar(messenger, message: message, isError: isError);
}
