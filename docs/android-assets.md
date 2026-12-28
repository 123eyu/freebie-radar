# Android 图标与通知资源

App 侧所有会被系统当图标、剪影或遮罩用的图片资源都列在这里。这些资源有个共同点：**它们在仓库里看是一张 PNG，在系统里却由系统决定怎么渲染** —— 只取 alpha、只做单色 tint、按 24dp 缩、外面再套一层遮罩。所以它们的判据不能只看「打开文件好不好看」，要按系统实际用法验。

真源分两套，各管各的资源，改之前先分清是哪一套：

- **App 启动图标**（`mipmap-*/ic_launcher*.png` 与 `drawable-*/ic_launcher_{background,foreground,monochrome}.png`）：真源是 `docs/icon-app-source.webp`（FR 雷达艺术字原稿）。直接用原图像素处理生成，**不做手绘/AI 矢量重绘**：用原稿蓝底渐变补齐四角黑像素、按白度 `min(r,g,b)` 提取白色 FR 与信号点、对不同小尺寸做光学线宽补偿后按各档真实像素尺寸缩放并裁遮罩。重出命令：`python scripts/render-app-launcher-icons.py`（依赖 Python 3 + Pillow）。所有启动图标 PNG 都由这个脚本产出，不要手工单独改某一档 PNG。
- **Web favicon 与通知小图标**（`src/web/public/favicon.svg`、`docs/logo.svg`、`drawable-*/ic_stat_radar.png`）：仍以 `docs/logo.svg` 为准，App 换启动图标不影响这两套。

## 资源清单

| 资源 | 路径 | 用途 | 会被当剪影吗 |
| --- | --- | --- | --- |
| 传统启动图标 | `mipmap-{m,h,xh,xxh,xxxh}dpi/ic_launcher.png`（48/72/96/144/192） | Android 7 及以下、老启动器 | 否（圆角满版深蓝→蓝渐变底板 + 白色 FR，alpha==0 像素 2.1%（48×48）/ 3.5%（192×192），**只能当启动图标**） |
| 圆形启动图标 | `mipmap-*/ic_launcher_round.png` | `android:roundIcon` | 否（正圆遮罩） |
| 自适应图标 | `mipmap-anydpi-v26/ic_launcher.xml`、`ic_launcher_round.xml` | Android 8+ | 否（引用下面三个 `@drawable/ic_launcher_*` 位图层，XML 不改） |
| 自适应 · 背景 | `drawable-{m,h,xh,xxh,xxxh}dpi/ic_launcher_background.png`（108/162/216/324/432） | 原稿深蓝→蓝纵向渐变整版铺满，无圆角无边距（交给系统遮罩裁形） | 否 |
| 自适应 · 前景 | `drawable-{m,h,xh,xxh,xxxh}dpi/ic_launcher_foreground.png`（108/162/216/324/432） | 原稿提取的白色 FR + 扫描线末端信号点，透明底；实心像素最外沿距中心 **32.25dp**（< 33dp 安全半径，落在 66dp 可见区内） | 否 |
| 自适应 · 单色 | `drawable-{m,h,xh,xxh,xxxh}dpi/ic_launcher_monochrome.png`（108/162/216/324/432） | Android 13 主题图标，纯白剪影、透明底、无底板；由前景同源 alpha 提亮实心度后生成，形状与前景完全一致 | 是（系统用主题色按 alpha tint） |
| 通知小图标 | `drawable-*/ic_stat_radar.png`（24/36/48/72/96） | `PushService` 的 `setSmallIcon` | 是（系统只取 alpha，再用通知栏颜色 tint） |

两处容易踩的实现细节：

- **原稿四角是黑色，不能直接裁圆角遮罩了事**：原稿是带圆角的深蓝底板放在黑色正方形画布上，直接套圆角遮罩会露出四角黑边。做法是用原稿干净蓝底列的纵向渐变把四角黑像素补齐成整版渐变，再裁圆角/正圆遮罩（自适应背景层本来就要整版铺满 0..108）。
- **通知小图标不复用启动器图标或 monochrome 层**。它用两环（`r40` + `r26`）+ 扫描扇形 + 圆心点 + 绿点，环描边 `8/128`，去掉内环 `r12`、黄点与三个点的白描边 —— 24dp 下这三样都不成形（见下面第 3 条规则的算式）。

## 三条规则

### 1. 新增 `res/drawable*`、`res/mipmap*` 的 PR，作者要在描述里说明「这份图会不会被当剪影使用」

会被当剪影的位置目前有四处：通知小图标（`setSmallIcon`）、前台服务图标、Android 13 主题图标的 monochrome 层、以及任何按 tint 渲染的通知/状态栏图标。

原因是这些位置的渲染规则和「显示一张图」完全不同：系统只读 alpha，颜色全部丢弃。一张在仓库里看着漂亮的不透明底图，在这些位置上就只是一个色块。

### 2. 满版不透明底（含渐变、底板）的图，不得用于 `setSmallIcon`

通知栏的小图标只取 alpha 当剪影，然后用通知栏的前景色 tint。满版底板（渐变或纯色）铺满画布，剪影就是整个画布的圆角方块，通知里出现一个实心坨。

**「满版」不等于「不透明占比 100%」**：圆角、边距、抗锯齿边缘本来就有透明像素。实测（alpha == 0 的像素占比）：

