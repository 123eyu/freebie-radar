/// 运行时配置。
class AppConfig {
  /// 接口地址的编译期默认值。
  ///
  /// 10.0.2.2 是 Android 模拟器访问宿主机 127.0.0.1 的固定别名，
  /// 真机调试时用 `--dart-define=RADAR_BASE_URL=http://<内网IP>:8788` 覆盖，
  /// 也可以在 App 内右上角随时改。
  static const String defaultBaseUrl = String.fromEnvironment(
    'RADAR_BASE_URL',
    defaultValue: 'http://10.0.2.2:8788',
  );

  /// 去掉首尾空白与尾部斜杠，避免拼出 `http://host//api/items`。
  static String normalize(String raw) {
    var value = raw.trim();
    while (value.endsWith('/')) {
      value = value.substring(0, value.length - 1);
    }
    return value;
  }
}
