import 'api.dart';
import 'app_state.dart';
import 'models.dart';

/// 服务端「开着推送换通道」的拒绝码。
const String channelLockedCode = 'channel_locked';

/// 推送设置页与「我的」页共用的安全开启 App 推送流程：
/// 读配置 → （必要时确认并 关 → 切 app）→ 开 enabled → 启动本机前台服务/长连接。
///
/// 返回 `null` 表示用户在切通道确认框里点了取消；成功返回服务端最终配置。
/// 失败抛 [ApiFailure]，本机开关要么没动、要么已回弹到 false，绝不假开启。
Future<MyPushConfig?> enableAppPushAlerts({
  required RadarApi api,
  required AppState state,
  bool copyGlobalWhenDefault = false,
  bool alwaysConfirmChannelSwitch = true,
  Future<bool?> Function(String channelLabel)? confirmChannelSwitch,
}) async {
  var cfg = await api.getMyPush();
  final initialChannel = cfg.channel ?? cfg.settings.deliverVia;
  final serverEnabled = cfg.enabled;

  Future<MyPushConfig> patch(Map<String, dynamic> body) => api.patchMyPush(body);

  Future<void> switchChannelToApp() async {
    if (serverEnabled || cfg.enabled) {
      cfg = await patch({'enabled': false});
    }
    try {
      cfg = await patch({'deliverVia': 'app'});
    } on ApiFailure catch (error) {
      if (error.code != channelLockedCode) rethrow;
      // 竞态兜底：再关一次后重试切通道。
      cfg = await patch({'enabled': false});
      cfg = await patch({'deliverVia': 'app'});
    }
  }

  if (initialChannel != 'app') {
    if ((alwaysConfirmChannelSwitch || serverEnabled) && confirmChannelSwitch != null) {
      final ok = await confirmChannelSwitch(_channelLabel(initialChannel));
      if (ok != true) return null;
    }
    await switchChannelToApp();
  }

  final defaults = cfg.defaults;
  final firstTime = defaults == null || cfg.settings.sameRulesAs(defaults);
  final enableBody = <String, dynamic>{
    'enabled': true,
    if (copyGlobalWhenDefault && firstTime) 'copyFromGlobal': true,
  };

  try {
    cfg = await patch(enableBody);
  } on ApiFailure catch (error) {
    if (error.code != channelLockedCode) rethrow;
    await switchChannelToApp();
    cfg = await patch(enableBody);
  }

  await state.setPushAlertsEnabled(true);
  if (!state.pushAlertsEnabled) {
    throw const ApiFailure('本机提醒服务未能启动，请检查系统通知权限后再试');
  }
  return cfg;
}

/// 两页共用的关闭流程：先停本机服务与长连接；只对 app 通道写服务端 `enabled:false`。
Future<void> disableAppPushAlerts({
  required RadarApi api,
  required AppState state,
  String? knownChannel,
}) async {
  await state.setPushAlertsEnabled(false);
  var channel = knownChannel;
  channel ??= (await api.getMyPush()).settings.deliverVia;
  if (channel != 'app') return;
  await api.patchMyPush({'enabled': false});
}

String _channelLabel(String channel) => switch (channel) {
      'app' => 'App 通知',
      'webhook' => 'Webhook',
      _ => 'Telegram',
    };
