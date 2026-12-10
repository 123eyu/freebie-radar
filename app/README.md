# app/ — 资源雷达 Android 客户端（Flutter）

原生 Flutter，只做 Android。当前是**骨架**：启动后拉本站 `GET /api/items?limit=20`，把标题、来源、时间列出来；失败就把接口返回/抛出的原文贴出来，不做任何包装。

登录、详情、收藏、推送、后台管理都还没做。

## 接口地址

默认 `http://10.0.2.2:8788`（`10.0.2.2` 是 Android 模拟器访问宿主机 `127.0.0.1` 的固定别名）。

两种改法：

```sh
# 1. 编译期指定，真机调试用内网 IP
flutter run --dart-define=RADAR_BASE_URL=http://192.168.1.10:8788

# 2. 跑起来以后点右上角齿轮，在 App 里改（当次运行有效，不持久化）
```

明文 HTTP 是有意开的：`android/app/src/main/AndroidManifest.xml` 里 `usesCleartextTraffic="true"`，上 HTTPS 之前别关。

## 常用命令

```sh
flutter pub get
flutter analyze
dart format lib test
flutter test
flutter build apk --debug
flutter run            # 需要先起模拟器
```

宿主机那侧先跑 `pnpm start`（默认监听 `127.0.0.1:8788`），`data/radar.db` 里已有的条目就会出现在列表里。

## 目录

- `lib/main.dart` — 入口，`MaterialApp` + `ThemeMode.system`，固定 `zh_CN`
- `lib/app_config.dart` — baseUrl 默认值与归一化（去尾斜杠）
- `lib/api.dart` — `GET /api/items`；所有失败抛 `ApiFailure`，错误文案就是原文
- `lib/models.dart` — `RadarItem`
- `lib/pages/items_page.dart` — 唯一页面：加载中 / 失败 / 空 / 列表四态
- `lib/theme.dart` — 深浅两套主题，同一 seed 色
- `shots/` — 真机/模拟器截图与运行日志，不入库（仓库根 `.gitignore` 忽略 `shots/`）
