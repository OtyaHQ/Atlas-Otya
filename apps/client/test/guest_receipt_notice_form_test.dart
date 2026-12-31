import 'package:flutter_test/flutter_test.dart';
import 'package:material_ui/material_ui.dart';
import 'package:opoint_client/features/workspace/presentation/guest_receipt_notice_form.dart';

void main() {
  testWidgets('guest SMS needs number and two confirmations and sends once', (
    tester,
  ) async {
    final numbers = <String>[];
    await tester.pumpWidget(
      MaterialApp(
        home: Scaffold(
          body: SingleChildScrollView(
            child: GuestReceiptNoticeForm(
              busy: false,
              onSend: numbers.add,
            ),
          ),
        ),
      ),
    );
    await tester.tap(find.text('Send guest receipt confirmation'));
    await tester.pumpAndSettle();
    final send = find.widgetWithText(OutlinedButton, 'Send SMS confirmation');
    expect(tester.widget<OutlinedButton>(send).onPressed, isNull);
    await tester.enterText(find.byType(TextField), '0700 000 001');
    await tester.pump();
    await tester.tap(find.text('Customer has the paper receipt and requests SMS.'));
    await tester.pump();
    expect(tester.widget<OutlinedButton>(send).onPressed, isNull);
    await tester.tap(find.text('I confirmed the number with the customer.'));
    await tester.pump();
    await tester.ensureVisible(send);
    await tester.tap(send);
    await tester.pump();
    expect(numbers, ['+256700000001']);
    expect(tester.widget<OutlinedButton>(send).onPressed, isNull);
    expect(tester.widget<TextField>(find.byType(TextField)).controller!.text, '');
  });
}