| 文件 | 尺寸 | 全透明占比 | 不透明占比 |
| --- | --- | --- | --- |
| `mipmap-mdpi/ic_launcher.png` | 48×48 | 48/2304 = 2.1% | 97.9% |
| `mipmap-xxxhdpi/ic_launcher.png` | 192×192 | 1304/36864 = 3.5% | 96.5% |
| `drawable-mdpi/ic_stat_radar.png` | 24×24 | 383/576 = 66.5% | 33.5% |
| `drawable-xxxhdpi/ic_stat_radar.png` | 96×96 | 6882/9216 = 74.7% | 25.3% |

**判据：`setSmallIcon` 指向的图，mdpi 档不透明像素占比必须 < 60%**，由 `scripts/check-notification-icon.mjs`（`pnpm check:icons`、CI 的 `Notification icon` 步骤）拦截。

- 为什么不写成「不透明占比 = 100%」：启动图标在 `alpha==0` 口径下实测也有 97.9% / 96.5%，拿它当上限等于不设门槛 —— 真出事的那张图恰好会被放过；
- 为什么是 60%：通知剪影只该留下笔画（本例 33.5%），60% 给足余量，又能把「底板 + 字形」这类整块图（实测 78–81%）挡在外面。

启动图标必须满版，通知图标必须**只有笔画不透明** —— 这两件事互相排斥，所以不能用同一份资源。

### 3. 通知类图标单独出 `ic_stat_*`，不复用启动器图标或 monochrome 层

启动图标的 foreground 与 monochrome 两层都来自同一份 FR 白笔画 alpha，但用途不同：foreground 保留抗锯齿 alpha 给彩色启动器直接显示；monochrome 把笔画内部 alpha 提亮到接近全不透明，供 Android 13 主题图标系统用主题色整体 tint。两层都是 108dp 画布的位图，缩放后的细弧到 24dp 上不足 1px，**都不能直接当通知小图标** —— 系统只取 alpha tint 后笔画会发虚。通知图标必须在 24dp 上按 `ic_stat_radar` 的真实像素规则单独设计。

通知图标要单独满足三条：

- **纯白 + 全透明底**，不要描边、不要阴影、不要渐变；
- **按 24dp 的真实像素重算笔画**，不缩放。`3/128` 的描边在 24dp 上只有 `0.56px`，等于没有；`8/128` 才是 `1.5px`；
- **五档 `drawable-*dpi` 各自原生渲染**（24/36/48/72/96），不拿 96 缩到 24。24dp 那一档要单独调笔画宽度才能落进像素格。

24dp 上能留住的结构有上限：两环半径只有 `7.5 / 4.9dp`，环间距不到 1px；黄点 `r3.5` 是 `0.66px`；内环 `r12` 是 `2.25dp`，会和圆心点黏在一起。这三样都不出。如果哪天两环也糊了，退到「外环 + 扇形」，别再往下加细节。

## 案例：`setSmallIcon(@mipmap/ic_launcher)`

（历史案例）最早接入满版渐变底启动图标时，`PushService.kt` 的 `setSmallIcon` 还指向 `@mipmap/ic_launcher`。旧图标是透明底的 Flutter logo，alpha 剪影还认得出来；满版渐变底板启动图标按 `alpha==0` 口径实测不透明像素在 80% 以上（现版更是 97.9%），当剪影就是整块圆角底板，于是通知栏里出现一个**实心圆角方块**。更换启动图标时 `setSmallIcon` 始终指向 `ic_stat_radar`，不得改指 `ic_launcher*`。

这处问题不报错、不影响构建、`flutter test` 全绿，只有真机弹一条通知、肉眼看通知栏才露馅 —— 现在由 CI 的 `Notification icon` 步骤按第 2 条规则的 60% 判据兜住（`scripts/check-notification-icon.mjs`）。在那之前，发现它靠的是评审时要求「真通知截图」这一步。

改动是新增 `drawable-*/ic_stat_radar.png` 并把 `setSmallIcon` 指向它，同时保持 `PushService` 里前台服务那条 `android.R.drawable.stat_notify_sync` 不动（系统图标，不随品牌变）。

### 怎么取证

- 真通知截图：发起一条真实通知，截通知栏（深色、浅色主题各一张）。这是唯一能证明剪影成立的证据；
- 反查资源 id：`adb shell dumpsys notification` 里看 `icon=Icon(typ=RESOURCE pkg=<包名> id=0x…)`，再用 `aapt2 dump resources <apk>` 反查这个 id 落到哪个资源名 —— 防止「以为改了其实指的还是旧资源」；
- 24dp 原生像素放大 8 倍看结构，不看 512 缩略图。

## 临时调试代码

为了取证临时加的弹通知、mock 推送、强制触发之类的代码，**截完图必须删掉，PR 的 diff 里不许出现**。

不要用 `if (BuildConfig.DEBUG)` 包着就留下：发行版里它不会执行，但那个判断本身会在后续改动里被删掉、被复制到别处、或者被 `build-flavor` 改坏，一旦如此就是发行版里的骚扰源。这类代码的价值是「取证那一次」，取完就该消失。

合并前逐行核 diff 确认没有残留，是这条规则的一部分。

## 新增一个 Android 图片资源时的自查顺序

1. **会不会被当剪影用**：`setSmallIcon`、前台服务图标、主题图标 monochrome 层；
2. **会不会被系统着色**：主题图标、通知栏、纯净模式下的 tint；
3. **24dp 下还看不看得见**：按目标尺寸原生渲染，不缩放，看真实像素；
4. **五档是否各自渲染**：24/36/48/72/96 分别出图，不拿最大档缩；
5. **遮罩之后是否还完整**：圆形与 squircle 遮罩各合成一张预览，确认主体没被切、尖端没贴边。
