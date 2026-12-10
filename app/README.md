# app/ — 资源雷达 Android 客户端（Flutter）

原生 Flutter，只做 Android。当前是 **P1**：列表 / 频道 tab / 搜索 / 筛选 / 详情 / 登录 / 收藏与已读。

P0 骨架只拉一次 `GET /api/items?limit=20`；P1 换成真实口径：

- **列表**：`GET /api/items`（`preset` / `q` / 时间窗 / `category` / `kind` / `obtain` / `minScore` / `source` / `onlyFree` 等），下拉刷新、触底分页（`offset` 递增）、下拉到底显示「已经到底了 · 共 N 条」
- **频道 tab**：运行时来自 `GET /api/taxonomy` 的 `channels`（可配置），外加「我的收藏 / 已关闭」两个登录后才出现的固定视图；未登录点固定视图会引导登录，不做假数据
- **详情**：`GET /api/items/:id`，正文用自己写的白名单 HTML→富文本解析器渲染（`lib/content_html.dart`），保留 `<p>/<h*>/<ul>/<li>/<strong>/<code>/<a>` 的层级与样式，丢弃脚本、`on*` 事件属性、`javascript:` 链接，不嵌 WebView
- **登录**：`POST /api/auth/password/login`，会话 cookie 放 `flutter_secure_storage`（不存明文密码）；登录后收藏 / 已读 / 关闭走 `PATCH /api/me/items/:id`，列表与详情共享同一份状态
- **未登录**：已读状态只落本地（`shared_preferences`），收藏与关闭弹登录引导，不静默失败

## 接口地址

默认 `http://10.0.2.2:8788`（`10.0.2.2` 是 Android 模拟器访问宿主机 `127.0.0.1` 的固定别名）。

两种改法：

```sh
# 1. 编译期指定，真机调试用内网 IP
flutter run --dart-define=RADAR_BASE_URL=http://192.168.1.10:8788

# 2. 跑起来以后点右上角头像 →「修改接口地址」（持久化，换地址会退出当前登录）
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
- `lib/api.dart` — 接口调用；所有失败抛 `ApiFailure`，错误文案就是接口原文
- `lib/models.dart` — `RadarItem` / `Taxonomy` / `ChannelConfig` 等解析（字段容错）
- `lib/feed_query.dart` — 查询条件与 `preset` 口径，纯函数拼查询参数，便于单测
- `lib/feed_controller.dart` — 列表状态机：首屏 / 分页 / 刷新 / 错误 / 到底
- `lib/app_state.dart` — 会话、baseUrl、收藏/已读/关闭的个人状态（`ChangeNotifier`）
- `lib/storage.dart` — `shared_preferences`（已读、上次频道）与 `flutter_secure_storage`（会话 cookie）
- `lib/content_html.dart` — 白名单 HTML→富文本解析器
- `lib/pages/feed_page.dart` — 列表页（频道 tab + 搜索 + 筛选入口）
- `lib/pages/item_detail_page.dart` — 详情页（正文、标签、原文、收藏/已读/关闭）
- `lib/pages/login_page.dart` — 账号密码登录
- `lib/pages/filter_sheet.dart` — 筛选面板（时间窗 / 分类 / 类型 / 获取方式 / 只看免费 / 最低分）
- `lib/theme.dart` — 深浅两套主题，同一 seed 色
- `docs/screenshots/` — 真机/模拟器截图（P1 走查留档，见该目录 README）

## 构建环境注意

这台开发机（Windows + Flutter 3.50.2 + AGP 8.x）上有三处踩过坑、已经固化的设置，改之前先看这里：

1. `flutter_secure_storage` 固定在 `^9.2.4`。11.x 要求更高的 AGP/compileSdk，在本机工具链上 `processDebugNavigationResources` 阶段直接 NPE；`shared_preferences_android` 固定在 `2.4.28`、`path_provider_android` 固定在 `2.2.23`，因为更新的版本改成依赖 `jni` 原生构建，会拉 CMake 3.22.1（本机下载不动）并需要 `enable-native-assets`。
2. `android/gradle.properties` 里 `kotlin.incremental=false`：Windows 上 Kotlin 增量编译缓存经常关不掉（文件被占用），整个 `assembleDebug` 直接失败。
3. 本机 Gradle 走 `~/.gradle/init.d/cn-mirrors.gradle` 里的阿里云镜像，且镜像必须排在 `storage.googleapis.com`（DNS 不解析）之前——Gradle 一旦在某个仓库上碰到 UnknownHost 就整次解析失败，不会再往后试镜像。
