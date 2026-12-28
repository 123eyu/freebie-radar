import 'package:material_ui/material_ui.dart';

import '../design/tokens.dart';

/// 简洁的分段控件：1px 浅灰底槽 + 1px 细边白高亮块。
/// 最小高 44dp，随 `textScaler` 增高，1.5× 字号下不裁字。
class SegmentedSwitch extends StatelessWidget {
  const SegmentedSwitch({
    super.key,
    required this.labels,
    required this.selectedIndex,
    required this.onChanged,
  });

  final List<String> labels;
  final int selectedIndex;
  final ValueChanged<int> onChanged;

  @override
  Widget build(BuildContext context) {
    final colors = AppColors.of(context);
    final duration = AppMotion.of(context, AppMotion.standard);
    return Container(
      constraints: const BoxConstraints(minHeight: 44),
      padding: const EdgeInsets.all(3),
      decoration: BoxDecoration(
        color: colors.surfaceSubtle,
        borderRadius: AppRadius.mdAll,
        border: Border.all(color: colors.line),
      ),
      child: LayoutBuilder(
        builder: (context, constraints) {
          final width = constraints.maxWidth / labels.length;
          return Stack(
            children: [
              AnimatedPositioned(
                duration: duration,
                curve: AppMotion.ease,
                left: width * selectedIndex,
                top: 0,
                bottom: 0,
                width: width,
                child: DecoratedBox(
                  decoration: BoxDecoration(
                    color: colors.surface,
                    borderRadius: AppRadius.smAll,
                    border: Border.all(color: colors.line),
                  ),
                ),
              ),
              Row(
                children: [
                  for (var i = 0; i < labels.length; i += 1)
                    Expanded(
                      child: Semantics(
                        button: true,
                        selected: i == selectedIndex,
                        label: labels[i],
                        excludeSemantics: true,
                        child: InkWell(
                          borderRadius: AppRadius.smAll,
                          onTap: () => onChanged(i),
                          child: Padding(
                            padding: const EdgeInsets.symmetric(vertical: 8, horizontal: AppSpace.xs),
                            child: Center(
                              child: Text(
                                labels[i],
                                maxLines: 1,
                                overflow: TextOverflow.ellipsis,
                                style: AppType.bodyStrong.copyWith(
                                  color: i == selectedIndex ? colors.ink950 : colors.ink500,
                                  fontWeight: i == selectedIndex ? FontWeight.w600 : FontWeight.w400,
                                ),
                              ),
                            ),
                          ),
                        ),
                      ),
                    ),
                ],
              ),
            ],
          );
        },
      ),
    );
  }
}
