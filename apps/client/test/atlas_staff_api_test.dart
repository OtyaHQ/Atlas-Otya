import 'dart:convert';

import 'package:flutter_test/flutter_test.dart';
import 'package:http/http.dart' as http;
import 'package:http/testing.dart';
import 'package:opoint_client/features/workspace/data/atlas_staff_api.dart';
import 'package:opoint_client/features/workspace/domain/workspace_section.dart';
import 'package:opoint_client/features/workspace/presentation/workspace_shell.dart';

void main() {
  test('staff operations are role-focused, not provider apps', () {
    expect(staffSections('CASHIER'), contains(WorkspaceSection.retail));
    expect(staffSections('CASHIER'), isNot(contains(WorkspaceSection.people)));
    expect(staffSections('AGENT'), contains(WorkspaceSection.mobileMoney));
    expect(staffSections('AGENT'), isNot(contains(WorkspaceSection.retail)));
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
