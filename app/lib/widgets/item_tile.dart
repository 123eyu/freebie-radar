import 'package:material_ui/material_ui.dart';

import '../design/tokens.dart';
import '../format.dart';
import '../feedback.dart';
import '../models.dart';
import 'item_thumb.dart';
import 'press_scale.dart';

/// 未读点左槽：7px 点 + 6px 间距 = 13，标题与 meta 都在槽右同一起点。
const double _dotGutter = 13;

/// 列表里的一行：左 40 槽 + 中间标题/元信息两行 + 右侧星标与时间。
class ItemTile extends StatelessWidget {
  const ItemTile({
    super.key,
    required this.item,
    required this.read,
    required this.categoryLabel,
    required this.onTap,
    this.onToggleStar,
    this.now,
    this.showDivider = true,
  });

  final RadarItem item;
  final bool read;
  final String categoryLabel;
  final VoidCallback onTap;
  final VoidCallback? onToggleStar;
  final DateTime? now;
  final bool showDivider;

  @override
  Widget build(BuildContext context) {
    final colors = AppColors.of(context);
    return Column(
      crossAxisAlignment: CrossAxisAlignment.stretch,
      children: [
        PressScale(
          child: InkWell(
            onTap: () {
              hapticSelection();
              onTap();
            },
            child: Padding(
              padding: const EdgeInsets.fromLTRB(AppSpace.lg, AppSpace.rowY, AppSpace.sm, AppSpace.rowY),
              child: Row(
                crossAxisAlignment: CrossAxisAlignment.start,
                children: [
                  ItemThumb(
                    imageUrl: item.imageUrl,
                    category: item.category,
                    kind: item.kind,
                    heroTag: item.imageUrl == null ? null : ItemThumb.heroTagFor(item.id),
                  ),
                  const SizedBox(width: 10),
                  // 未读点独占左槽，标题和 meta 都从同一左边缘开始，无错位缩进。
                  SizedBox(
                    width: _dotGutter,
                    height: 20,
                    child: Align(
                      alignment: Alignment.topCenter,
                      child: Padding(
                        padding: const EdgeInsets.only(top: 6),
                        child: AnimatedContainer(
                          duration: AppMotion.of(context, AppMotion.standard),
                          curve: AppMotion.ease,
                          width: 7,
                          height: 7,
                          decoration: BoxDecoration(
                            color: read ? Colors.transparent : colors.accent,
                            shape: BoxShape.circle,
                          ),
                        ),
                      ),
                    ),
                  ),
                  Expanded(
                    child: Column(
                      crossAxisAlignment: CrossAxisAlignment.start,
                      children: [
                        _title(context, colors),
                        const SizedBox(height: 4),
                        _metaRow(context, colors),
                      ],
                    ),
                  ),
                  _star(context, colors),
                ],
              ),
            ),
          ),
        ),
        if (showDivider) Divider(height: 1, thickness: 1, indent: AppSpace.lg, color: colors.line),
      ],
    );
  }

  Widget _title(BuildContext context, AppColors colors) {
    final duration = AppMotion.of(context, AppMotion.standard);
    return AnimatedDefaultTextStyle(
      duration: duration,
      curve: AppMotion.ease,
      style: DefaultTextStyle.of(context).style.merge(
            read
                ? AppType.rowTitleRead.copyWith(color: colors.ink500)
                : AppType.rowTitle.copyWith(color: colors.ink950),
          ),
      child: Text(
        item.title.isEmpty ? '(无标题)' : item.title,
        maxLines: 2,
        overflow: TextOverflow.ellipsis,
      ),
    );
  }

