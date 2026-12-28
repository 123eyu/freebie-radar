import 'package:material_ui/material_ui.dart';

import '../design/tokens.dart';

/// 全站统一的选中/多选 chip。
///
/// 为什么显式传 `labelStyle`：`material_ui 1.13.0` 的 `FilterChip` 直接构造
/// `RawChip`，而 `RawChip` 只读 `chipTheme.labelStyle`（从不读 `secondaryLabelStyle`）。
/// 若只靠主题，FilterChip 选中后字色仍是灰的、底色 `accentSoft` 与 `surfaceSubtle`
/// 对比度仅约 1.02:1，选中态肉眼几乎不可见。这里统一用 `ChoiceChip` 并显式按
/// `selected` / `enabled` 给出文字色、底色与 1px 描边，保证任何页面选中态一致。
///
/// 热区：视觉 chip 约 32–36dp 高，外层 [ConstrainedBox] 保证整体触控框 ≥44×44dp，
/// 且高度随 `textScaler` 自然增长（不写死内部高度），1.5× 字号不裁字、不溢出。
class AppChoiceChip extends StatelessWidget {
  const AppChoiceChip({
    super.key,
    required this.label,
    required this.selected,
    this.onSelected,
    this.enabled = true,
  });

  final String label;
  final bool selected;
  final ValueChanged<bool>? onSelected;
  final bool enabled;

  bool get _interactive => enabled && onSelected != null;

  @override
  Widget build(BuildContext context) {
    final colors = AppColors.of(context);
    final Color fg;
    final Color bg;
    final Color borderColor;

    if (!_interactive) {
      fg = colors.ink300;
      bg = colors.surfaceSubtle;
      borderColor = colors.line;
    } else if (selected) {
      fg = colors.accent;
      bg = colors.accentSoft;
      borderColor = colors.accent;
    } else {
      fg = colors.ink600;
      bg = colors.surface;
      borderColor = colors.line;
    }

    final labelStyle = AppType.meta.copyWith(
      color: fg,
      fontWeight: _interactive && selected ? FontWeight.w600 : FontWeight.w500,
      height: 1.3,
    );

    return ConstrainedBox(
      constraints: const BoxConstraints(minWidth: 44, minHeight: 44),
      // widthFactor/heightFactor=1 让 Align 包裹内容（而不是在 Wrap 里撑满整行宽），
      // 同时把外层热区撑到 ≥44×44，视觉 chip 居中且不放大。
      child: Align(
        alignment: Alignment.center,
        widthFactor: 1,
        heightFactor: 1,
        child: ChoiceChip(
          label: Text(label),
          selected: selected,
          onSelected: _interactive ? onSelected : null,
          labelStyle: labelStyle,
          backgroundColor: bg,
          selectedColor: selected && _interactive ? colors.accentSoft : bg,
          disabledColor: bg,
          side: BorderSide(color: borderColor, width: 1),
          shape: const RoundedRectangleBorder(borderRadius: AppRadius.smAll),
          showCheckmark: false,
          elevation: 0,
          pressElevation: 0,
          padding: const EdgeInsets.symmetric(horizontal: 10, vertical: 6),
          labelPadding: EdgeInsets.zero,
          visualDensity: VisualDensity.compact,
          materialTapTargetSize: MaterialTapTargetSize.shrinkWrap,
        ),
      ),
    );
  }
}
