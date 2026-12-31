import 'dart:convert';

import 'package:flutter_secure_storage/flutter_secure_storage.dart';
import 'package:flutter_test/flutter_test.dart';
import 'package:material_ui/material_ui.dart';
import 'package:http/http.dart' as http;
import 'package:http/testing.dart';
import 'package:opoint_client/features/workspace/data/atlas_staff_api.dart';
import 'package:opoint_client/features/workspace/data/receipt_printing.dart';
import 'package:opoint_client/features/workspace/domain/workspace_section.dart';
import 'package:opoint_client/features/workspace/presentation/workspace_shell.dart';
import 'package:opoint_client/features/workspace/presentation/staff_operations_panel.dart';

void main() {
  test('staff operations are role-focused, not provider apps', () {
    expect(staffSections('CASHIER'), contains(WorkspaceSection.retail));
    expect(staffSections('CASHIER'), isNot(contains(WorkspaceSection.people)));
    expect(staffSections('AGENT'), contains(WorkspaceSection.mobileMoney));
    expect(staffSections('AGENT'), isNot(contains(WorkspaceSection.retail)));
    final owner = staffSections('OWNER');
    expect(owner, contains(WorkspaceSection.people));
    expect(staffHomeSections(owner), isNot(contains(WorkspaceSection.people)));
    expect(
      staffHomeSections(owner),
      isNot(contains(WorkspaceSection.settings)),
    );
    expect(staffHomeSections(owner), contains(WorkspaceSection.retail));
  });

  test('receipt preview requires a matching issued cash document', () {
    final line = {
      'name': 'Cable',
      'quantity': 2,
      'unitPrice': 2500,
      'discount': 0,
      'total': 5000,
      'customerPhone': 'must-not-be-projected',
    };
    final doc = {
      'reference': 'TX-123',
      'companyName': 'Otya test',
      'branchName': 'Main',
      'issuedAt': '2026-12-31T08:00:00Z',
      'currency': 'UGX',
      'paymentMethod': 'CASH',
      'subtotal': 5000,
      'discount': 0,
      'tax': 0,
      'total': 5000,
      'items': [line],
      'customerPhone': 'must-not-be-projected',
    };
    final record = {
      'saleStatus': 'COMPLETED',
      'paymentState': 'CASH_RECORDED',
      'receiptStatus': 'ISSUED',
      'paymentMethod': 'CASH',
      'receiptNumber': 'TX-123',
      'branchName': 'Main',
      'totalAmount': 5000,
      'items': [line],
      'customerReceipt': doc,
    };
    final preview = AtlasStaffApi.receiptPreview(record);
    expect(preview?['total'], 5000);
    expect(preview?.containsKey('customerPhone'), false);
    final items = preview?['items'] as List<Map<String, dynamic>>;
    expect(items.single.containsKey('customerPhone'), false);
    final paper = ReceiptPrinting.printableText(preview!);
    expect(paper, contains('2026-12-31 11:00 EAT'));
    expect(paper, contains('TOTAL: UGX 5000'));
    expect(paper, isNot(contains('must-not-be-projected')));
    expect(paper, isNot(contains('customerPhone')));
    expect(
      AtlasStaffApi.receiptPreview({...record, 'receiptStatus': 'VOIDED'}),
      isNull,
    );
    expect(
      AtlasStaffApi.receiptPreview({
        ...record,
        'customerReceipt': {...doc, 'total': 6000},
      }),
      isNull,
    );
    expect(
      AtlasStaffApi.receiptPreview({
        ...record,
        'items': [
          {...line, 'quantity': 1},
        ],
      }),
      isNull,
    );
  });

  testWidgets(
    'printing requires a fresh issued receipt and never posts a sale',
    (tester) async {
      FlutterSecureStorage.setMockInitialValues({});
      var lookups = 0;
      var prints = 0;
      var voided = false;
      final messenger =
          TestDefaultBinaryMessengerBinding.instance.defaultBinaryMessenger;
      messenger.setMockMethodCallHandler(ReceiptPrinting.channel, (call) async {
        prints++;
        expect(call.method, 'printCustomerReceipt');
        expect(call.arguments, contains('TOTAL: UGX 5000'));
        expect(call.arguments, isNot(contains('private-phone')));
        return null;
      });
      addTearDown(() {
        messenger.setMockMethodCallHandler(ReceiptPrinting.channel, null);
      });
      final line = {
        'name': 'Cable <test>',
        'quantity': 2,
        'unitPrice': 2500,
        'discount': 0,
        'total': 5000,
      };
      final api = AtlasStaffApi(
        client: MockClient((request) async {
          expect(request.method, 'GET');
          final path = request.url.path;
          if (path == '/v1/atlas/retail/purchase-lookup') lookups++;
          final data = switch (path) {
            '/v1/atlas/branches' => {
              'data': [
                {'id': 'branch-a', 'name': 'Main'},
              ],
            },
            '/v1/atlas/products' => {'data': []},
            '/v1/atlas/capabilities' => {'reviewedCashCheckout': false},
            '/v1/atlas/sales' => {
              'data': [
                {
                  'receipt_number': 'TX-123',
                  'total_amount': 5000,
                  'status': 'COMPLETED',
                },
              ],
            },
            '/v1/atlas/retail/purchase-lookup' => {
              'data': {
                'receiptNumber': 'TX-123',
                'currency': 'UGX',
                'totalAmount': 5000,
                'saleStatus': 'COMPLETED',
                'paymentState': 'CASH_RECORDED',
                'receiptStatus': voided ? 'VOIDED' : 'ISSUED',
                'paymentMethod': 'CASH',
                'branchName': 'Main',
                'items': [line],
                'customerReceipt': {
                  'reference': 'TX-123',
                  'companyName': 'Example shop',
                  'branchName': 'Main',
                  'issuedAt': '2026-12-31 08:00:00',
                  'currency': 'UGX',
                  'paymentMethod': 'CASH',
                  'subtotal': 5000,
                  'discount': 0,
                  'tax': 0,
                  'total': 5000,
                  'items': [line],
                  'customerPhone': 'private-phone',
                },
              },
            },
            _ => throw StateError('Unexpected route'),
          };
          return http.Response(jsonEncode(data), 200);
        }),
        apiBase: 'https://gateway.example/v1',
        accessToken: () async => 'test',
      );
      await tester.pumpWidget(
        MaterialApp(
          home: Scaffold(
            body: SingleChildScrollView(
              child: StaffOperationsPanel(
                api: api,
                companyId: 'company-a',
                identitySubject: 'staff-a',
                role: 'CASHIER',
                retail: true,
              ),
            ),
          ),
        ),
      );
      await tester.pumpAndSettle();
      expect(find.text('Print customer receipt'), findsNothing);
      await tester.tap(find.text('Transactions'));
      await tester.pumpAndSettle();
      await tester.tap(find.text('TX-123'));
      await tester.pumpAndSettle();
      final button = find.text('Print customer receipt');
      await tester.ensureVisible(button);
      await tester.tap(button);
      await tester.pumpAndSettle();
      expect(lookups, 2);
      expect(prints, 1);
      voided = true;
      await tester.ensureVisible(button);
      await tester.tap(button);
      await tester.pumpAndSettle();
      expect(lookups, 3);
      expect(prints, 1);
      expect(button, findsNothing);
    },
  );

  testWidgets('transaction details are loaded only in sales history', (
    tester,
  ) async {
    FlutterSecureStorage.setMockInitialValues({});
    final visited = <String>[];
    final api = AtlasStaffApi(
      client: MockClient((request) async {
        final path = request.url.path;
        visited.add(path);
        expect(request.method, 'GET');
        final data = switch (path) {
          '/v1/atlas/branches' => {
            'data': [
              {'id': 'branch-a', 'name': 'Main'},
            ],
          },
          '/v1/atlas/products' => {'data': []},
          '/v1/atlas/capabilities' => {'reviewedCashCheckout': false},
          '/v1/atlas/sales' => {
            'data': [
              {
                'receipt_number': 'TX-123',
                'total_amount': 5000,
                'status': 'COMPLETED',
              },
            ],
          },
          '/v1/atlas/retail/purchase-lookup' => {
            'data': {
              'receiptNumber': 'TX-123',
              'currency': 'UGX',
              'totalAmount': 5000,
              'saleStatus': 'COMPLETED',
              'paymentState': 'CASH_RECORDED',
            },
          },
          _ => throw StateError('Unexpected route'),
        };
        return http.Response(jsonEncode(data), 200);
      }),
      apiBase: 'https://gateway.example/v1',
      accessToken: () async => 'test',
    );
    await tester.pumpWidget(
      MaterialApp(
        home: Scaffold(
          body: SingleChildScrollView(
            child: StaffOperationsPanel(
              api: api,
              companyId: 'company-a',
              identitySubject: 'staff-a',
              role: 'CASHIER',
              retail: true,
            ),
          ),
        ),
      ),
    );
    await tester.pumpAndSettle();
    expect(visited, isNot(contains('/v1/atlas/sales')));
    expect(find.text('Transaction details'), findsNothing);
    expect(find.text('TX-123'), findsNothing);
    await tester.tap(find.text('Transactions'));
    await tester.pumpAndSettle();
    expect(visited, contains('/v1/atlas/sales'));
    expect(find.text('TX-123'), findsOneWidget);
    expect(find.text('Transaction details'), findsNothing);
    await tester.tap(find.text('TX-123'));
    await tester.pumpAndSettle();
    expect(visited, contains('/v1/atlas/retail/purchase-lookup'));
    expect(find.text('Transaction details'), findsOneWidget);
    expect(find.text('Cash recorded; reconcile with drawer.'), findsOneWidget);
  });

  test(
    'native cash registration uses scoped gateway and immutable key',
    () async {
      const key = 'aabbccddeeff00112233445566778899';
      var calls = 0;
      final api = AtlasStaffApi(
        client: MockClient((request) async {
          calls++;
          expect(
            request.url.toString(),
            'https://gateway.example/v1/atlas/sales',
          );
          expect(request.method, 'POST');
          expect(request.headers['authorization'], 'Bearer test');
          expect(request.headers['x-company-id'], 'company-a');
          expect(request.headers['x-branch-id'], 'branch-a');
          expect(request.headers['idempotency-key'], key);
          expect(
            (jsonDecode(request.body) as Map<String, dynamic>)['paymentMethod'],
            'CASH',
          );
          expect(request.followRedirects, false);
          return http.Response('{"data":{"receiptNumber":"R-1"}}', 201);
        }),
        apiBase: 'https://gateway.example/v1',
        accessToken: () async => 'test',
      );
      await expectLater(
        api.request(AtlasStaffOperation.cashSale, companyId: 'company-a'),
        throwsA(isA<AtlasStaffFailure>()),
      );
      expect(calls, 0);
      final outcome = await api.request(
        AtlasStaffOperation.cashSale,
        companyId: 'company-a',
        branchId: 'branch-a',
        key: key,
        body: {'paymentMethod': 'CASH'},
      );
      expect(AtlasStaffApi.object(outcome)['receiptNumber'], 'R-1');
      expect(calls, 1);
    },
  );
}
