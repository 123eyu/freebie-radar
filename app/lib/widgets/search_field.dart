import 'package:material_ui/material_ui.dart';

import '../design/tokens.dart';

/// 首页与检索页共用的搜索框：44dp 最小高（随 textScaler 增长）、`surfaceSubtle` 底、
/// 8px 圆角、聚焦 1px `accent` 描边、20px 搜索图标、`AppType.body` hint、44×44 清空热区。
class AppSearchField extends StatefulWidget {
  const AppSearchField({
    super.key,
    required this.controller,
    required this.hintText,
    this.onChanged,
    this.onSubmitted,
    this.textInputAction = TextInputAction.search,
    this.focusNode,
  });

  final TextEditingController controller;
  final String hintText;
  final ValueChanged<String>? onChanged;
  final ValueChanged<String>? onSubmitted;
  final TextInputAction? textInputAction;
  final FocusNode? focusNode;

  @override
  State<AppSearchField> createState() => _AppSearchFieldState();
}

class _AppSearchFieldState extends State<AppSearchField> {
  FocusNode? _ownFocusNode;

  FocusNode get _effectiveFocusNode => widget.focusNode ?? _ownFocusNode!;

  @override
  void initState() {
    super.initState();
    _ownFocusNode = widget.focusNode == null ? FocusNode() : null;
    _effectiveFocusNode.addListener(_onChangedLocal);
    widget.controller.addListener(_onChangedLocal);
  }

  @override
  void didUpdateWidget(covariant AppSearchField oldWidget) {
    super.didUpdateWidget(oldWidget);
    if (oldWidget.focusNode != widget.focusNode) {
      final oldNode = oldWidget.focusNode ?? _ownFocusNode!;
      oldNode.removeListener(_onChangedLocal);
      _ownFocusNode ??= FocusNode();
      _effectiveFocusNode.addListener(_onChangedLocal);
    }
    if (oldWidget.controller != widget.controller) {
      oldWidget.controller.removeListener(_onChangedLocal);
      widget.controller.addListener(_onChangedLocal);
    }
  }

  @override
  void dispose() {
    _effectiveFocusNode.removeListener(_onChangedLocal);
    widget.controller.removeListener(_onChangedLocal);
    _ownFocusNode?.dispose();
    super.dispose();
  }

  void _onChangedLocal() {
    if (mounted) setState(() {});
  }

  @override
  Widget build(BuildContext context) {
    final colors = AppColors.of(context);
    final focused = _effectiveFocusNode.hasFocus;
    final hasText = widget.controller.text.isNotEmpty;
    final borderColor = focused
        ? colors.accent
        : colors.line;

    return Container(
      constraints: const BoxConstraints(minHeight: 44),
      padding: const EdgeInsets.only(left: AppSpace.md),
      decoration: BoxDecoration(
        color: colors.surfaceSubtle,
        borderRadius: AppRadius.mdAll,
        border: Border.all(color: borderColor, width: 1),
      ),
      child: Row(
        children: [
          Icon(Icons.search_outlined, size: 20, color: colors.ink400),
          const SizedBox(width: AppSpace.sm),
          Expanded(
            child: TextField(
              controller: widget.controller,
              focusNode: _effectiveFocusNode,
              textInputAction: widget.textInputAction,
              onChanged: widget.onChanged,
              onSubmitted: widget.onSubmitted,
              style: AppType.body.copyWith(color: colors.ink950, height: 1.3),
              cursorColor: colors.accent,
              decoration: InputDecoration(
                isCollapsed: true,
                border: InputBorder.none,
                enabledBorder: InputBorder.none,
                focusedBorder: InputBorder.none,
                hintText: widget.hintText,
                hintStyle: AppType.body.copyWith(color: colors.ink400, height: 1.3),
              ),
            ),
          ),
          if (hasText)
            SizedBox(
              width: 44,
              height: 44,
              child: Tooltip(
                message: '清空',
                child: InkResponse(
                  radius: 22,
                  onTap: () {
                    widget.controller.clear();
                    widget.onChanged?.call('');
                    setState(() {});
                  },
                  child: Icon(Icons.close, size: 18, color: colors.ink400),
                ),
              ),
            )
          else
            const SizedBox(width: AppSpace.md),
        ],
      ),
    );
  }
}
