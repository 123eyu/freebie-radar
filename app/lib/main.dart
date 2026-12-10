import 'package:material_ui/material_ui.dart';

import 'pages/items_page.dart';
import 'theme.dart';

void main() {
  runApp(const RadarApp());
}

/// 资源雷达 Android 客户端。
///
/// 这一版只有一个页面：拉本站列表并把标题、来源、时间列出来。
class RadarApp extends StatelessWidget {
  const RadarApp({super.key});

  @override
  Widget build(BuildContext context) {
    return MaterialApp(
      title: '资源雷达',
      debugShowCheckedModeBanner: false,
      theme: buildTheme(Brightness.light),
      darkTheme: buildTheme(Brightness.dark),
      themeMode: ThemeMode.system,
      // 目前只有中文界面，固定 zh_CN，免得 Material 自带文案落回英文。
      locale: const Locale('zh', 'CN'),
      supportedLocales: const [Locale('zh', 'CN')],
      localizationsDelegates: GlobalMaterialLocalizations.delegates,
      home: const ItemsPage(),
    );
  }
}
