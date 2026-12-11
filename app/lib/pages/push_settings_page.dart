import 'package:material_ui/material_ui.dart';

import '../app_state.dart';

/// 个人设置里最小可用的「新条目提醒」入口。
///
/// 开启 = 起 Android 前台服务（常驻通知「保持消息提醒」）+ 维持 `GET /api/push/ws` 长连接；
/// 关闭 = 停服务、断连接。通知本身由前台服务发（通道「新条目提醒」，用户可单独关）。
class PushSettingsPage extends StatelessWidget {
  const PushSettingsPage({super.key});

  @override
  Widget build(BuildContext context) {
    final state = AppScope.of(context);
    final theme = Theme.of(context);
    return Scaffold(
      appBar: AppBar(title: const Text('新条目提醒')),
      body: ListView(
        children: [
          SwitchListTile(
            title: const Text('新条目提醒'),
            subtitle: const Text('保持一条后台连接；有新条目时发系统通知，点通知直接打开条目。'),
            value: state.pushAlertsEnabled,
            onChanged: (value) {
              state.setPushAlertsEnabled(value);
            },
          ),
          const Divider(height: 1),
          Padding(
            padding: const EdgeInsets.fromLTRB(16, 16, 16, 6),
            child: Text('说明', style: theme.textTheme.titleSmall),
          ),
          _note(theme, '关闭开关会同时停掉常驻通知与后台连接。'),
          _note(theme, '只想关掉提醒但保留后台连接？到系统设置里单独关闭「新条目提醒」通知通道即可。'),
          _note(theme, '进程被系统杀掉期间收不到通知（没有接入第三方推送通道）；国产 ROM 还需要把 App 加入电池白名单。'),
        ],
      ),
    );
  }

  Widget _note(ThemeData theme, String text) {
    return Padding(
      padding: const EdgeInsets.fromLTRB(16, 4, 16, 8),
      child: Text(
        text,
        style: theme.textTheme.bodyMedium?.copyWith(color: theme.colorScheme.onSurfaceVariant),
      ),
    );
  }
}
