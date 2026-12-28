import 'dart:convert';

import 'package:flutter_test/flutter_test.dart';
import 'package:http/http.dart' as http;
import 'package:http/testing.dart';
import 'package:opoint_client/features/auth/data/oid_auth_repository.dart';

class MemoryTokenStore implements SessionTokenStore {
  String? accessToken;
  String? refreshToken;

  @override
  Future<String?> readAccessToken() async => accessToken;

  @override
  Future<String?> readRefreshToken() async => refreshToken;

  @override
  Future<void> saveTokens({
    required String accessToken,
    required String refreshToken,
  }) async {
    this.accessToken = accessToken;
    this.refreshToken = refreshToken;
  }

  @override
  Future<void> clear() async {
    accessToken = null;
    refreshToken = null;
  }
}

http.Response jsonResponse(Map<String, dynamic> body, int status) {
  return http.Response(
    jsonEncode(body),
    status,
    headers: {'content-type': 'application/json'},
  );
}

void main() {
  test('agency history uses a scoped read-only gateway request', () async {
    final repository = OidAuthRepository(
      tokenStore: MemoryTokenStore()..accessToken = 'saved-access',
      client: MockClient((request) async {
        expect(request.method, 'GET');
        expect(request.url.path, '/v1/opoint/agency/operations');
        expect(request.headers['authorization'], 'Bearer saved-access');
        expect(request.headers['x-company-id'], 'company-otya');
        return jsonResponse({
          'data': [
            {
              'operation_type': 'CASH_IN',
              'provider_code': 'MTN_MOMO',
              'amount': 12000,
              'status': 'UNKNOWN',
              'recording_mode': 'MANUAL',
            },
          ],
        }, 200);
      }),
    );
    final records = await repository.loadAgencyHistory(
      companyId: 'company-otya',
    );
    expect(records.single.amount, 12000);
    expect(records.single.operationType, 'CASH_IN');
    expect(records.single.status, 'UNKNOWN');
  });

  test('agency history fails closed on denial or malformed money', () async {
    for (final status in [403, 200]) {
      final repository = OidAuthRepository(
        tokenStore: MemoryTokenStore()..accessToken = 'saved-access',
        client: MockClient(
          (request) async => jsonResponse({
            'data': [
              {
                'operation_type': 'CASH_OUT',
                'provider_code': 'MTN_MOMO',
                'amount': '1000',
                'status': 'UNKNOWN',
              },
            ],
          }, status),
        ),
      );
      await expectLater(
        repository.loadAgencyHistory(companyId: 'company-otya'),
        throwsA(isA<OpointAuthException>()),
      );
    }
  });

  test('phone verification capability is read from the Opoint API', () async {
    final seen = <http.Request>[];
    final repository = OidAuthRepository(
      tokenStore: MemoryTokenStore(),
      client: MockClient((request) async {
        seen.add(request);
        expect(request.method, 'GET');
        expect(request.url.path, '/v1/opoint/capabilities');
        return jsonResponse({'phoneVerificationEnabled': true}, 200);
      }),
    );

    expect(await repository.phoneVerificationEnabled(), isTrue);
    expect(seen, hasLength(1));
  });

  test(
    'Opoint phone verification uses product routes and company scope',
    () async {
      final store = MemoryTokenStore()..accessToken = 'saved-access';
      final seen = <http.Request>[];
      final repository = OidAuthRepository(
        tokenStore: store,
        client: MockClient((request) async {
          seen.add(request);
          expect(request.headers['authorization'], 'Bearer saved-access');
          expect(request.headers['x-company-id'], 'company-otya');
          if (request.url.path == '/v1/opoint/account/phone/request') {
            return jsonResponse({'ok': true, 'status': 'accepted'}, 202);
          }
          if (request.url.path == '/v1/opoint/account/phone/verify') {
            return jsonResponse({'ok': true, 'status': 'verified'}, 200);
          }
          return jsonResponse({'error': 'unexpected_route'}, 404);
        }),
      );

      await repository.requestPhoneVerification(
        companyId: 'company-otya',
        phoneNumber: '+256700123456',
      );
      await repository.verifyPhoneVerification(
        companyId: 'company-otya',
        otp: 'a1234',
      );

      expect(seen, hasLength(2));
      final requestBody = jsonDecode(seen[0].body) as Map<String, dynamic>;
      final verifyBody = jsonDecode(seen[1].body) as Map<String, dynamic>;
      expect(requestBody, {'phone_number': '+256700123456'});
      expect(verifyBody, {'otp': 'A1234'});
    },
  );

  test(
    'phone request never reports an unrecognized status as accepted',
    () async {
      for (final status in [null, 'unknown', 'unexpected']) {
        final repository = OidAuthRepository(
          tokenStore: MemoryTokenStore()..accessToken = 'saved-access',
          client: MockClient(
            (_) async => jsonResponse({'ok': true, 'status': status}, 202),
          ),
        );
        expect(
          await repository.requestPhoneVerification(
            companyId: 'company-otya',
            phoneNumber: '+256700123456',
          ),
          'unknown',
        );
      }
    },
  );

  test(
    'Opoint phone verification rejects invalid phone and code formats locally',
    () async {
      final store = MemoryTokenStore()..accessToken = 'saved-access';
      final repository = OidAuthRepository(
        tokenStore: store,
        client: MockClient(
          (_) async => jsonResponse({'ok': true, 'status': 'accepted'}, 202),
        ),
      );

      await expectLater(
        repository.requestPhoneVerification(
          companyId: 'company-otya',
          phoneNumber: '0700123456',
        ),
        throwsA(isA<OpointAuthException>()),
      );
      await expectLater(
        repository.verifyPhoneVerification(
          companyId: 'company-otya',
          otp: '12345',
        ),
        throwsA(isA<OpointAuthException>()),
      );
    },
  );
  test('password setup requests a code from the shared OID account', () async {
    final seen = <http.Request>[];
    final repository = OidAuthRepository(
      tokenStore: MemoryTokenStore(),
      client: MockClient((request) async {
        seen.add(request);
        expect(request.url.path, '/v1/auth/forgot-password');
        return jsonResponse({
          'ok': true,
          'message': 'If that email exists, a verification code has been sent.',
        }, 200);
      }),
    );

    await repository.requestPasswordReset(email: ' Person@Example.com ');

    expect(seen, hasLength(1));
    final body = jsonDecode(seen.single.body) as Map<String, dynamic>;
    expect(body['email'], 'person@example.com');
  });

  test(
    'password reset updates the same OID account using its email code',
    () async {
      final store = MemoryTokenStore();
      final seen = <http.Request>[];
      final repository = OidAuthRepository(
        tokenStore: store,
        client: MockClient((request) async {
          seen.add(request);
          expect(request.url.path, '/v1/auth/reset-password');
          return jsonResponse({
            'ok': true,
            'message': 'Password updated successfully. Please sign in again.',
          }, 200);
        }),
      );

      await repository.resetPassword(
        email: ' PERSON@example.com ',
        otp: 'a1234',
        newPassword: 'new-secure-password',
      );

      final body = jsonDecode(seen.single.body) as Map<String, dynamic>;
      expect(body['email'], 'person@example.com');
      expect(body['otp'], 'A1234');
      expect(body['new_password'], 'new-secure-password');
    },
  );

  test(
    'sign-in uses OID then loads active and pending Opoint memberships',
    () async {
      final store = MemoryTokenStore();
      final seen = <Uri>[];
      final client = MockClient((request) async {
        seen.add(request.url);
        if (request.url.path == '/v1/auth/login') {
          final body = jsonDecode(request.body) as Map<String, dynamic>;
          expect(body['identifier'], '3id35189');
          expect(body['password'], 'correct-horse');
          expect(request.url.host, 'api.otya.site');
          return jsonResponse({
            'ok': true,
            'access_token': 'access-token',
            'refresh_token': 'refresh-token',
            'user': {
              'id': 'identity-1',
              'otya_id': '3id35189',
              'email': 'owner@example.com',
              'is_verified': true,
            },
          }, 200);
        }
        if (request.url.path == '/v1/opoint/me') {
          expect(request.headers['authorization'], 'Bearer access-token');
          return jsonResponse({
            'data': {
              'memberships': [
                {
                  'membership_id': 'membership-1',
                  'company_id': 'company-1',
                  'company_name': 'Otya Holdings',
                  'company_slug': 'otya-holdings',
                  'display_name': 'Owner',
                  'role_key': 'OWNER',
                  'branch_name': 'Main branch',
                },
              ],
            },
          }, 200);
        }
        if (request.url.path == '/v1/opoint/me/pending-memberships') {
          return jsonResponse({
            'data': [
              {
                'membership_id': 'membership-2',
                'company_id': 'company-2',
                'company_name': 'Pending Company',
                'display_name': 'Owner',
                'role_key': 'MANAGER',
                'created_at': '2026-11-24T00:00:00Z',
              },
            ],
          }, 200);
        }
        return jsonResponse({'error': 'unexpected_route'}, 404);
      });

      final repository = OidAuthRepository(tokenStore: store, client: client);

      final session = await repository.signIn(
        identifier: ' 3ID35189 ',
        password: 'correct-horse',
      );

      expect(store.accessToken, 'access-token');
      expect(store.refreshToken, 'refresh-token');
      expect(session.userId, 'identity-1');
      expect(session.emailVerified, isTrue);
      expect(session.memberships, hasLength(1));
      expect(session.memberships.single.companyName, 'Otya Holdings');
      expect(session.memberships.single.role, 'OWNER');
      expect(session.pendingMemberships, hasLength(1));
      expect(seen.map((uri) => uri.path), [
        '/v1/auth/login',
        '/v1/opoint/me',
        '/v1/opoint/me/pending-memberships',
      ]);
    },
  );

  test('legacy 2IS Otya IDs remain accepted during the transition', () async {
    final store = MemoryTokenStore();
    final client = MockClient((request) async {
      if (request.url.path == '/v1/auth/login') {
        final body = jsonDecode(request.body) as Map<String, dynamic>;
        expect(body['identifier'], '2IS12345678');
        return jsonResponse({
          'ok': true,
          'access_token': 'legacy-access',
          'refresh_token': 'legacy-refresh',
          'user': {
            'id': 'existing-identity',
            'otya_id': '2IS12345678',
            'email': 'existing@example.com',
            'is_verified': true,
          },
        }, 200);
      }
      if (request.url.path == '/v1/opoint/me') {
        return jsonResponse({
          'data': {'memberships': []},
        }, 200);
      }
      if (request.url.path == '/v1/opoint/me/pending-memberships') {
        return jsonResponse({'data': []}, 200);
      }
      return jsonResponse({'error': 'unexpected_route'}, 404);
    });
    final repository = OidAuthRepository(tokenStore: store, client: client);

    final session = await repository.signIn(
      identifier: ' 2is12345678 ',
      password: 'existing-password',
    );

    expect(session.userId, 'existing-identity');
    expect(store.accessToken, 'legacy-access');
  });

  test('invitation redemption requires an exact token and reloads pending membership', () async {
    final store = MemoryTokenStore()
      ..accessToken = 'saved-access'
      ..refreshToken = 'saved-refresh';
    final validToken = 'a' * 64;
    final seen = <http.Request>[];
    final client = MockClient((request) async {
      seen.add(request);
      if (request.url.path == '/v1/opoint/staff/invitations/accept') {
        expect(request.headers['authorization'], 'Bearer saved-access');
        final body = jsonDecode(request.body) as Map<String, dynamic>;
        expect(body['token'], validToken);
        return jsonResponse({
          'data': {
            'companyId': 'company-2',
            'membershipId': 'membership-2',
            'roleKey': 'MANAGER',
            'status': 'PENDING',
          },
          'message': 'Invitation accepted.',
        }, 201);
      }
      if (request.url.path == '/v1/auth/verify') {
        return jsonResponse({
          'ok': true,
          'user_id': 'identity-1',
          'email': 'staff@example.com',
          'email_verified': true,
        }, 200);
      }
      if (request.url.path == '/v1/opoint/me') {
        return jsonResponse({
          'data': {'memberships': []},
        }, 200);
      }
      if (request.url.path == '/v1/opoint/me/pending-memberships') {
        return jsonResponse({
          'data': [
            {
              'membership_id': 'membership-2',
              'company_name': 'Example Company',
              'role_key': 'MANAGER',
              'created_at': '2026-11-24T08:00:00Z',
            },
          ],
        }, 200);
      }
      return jsonResponse({'error': 'unexpected_route'}, 404);
    });
    final repository = OidAuthRepository(tokenStore: store, client: client);

    final updated = await repository.acceptInvitation(validToken);

    expect(updated.userId, 'identity-1');
    expect(updated.email, 'staff@example.com');
    expect(updated.memberships, isEmpty);
    expect(updated.pendingMemberships, hasLength(1));
    expect(updated.pendingMemberships.single.companyName, 'Example Company');
    expect(seen.first.url.path, '/v1/opoint/staff/invitations/accept');
    expect(seen.map((request) => request.url.path), [
      '/v1/opoint/staff/invitations/accept',
      '/v1/auth/verify',
      '/v1/opoint/me',
      '/v1/opoint/me/pending-memberships',
    ]);
  });

  test(
    'partial OID session response is rejected without storing tokens',
    () async {
      final store = MemoryTokenStore();
      final repository = OidAuthRepository(
        tokenStore: store,
        client: MockClient(
          (_) async => jsonResponse({
            'ok': true,
            'access_token': 'access-token',
            'user': {'id': 'identity-1', 'email': 'owner@example.com'},
          }, 200),
        ),
      );

      await expectLater(
        repository.signIn(identifier: '3id35189', password: 'correct-horse'),
        throwsA(isA<OpointAuthException>()),
      );
      expect(store.accessToken, isNull);
      expect(store.refreshToken, isNull);
    },
  );

  test('identity outage does not erase a previously stored session', () async {
    final store = MemoryTokenStore()
      ..accessToken = 'saved-access'
      ..refreshToken = 'saved-refresh';
    final repository = OidAuthRepository(
      tokenStore: store,
      client: MockClient(
        (_) async => jsonResponse({'error': 'temporarily_unavailable'}, 503),
      ),
    );

    await expectLater(
      repository.restoreSession(),
      throwsA(isA<OpointAuthException>()),
    );
    expect(store.accessToken, 'saved-access');
    expect(store.refreshToken, 'saved-refresh');
  });

  for (final status in [403, 429, 503, 200]) {
    test(
      'uncertain refresh response ($status) preserves saved tokens',
      () async {
        final store = MemoryTokenStore()
          ..accessToken = 'expired-access'
          ..refreshToken = 'saved-refresh';
        final repository = OidAuthRepository(
          tokenStore: store,
          client: MockClient((request) async {
            if (request.url.path == '/v1/auth/verify') {
              return jsonResponse({'ok': false}, 401);
            }
            expect(request.url.path, '/v1/auth/refresh');
            return jsonResponse({'error': 'temporarily_unavailable'}, status);
          }),
        );

        await expectLater(
          repository.restoreSession(),
          throwsA(
            isA<OpointAuthException>().having(
              (error) => error.code,
              'code',
              'session_verification_unavailable',
            ),
          ),
        );
        expect(store.accessToken, 'expired-access');
        expect(store.refreshToken, 'saved-refresh');
      },
    );
  }

  test('invalid refresh token clears the local session', () async {
    final store = MemoryTokenStore()
      ..accessToken = 'expired-access'
      ..refreshToken = 'revoked-refresh';
    final repository = OidAuthRepository(
      tokenStore: store,
      client: MockClient((request) async {
        if (request.url.path == '/v1/auth/verify') {
          return jsonResponse({'ok': false}, 401);
        }
        if (request.url.path == '/v1/auth/refresh') {
          return jsonResponse({'error': 'invalid_refresh_token'}, 401);
        }
        return jsonResponse({'error': 'unexpected_route'}, 404);
      }),
    );

    expect(await repository.restoreSession(), isNull);
    expect(store.accessToken, isNull);
    expect(store.refreshToken, isNull);
  });
}
