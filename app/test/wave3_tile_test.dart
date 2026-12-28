import 'dart:ui' as ui;

import 'package:flutter/rendering.dart';
import 'package:flutter_test/flutter_test.dart';
import 'package:material_ui/material_ui.dart';
import 'package:radar/design/tokens.dart';
import 'package:radar/format.dart';
import 'package:radar/models.dart';
import 'package:radar/pages/login_page.dart';
import 'package:radar/theme.dart';
import 'package:radar/widgets/item_tile.dart';

void main() {
  final now = DateTime(2026, 12, 11, 10);

  group('formatRemaining', () {
    test('跨天、跨小时、整点、不足 1 分钟与已过期的边界', () {
      expect(formatRemaining(now.add(const Duration(days: 3, hours: 4)), now: now), '剩 3 天');
      expect(formatRemaining(now.add(const Duration(days: 1)), now: now), '剩 1 天');
      expect(formatRemaining(now.add(const Duration(hours: 23, minutes: 59)), now: now), '剩 23 小时');
      expect(formatRemaining(now.add(const Duration(hours: 1)), now: now), '剩 1 小时');
      expect(formatRemaining(now.add(const Duration(minutes: 59, seconds: 59)), now: now), '剩 59 分钟');
      expect(formatRemaining(now.add(const Duration(minutes: 1)), now: now), '剩 1 分钟');
      expect(formatRemaining(now.add(const Duration(seconds: 30)), now: now), '即将结束');
      expect(formatRemaining(now, now: now), isNull);
      expect(formatRemaining(now.subtract(const Duration(minutes: 5)), now: now), isNull);
    });
  });

  RadarItem item({
    int id = 1,
    int? score = 92,
    bool isFree = true,
    String? obtain,
    DateTime? expiresAt,
    String sourceId = 'linuxdo',
    String? imageUrl,
  }) =>
      RadarItem(
        id: id,
        title: 'Epic 喜加一限时免费领取测试标题',
        sourceId: sourceId,
        category: 'game',
        kind: 'freebie',
        obtain: obtain,
        isFree: isFree,
        score: score,
        imageUrl: imageUrl,
        expiresAt: expiresAt,
        url: 'https://example.com/offer',
        publishedAt: now.subtract(const Duration(hours: 2)),
      );

  Future<void> pumpTile(
    WidgetTester tester, {
    required RadarItem item,
    double width = 390,
    double scale = 1,
    Brightness brightness = Brightness.light,
  }) async {
    tester.view.physicalSize = Size(width * 2, 844 * 2);
    tester.view.devicePixelRatio = 2;
    addTearDown(tester.view.reset);
    await tester.pumpWidget(
      MaterialApp(
        theme: buildTheme(brightness),
        home: MediaQuery(
          data: MediaQueryData(size: Size(width, 844), textScaler: TextScaler.linear(scale)),
          child: Scaffold(
            body: ListView(children: [ItemTile(item: item, read: false, categoryLabel: '游戏', onTap: () {}, now: now, onToggleStar: () {})]),
          ),
        ),
      ),
    );
    await tester.pumpAndSettle();
  }

  testWidgets('score 92 无底色绿色显示，isFree 显示「免费」且无实底药丸 Container', (tester) async {
    await pumpTile(tester, item: item());
    final score = tester.widget<Text>(find.text('92'));
    expect(score.style?.color, AppColors.light.deal);
    final free = tester.widget<Text>(find.text('免费'));
    expect(free.style?.color, AppColors.light.deal);
    expect(free.style?.fontWeight, FontWeight.w600);
    final freeCenter = tester.getCenter(find.text('免费'));
    final containers = tester.widgetList<Container>(find.byType(Container)).toList();
    for (final c in containers) {
      final rect = (c.decoration as BoxDecoration?)?.color;
      if (rect != null && rect != Colors.transparent) {
        final ancestorRender = find.ancestor(of: find.text('免费'), matching: find.byWidget(c));
        expect(ancestorRender, findsNothing, reason: '免费文字外层不应套彩色实底 Container');
      }
    }
    expect(freeCenter, isNot(Offset.zero));
  });

  testWidgets('expiresAt 在 3 小时后显示剩余时间文字', (tester) async {
    await pumpTile(tester, item: item(expiresAt: now.add(const Duration(hours: 3))));
    expect(find.text('剩 3 小时'), findsOneWidget);
  });

  testWidgets('meta 量宽足够显示完整 linuxdo 时不出现半截省略，极窄时整段精简', (tester) async {
    await pumpTile(tester, item: item(sourceId: 'linuxdo', isFree: true), width: 390);
    expect(find.textContaining('linuxdo'), findsWidgets);
    for (final t in tester.widgetList<Text>(find.byType(Text))) {
      expect(t.data, isNot(contains('lin…')));
    }

    await pumpTile(tester, item: item(sourceId: 'very-long-source-name-that-cannot-fit', score: 92, isFree: true), width: 320, scale: 1.5);
    expect(tester.takeException(), isNull);
    expect(find.text('92'), findsOneWidget);
    expect(find.text('免费'), findsOneWidget);
    for (final t in tester.widgetList<Text>(find.byType(Text))) {
      if (t.style?.fontSize == 11) {
        expect(t.overflow, isNot(TextOverflow.ellipsis), reason: 'meta 行内不出现省略号截断：${t.data}');
      }
    }
  });

  testWidgets('390 与 360×1.5 下无 overflow，星标热区 ≥44 且贴右缘可点', (tester) async {
    var taps = 0;
    for (final cfg in [(390.0, 1.0), (360.0, 1.5)]) {
      await tester.pumpWidget(
        MaterialApp(
          theme: buildTheme(Brightness.light),
          home: Scaffold(
            body: MediaQuery(
              data: MediaQueryData(textScaler: TextScaler.linear(cfg.$2)),
              child: ItemTile(
                item: item(score: 72, isFree: false, obtain: 'conditional', expiresAt: now.add(const Duration(hours: 5))),
                read: false,
                categoryLabel: '游戏',
                onTap: () {},
                onToggleStar: () => taps++,
                now: now,
              ),
            ),
          ),
        ),
      );
      await tester.pumpAndSettle();
      expect(tester.takeException(), isNull);
      expect(tester.getSize(find.byIcon(Icons.star_border)).width, 18);
      final hitSize = tester.getSize(find.ancestor(of: find.byIcon(Icons.star_border), matching: find.byType(SizedBox)).first);
      expect(hitSize.width, greaterThanOrEqualTo(44));
      expect(hitSize.height, greaterThanOrEqualTo(44));
      await tester.tap(find.byIcon(Icons.star_border));
      await tester.pump();
    }
    expect(taps, 2);
  });

  testWidgets('LINUX DO 图标在深色主题下透明底、无浅色实心背景，内部像素 alpha 为 0', (tester) async {
    await tester.pumpWidget(
      MaterialApp(
        theme: buildTheme(Brightness.dark),
        home: Scaffold(
          body: Center(
            child: RepaintBoundary(
              key: const ValueKey('brand-icon'),
              child: ProviderBrandIcon(provider: 'linuxdo', size: 40, color: AppColors.dark.ink950),
            ),
          ),
        ),
      ),
    );
    await tester.pumpAndSettle();
    expect(find.descendant(of: find.byType(ProviderBrandIcon), matching: find.byType(Container)), findsNothing);
    expect(find.descendant(of: find.byType(ProviderBrandIcon), matching: find.byType(ColoredBox)), findsNothing);

    await tester.runAsync(() async {
      final boundary = tester.renderObject<RenderRepaintBoundary>(find.byKey(const ValueKey('brand-icon')));
      final image = await boundary.toImage(pixelRatio: 1);
      final data = await image.toByteData(format: ui.ImageByteFormat.rawRgba);
      final px = (20 * image.width + 12) * 4; // 框内左上远离 L 笔画的位置
      expect(data!.getUint8(px + 3), 0, reason: '图标内部背景必须透明，不能铺实色块');
      image.dispose();
    });
  });
}
