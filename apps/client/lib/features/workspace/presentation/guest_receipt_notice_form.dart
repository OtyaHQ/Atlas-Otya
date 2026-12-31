import 'package:material_ui/material_ui.dart';

/// Shown only for the server-authorized completed transaction. The number is
/// temporary and never retained in app storage.
class GuestReceiptNoticeForm extends StatefulWidget {
  const GuestReceiptNoticeForm({
    required this.busy,
    required this.onSend,
    super.key,
  });

  final bool busy;
  final ValueChanged<String> onSend;

  @override
  State<GuestReceiptNoticeForm> createState() => _GuestReceiptNoticeFormState();
}

class _GuestReceiptNoticeFormState extends State<GuestReceiptNoticeForm> {
  final phone = TextEditingController();
  bool consent = false;
  bool confirmed = false;
  bool submitted = false;

  String get normalized {
    final value = phone.text.trim().replaceAll(RegExp(r'[ -]'), '');
    if (RegExp(r'^07\d{8}$').hasMatch(value)) {
      return '+256${value.substring(1)}';
    }
    if (RegExp(r'^2567\d{8}$').hasMatch(value)) return '+$value';
    return value;
  }

  @override
  void dispose() {
    phone.dispose();
    super.dispose();
  }

  @override
  Widget build(BuildContext context) {
    final valid = RegExp(r'^\+2567\d{8}$').hasMatch(normalized);
    final disabled = widget.busy || submitted;
    return ExpansionTile(
      title: const Text('Send guest receipt confirmation'),
      children: [
        const Text(
          'Give the printed receipt first. Send only if the customer requests a private receipt link.',
        ),
        TextField(
          controller: phone,
          enabled: !disabled,
          maxLength: 32,
          keyboardType: TextInputType.phone,
          decoration: const InputDecoration(
            labelText: 'Customer mobile number',
          ),
          onChanged: (_) => setState(() {}),
        ),
        CheckboxListTile(
          value: consent,
          onChanged: disabled
              ? null
              : (value) => setState(() => consent = value == true),
          title: const Text('Customer has the paper receipt and requests SMS.'),
        ),
        CheckboxListTile(
          value: confirmed,
          onChanged: disabled
              ? null
              : (value) => setState(() => confirmed = value == true),
          title: const Text('I confirmed the number with the customer.'),
        ),
        OutlinedButton(
          onPressed: disabled || !valid || !consent || !confirmed
              ? null
              : () {
                  final number = normalized;
                  setState(() {
                    submitted = true;
                    phone.clear();
                    consent = false;
                    confirmed = false;
                  });
                  widget.onSend(number);
                },
          child: const Text('Send SMS confirmation'),
        ),
      ],
    );
  }
}
