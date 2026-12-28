import 'package:material_ui/material_ui.dart';

/// 带眼睛显隐切换的密码输入框：切换后保持输入框焦点，并带明确的 tooltip / 无障碍标签。
class PasswordField extends StatefulWidget {
  const PasswordField({
    super.key,
    required this.controller,
    required this.labelText,
    required this.autofillHint,
    this.border = const OutlineInputBorder(),
    this.textInputAction,
    this.onSubmitted,
  });

  final TextEditingController controller;
  final String labelText;
  final String autofillHint;
  final InputBorder? border;
  final TextInputAction? textInputAction;
  final ValueChanged<String>? onSubmitted;

  @override
  State<PasswordField> createState() => _PasswordFieldState();
}

class _PasswordFieldState extends State<PasswordField> {
  final FocusNode _focusNode = FocusNode();
  bool _obscure = true;

  @override
  void dispose() {
    _focusNode.dispose();
    super.dispose();
  }

  void _toggle() {
    setState(() => _obscure = !_obscure);
    if (!_focusNode.hasFocus) _focusNode.requestFocus();
  }

  @override
  Widget build(BuildContext context) {
    final semanticsLabel = _obscure ? '显示密码' : '隐藏密码';
    return TextField(
      controller: widget.controller,
      focusNode: _focusNode,
      obscureText: _obscure,
      autocorrect: false,
      enableSuggestions: false,
      autofillHints: [widget.autofillHint],
      textInputAction: widget.textInputAction,
      onSubmitted: widget.onSubmitted,
      decoration: InputDecoration(
        labelText: widget.labelText,
        border: widget.border,
        suffixIcon: Semantics(
          label: semanticsLabel,
          button: true,
          excludeSemantics: true,
          onTap: _toggle,
          child: IconButton(
            tooltip: semanticsLabel,
            icon: Icon(_obscure ? Icons.visibility_outlined : Icons.visibility_off_outlined),
            onPressed: _toggle,
          ),
        ),
      ),
    );
  }
}