  /// 元信息：评分 · 免费/有条件 · 剩余时间 · 来源/分类（右侧相对时间）。
  ///
  /// 语义片段全是纯文字无底色；量宽预算只决定「整段保留哪级来源/分类尾段」，
  /// 绝不截半词，也绝不给「免费/评分/剩余时间」打省略号。极端窄宽用 FittedBox
  /// 兜底缩放保护片段本身，保证不溢出。
  Widget _metaRow(BuildContext context, AppColors colors) {
    final sepStyle = AppType.micro.copyWith(color: colors.ink300);
    final timeStyle = AppType.micro.copyWith(color: colors.ink400, fontFeatures: AppType.tabular);
    final timeText = formatTime(item.displayTime, now: now);

    final score = item.score;
    final scoreStyle = AppType.micro.copyWith(
      fontFeatures: AppType.tabular,
      fontWeight: FontWeight.w600,
      color: score == null
          ? colors.ink500
          : score >= 70
              ? colors.deal
              : score >= 50
                  ? colors.ink700
                  : colors.ink500,
    );
    final badge = _inlineBadge(colors);
    final remaining = item.expiresAt == null ? null : formatRemaining(item.expiresAt!, now: now);
    final remainingStyle = AppType.micro.copyWith(
      color: remaining != null && item.expiresAt!.difference(now ?? DateTime.now()).inHours < 24
          ? colors.code
          : colors.ink500,
      fontWeight: FontWeight.w600,
      fontFeatures: AppType.tabular,
    );
    final tailStyle = AppType.micro.copyWith(color: colors.ink400);

    Widget sep() => Padding(
          padding: const EdgeInsets.symmetric(horizontal: 4),
          child: Text('·', maxLines: 1, style: sepStyle),
        );

    return LayoutBuilder(
      builder: (context, constraints) {
        final protected = <Widget>[
          if (score != null) Text('$score', maxLines: 1, softWrap: false, style: scoreStyle),
          if (badge != null) ...[
            if (score != null) sep(),
            badge,
          ],
          if (remaining != null) ...[
            if (score != null || badge != null) sep(),
            Text(remaining, maxLines: 1, softWrap: false, style: remainingStyle),
          ],
        ];
        final protectedWidth = _widgetsWidth(context, protected);

        // 尾段候选从全到简整段取舍：来源+分类+形态 → 来源+分类 → 来源 → 无尾段。
        final tailCandidates = <String>[
          if (categoryLabel.isNotEmpty) ...[
            '${item.sourceId} · $categoryLabel${item.kind != null ? ' · ${kindLabel(item.kind!)}' : ''}',
            '${item.sourceId} · $categoryLabel',
          ],
          item.sourceId,
        ];
        final timeWidth = _measure(context, timeText, timeStyle);
        String? tailText;
        for (final candidate in tailCandidates) {
          if (candidate.isEmpty) continue;
          final w = _measure(context, candidate, tailStyle);
          if (protectedWidth + w + 16 + timeWidth + AppSpace.sm + 12 <= constraints.maxWidth) {
            tailText = candidate;
            break;
          }
        }

        final leading = <Widget>[
          ...protected,
          if (tailText != null) ...[
            if (protected.isNotEmpty) sep(),
            Text(tailText, maxLines: 1, softWrap: false, style: tailStyle),
          ],
        ];

        return Row(
          crossAxisAlignment: CrossAxisAlignment.center,
          children: [
            Expanded(
              child: Align(
                alignment: Alignment.centerLeft,
                child: FittedBox(
                  fit: BoxFit.scaleDown,
                  alignment: Alignment.centerLeft,
                  child: Row(
                    mainAxisSize: MainAxisSize.min,
                    crossAxisAlignment: CrossAxisAlignment.center,
                    children: leading,
                  ),
                ),
              ),
            ),
            const SizedBox(width: AppSpace.sm),
            Text(timeText, maxLines: 1, softWrap: false, style: timeStyle),
          ],
        );
      },
    );
  }

  double _widgetsWidth(BuildContext context, List<Widget> widgets) {
    final scaler = MediaQuery.textScalerOf(context);
    var total = 0.0;
    for (final widget in widgets) {
      if (widget is Text) {
        total += _measure(context, widget.data ?? '', widget.style ?? AppType.micro);
      } else if (widget is Padding && widget.child is Text) {
        final pad = widget.padding as EdgeInsets;
        total += pad.horizontal + _measure(context, (widget.child! as Text).data ?? '', (widget.child! as Text).style ?? AppType.micro);
      }
    }
    // 字重 600 实测略宽于 TextPainter 基础估算，留少量像素余量避免误塞尾段。
    return total + scaler.scale(widgets.length * 1.0);
  }

  Widget? _inlineBadge(AppColors colors) {
    if (item.isFree) {
      return Text(
        '免费',
        maxLines: 1,
        softWrap: false,
        style: AppType.micro.copyWith(color: colors.deal, fontWeight: FontWeight.w600, height: 1.3),
      );
    }
    final label = switch (item.obtain) {
      'conditional' => '有条件',
      'lottery' => '抽奖',
      _ => null,
    };
    if (label == null) return null;
    return Text(
      label,
      maxLines: 1,
      softWrap: false,
      style: AppType.micro.copyWith(color: colors.code, fontWeight: FontWeight.w600, height: 1.3),
    );
  }

  double _measure(BuildContext context, String text, TextStyle style) {
    final painter = TextPainter(
      text: TextSpan(text: text, style: style),
      maxLines: 1,
      textDirection: TextDirection.ltr,
      textScaler: MediaQuery.textScalerOf(context),
    )..layout();
    return painter.width;
  }

  /// 星标 18px 图标、外层 44×44 透明热区贴右缘。
  Widget _star(BuildContext context, AppColors colors) {
    return SizedBox(
      width: 44,
      height: 44,
      child: Tooltip(
        message: item.starred ? '取消收藏' : '收藏',
        child: InkResponse(
          onTap: onToggleStar == null
              ? null
              : () {
                  hapticImpact();
                  onToggleStar!();
                },
          radius: 22,
          child: AnimatedSwitcher(
            duration: AppMotion.of(context, AppMotion.standard),
            switchInCurve: AppMotion.ease,
            switchOutCurve: AppMotion.ease,
            transitionBuilder: (child, animation) => FadeTransition(
              opacity: animation,
              child: ScaleTransition(scale: Tween<double>(begin: 0.8, end: 1).animate(animation), child: child),
            ),
            child: Icon(
              item.starred ? Icons.star : Icons.star_border,
              key: ValueKey<bool>(item.starred),
              size: 18,
              color: item.starred ? colors.accent : colors.ink400,
            ),
          ),
        ),
      ),
    );
  }
}

/// 内容形态的中文名。词表在 /api/taxonomy 里，这里只做兜底。
String kindLabel(String key) {
  return switch (key) {
    'freebie' => '白嫖福利',
    'deal' => '特价好价',
    'opensource' => '开源项目',
    'news' => '重要新闻',
    'info' => '行业资讯',
    _ => key,
  };
}
