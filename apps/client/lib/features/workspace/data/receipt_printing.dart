import 'package:flutter/services.dart';

/// The input must be the allow-listed result of AtlasStaffApi.receiptPreview.
/// Use plain text on the platform boundary, not HTML, URLs or staff records.
class ReceiptPrinting {
  static const channel = MethodChannel('com.otya.atlas/customer-receipt-print');

  static String printableText(Map<String, dynamic> document) {
    String amount(Object? value) => 'UGX $value';
    final issued = document['issuedAt'] as String;
    final utc = DateTime.parse(issued.endsWith('Z') ? issued : '${issued}Z');
    final local = utc.toUtc().add(const Duration(hours: 3));
    final date = local
        .toIso8601String()
        .substring(0, 16)
        .replaceFirst('T', ' ');
    final text = StringBuffer()
      ..writeln(document['companyName'])
      ..writeln(document['branchName'])
      ..writeln('CUSTOMER RECEIPT · CASH')
      ..writeln(document['reference'])
      ..writeln('$date EAT')
      ..writeln();
    for (final item in document['items'] as List<Map<String, dynamic>>) {
      text
        ..writeln(item['name'])
        ..writeln("${item['quantity']} × ${amount(item['unitPrice'])}");
      if ((item['discount'] as int) > 0) {
        text.writeln("Discount: ${amount(item['discount'])}");
      }
      text
        ..writeln("Amount: ${amount(item['total'])}")
        ..writeln();
    }
    text.writeln("Subtotal: ${amount(document['subtotal'])}");
    if ((document['discount'] as int) > 0) {
      text.writeln("Discount: ${amount(document['discount'])}");
    }
    text
      ..writeln("Tax: ${amount(document['tax'])}")
      ..writeln("TOTAL: ${amount(document['total'])}")
      ..writeln()
      ..writeln('Keep this receipt for your records.')
      ..writeln(
        'Customer copy, not a tax invoice or proof of electronic payment.',
      );
    return text.toString();
  }

  static Future<void> open(Map<String, dynamic> document) => channel
      .invokeMethod<void>('printCustomerReceipt', printableText(document));
}
