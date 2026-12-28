import 'package:material_ui/material_ui.dart';

import '../design/tokens.dart';

/// 列表行的缩略图槽：**固定 40×40**。
///
/// 有图 / 无图 / 加载失败三种状态槽宽完全一致（40），保证文字起点对齐；
/// 有真图时渲染 40×40 cover 缩略图，无图或失败时透明底画小号线条类别图标，
/// 不再铺实心灰底方块。
class ItemThumb extends StatelessWidget {
  const ItemThumb({super.key, this.imageUrl, this.category, this.kind, this.heroTag});

  /// 槽位边长（40dp，配合 10dp 间距保证文字整齐起点）。
  static const double size = 40;

  /// 列表行与详情页共享缩略图用的 Hero tag；只有带图条目参与飞行。
  static String heroTagFor(int itemId) => 'item-thumb-$itemId';

  /// Hero 飞行中的缩略图：列表与详情两端共用同一套裁切与圆角。
  static Widget flightShuttle(String imageUrl) => _ThumbFlight(imageUrl: imageUrl);

  final String? imageUrl;
  final String? category;
  final String? kind;

  /// 非空时把缩略图包进 Hero，和详情页同 tag 的图片共享转场。
  final String? heroTag;

  @override
  Widget build(BuildContext context) {
    final glyph = CategoryGlyph(category: category, kind: kind);
    final url = imageUrl;
    final thumb = ClipRRect(
      borderRadius: AppRadius.mdAll,
      child: SizedBox(
        width: size,
        height: size,
        child: url == null || url.isEmpty
            ? glyph
            : Image.network(
                url,
                fit: BoxFit.cover,
                alignment: Alignment.center,
                frameBuilder: (context, child, frame, wasSynchronouslyLoaded) =>
                    wasSynchronouslyLoaded || frame != null ? child : glyph,
                errorBuilder: (_, _, _) => glyph,
              ),
      ),
    );
    if (url == null || url.isEmpty || heroTag == null) return thumb;
    return Hero(
      tag: heroTag!,
      flightShuttleBuilder: (_, _, _, _, _) => ItemThumb.flightShuttle(url),
      child: thumb,
    );
  }
}

/// Hero 飞行中的缩略图：统一渲染成圆角 8 的 cover 图。
class _ThumbFlight extends StatelessWidget {
  const _ThumbFlight({required this.imageUrl});

  final String imageUrl;

  @override
  Widget build(BuildContext context) {
    return SizedBox.expand(
      child: ClipRRect(
        borderRadius: AppRadius.mdAll,
        child: Image.network(
          imageUrl,
          fit: BoxFit.cover,
          alignment: Alignment.center,
          errorBuilder: (_, _, _) => const SizedBox.expand(),
        ),
      ),
    );
  }
}

/// 无图（或图挂了）时占位：背景透明 + 20px 单色线条类别图标。
class CategoryGlyph extends StatelessWidget {
  const CategoryGlyph({super.key, this.category, this.kind});

  final String? category;
  final String? kind;

  @override
  Widget build(BuildContext context) {
    final colors = AppColors.of(context);
    return SizedBox(
      width: ItemThumb.size,
      height: ItemThumb.size,
      child: Center(
        child: Icon(
          iconForCategory(category: category, kind: kind),
          size: 20,
          color: colors.ink400,
        ),
      ),
    );
  }
}

/// 类别 → 单色图标。key 取自线上 `/api/taxonomy` 的 `category`，不是中文名。
const Map<String, IconData> categoryIcons = <String, IconData>{
  'game': Icons.sports_esports_outlined,
  'ai': Icons.auto_awesome_outlined,
  'software': Icons.vpn_key_outlined,
  'opensource': Icons.code_outlined,
  'vps': Icons.dns_outlined,
  'cloud': Icons.cloud_outlined,
  'hardware': Icons.memory_outlined,
  'domain': Icons.language_outlined,
  'dev': Icons.terminal_outlined,
  'security': Icons.shield_outlined,
  'design': Icons.palette_outlined,
  'media': Icons.play_circle_outline,
  'tech': Icons.article_outlined,
  'news': Icons.article_outlined,
  'goods': Icons.redeem_outlined,
  'bankcard': Icons.credit_card_outlined,
  'trade': Icons.swap_horiz_outlined,
  'finance': Icons.show_chart_outlined,
  'stock': Icons.show_chart_outlined,
  'carpool': Icons.directions_car_outlined,
  'lottery': Icons.casino_outlined,
  'offline': Icons.inventory_2_outlined,
  'invite': Icons.confirmation_number_outlined,
  'edu': Icons.school_outlined,
  'pan': Icons.cloud_queue_outlined,
  'course': Icons.menu_book_outlined,
  'other': Icons.sell_outlined,
};

const IconData fallbackCategoryIcon = Icons.sell_outlined;

IconData iconForCategory({String? category, String? kind}) {
  final key = category?.trim();
  if (key != null && key.isNotEmpty) {
    final icon = categoryIcons[key];
    if (icon != null) return icon;
  }
  return switch (kind) {
    'freebie' => Icons.redeem_outlined,
    'opensource' => Icons.code_outlined,
    'news' => Icons.article_outlined,
    _ => fallbackCategoryIcon,
  };
}
