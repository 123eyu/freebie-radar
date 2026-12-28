import 'package:material_ui/material_ui.dart';

import '../design/tokens.dart';

/// 一级 Tab（雷达 / 精选 / 检索 / 我的）在 `embedded: true` 时的统一页内顶栏。
///
/// 高 52dp、`surface` 底、左对齐 17px w600 标题 + 右侧操作区，不用 Material `AppBar`，
/// 避免四个一级 Tab 切換时顶栏高度/字号/底色跳变，也避免与正文标题叠出双层标题。
/// 二级页（登录、推送设置、详情等 push 路由）仍使用普通 `AppBar`。
class AppTabHeader extends StatelessWidget {
  const AppTabHeader({
    super.key,
    required this.title,
    this.actions,
    this.showBottomBorder = false,
  });

  final String title;
  final List<Widget>? actions;
  final bool showBottomBorder;

  @override
  Widget build(BuildContext context) {
    final colors = AppColors.of(context);
    return Container(
      height: 52,
      padding: const EdgeInsets.only(left: AppSpace.lg, right: AppSpace.sm),
      decoration: BoxDecoration(
        color: colors.surface,
        border: showBottomBorder ? Border(bottom: BorderSide(color: colors.line)) : null,
      ),
      child: Row(
        children: [
          Expanded(
            child: Text(
              title,
              maxLines: 1,
              overflow: TextOverflow.ellipsis,
              style: AppType.screenTitle.copyWith(color: colors.ink950),
            ),
          ),
          ...?actions,
        ],
      ),
    );
  }
}
