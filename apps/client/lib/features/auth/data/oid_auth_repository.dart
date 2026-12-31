import 'dart:convert';

import 'package:flutter_secure_storage/flutter_secure_storage.dart';
import 'package:http/http.dart' as http;

import '../../workspace/data/atlas_staff_api.dart';

String _string(dynamic value) => value is String ? value.trim() : '';

String? _nullableString(dynamic value) {
  final result = _string(value);
  return result.isEmpty ? null : result;
}

abstract interface class SessionTokenStore {
  Future<String?> readAccessToken();
  Future<String?> readRefreshToken();
  Future<void> saveTokens({
    required String accessToken,
    required String refreshToken,
  });
  Future<void> clear();
}

class SecureSessionTokenStore implements SessionTokenStore {
  SecureSessionTokenStore({FlutterSecureStorage? storage})
    : _storage =
          storage ??
          const FlutterSecureStorage(
            aOptions: AndroidOptions(encryptedSharedPreferences: true),
          );

  static const _accessKey = 'opoint_access_token';
  static const _refreshKey = 'opoint_refresh_token';

  final FlutterSecureStorage _storage;

  @override
  Future<String?> readAccessToken() => _storage.read(key: _accessKey);

  @override
  Future<String?> readRefreshToken() => _storage.read(key: _refreshKey);

  @override
  Future<void> saveTokens({
    required String accessToken,
    required String refreshToken,
  }) async {
    await _storage.write(key: _accessKey, value: accessToken);
    await _storage.write(key: _refreshKey, value: refreshToken);
  }

  @override
  Future<void> clear() async {
    await _storage.delete(key: _accessKey);
    await _storage.delete(key: _refreshKey);
  }
}

class OpointMembership {
  const OpointMembership({
    required this.membershipId,
    required this.companyId,
    required this.companyName,
    required this.companySlug,
    required this.displayName,
    required this.role,
    required this.branchName,
  });

  final String membershipId;
  final String companyId;
  final String companyName;
  final String companySlug;
  final String displayName;
  final String role;
  final String? branchName;

  factory OpointMembership.fromJson(Map<String, dynamic> json) {
    return OpointMembership(
      membershipId: _string(json['membership_id']),
      companyId: _string(json['company_id']),
      companyName: _string(json['company_name']),
      companySlug: _string(json['company_slug']),
      displayName: _string(json['display_name']),
      role: _string(json['role_key']),
      branchName: _nullableString(json['branch_name']),
    );
  }
}

class OpointPendingMembership {
  const OpointPendingMembership({
    required this.membershipId,
    required this.companyName,
    required this.role,
    required this.createdAt,
  });

  final String membershipId;
  final String companyName;
  final String role;
  final String createdAt;

  factory OpointPendingMembership.fromJson(Map<String, dynamic> json) {
    return OpointPendingMembership(
      membershipId: _string(json['membership_id']),
      companyName: _string(json['company_name']),
      role: _string(json['role_key']),
      createdAt: _string(json['created_at']),
    );
  }
}

class OpointSession {
  const OpointSession({
    required this.accessToken,
    required this.refreshToken,
    required this.userId,
    required this.email,
    required this.emailVerified,
    required this.memberships,
    required this.pendingMemberships,
  });

  final String accessToken;
  final String refreshToken;
  final String userId;
  final String email;
  final bool emailVerified;
  final List<OpointMembership> memberships;
  final List<OpointPendingMembership> pendingMemberships;
}

/// Read-only agency history; no customer reference or provider credential is retained.
class AgencyHistoryRecord {
  const AgencyHistoryRecord({
    required this.operationType,
    required this.provider,
    required this.amount,
    required this.status,
    required this.recordingMode,
  });

  final String operationType;
  final String provider;
  final int amount;
  final String status;
  final String recordingMode;

  factory AgencyHistoryRecord.fromJson(Map<String, dynamic> json) {
    final type = _string(json['operation_type']);
    final provider = _string(json['provider_code']);
    final status = _string(json['status']);
    final mode = _string(json['recording_mode']);
    final amount = json['amount'];
    if (type.isEmpty ||
        provider.isEmpty ||
        status.isEmpty ||
        amount is! int ||
        amount <= 0) {
      throw const OpointAuthException(
        'Atlas could not verify the format of the agency record.',
        code: 'agency_history_invalid',
      );
    }
    return AgencyHistoryRecord(
      operationType: type,
      provider: provider,
      amount: amount,
      status: status,
      recordingMode: mode,
    );
  }
}

abstract interface class AgencyHistoryRepository {
  Future<List<AgencyHistoryRecord>> loadAgencyHistory({
    required String companyId,
  });
}

abstract interface class OpointSessionRepository {
  Future<OpointSession?> restoreSession();
  Future<OpointSession> signIn({
    required String identifier,
    required String password,
    String? totpCode,
    String? recoveryCode,
  });
  Future<OpointSession> acceptInvitation(String token);
  Future<void> requestPasswordReset({required String email});
  Future<void> resetPassword({
    required String email,
    required String otp,
    required String newPassword,
  });
  Future<bool> phoneVerificationEnabled();
  Future<String> requestPhoneVerification({
    required String companyId,
    required String phoneNumber,
  });
  Future<void> verifyPhoneVerification({
    required String companyId,
    required String otp,
  });
  Future<void> signOut();
}

class OpointAuthException implements Exception {
  const OpointAuthException(this.message, {this.code});

  final String message;
  final String? code;

  @override
  String toString() => message;
}

class OidAuthRepository
    implements
        OpointSessionRepository,
        AgencyHistoryRepository,
        AtlasStaffOperationsProvider {
  OidAuthRepository({
    required this._tokenStore,
    http.Client? client,
    this.apiBase = 'https://api.otya.site/v1',
  }) : _client = client ?? http.Client();

  final SessionTokenStore _tokenStore;
  final http.Client _client;
  final String apiBase;
  @override
  late final AtlasStaffApi staffApi = AtlasStaffApi(
    client: _client,
    apiBase: apiBase,
    accessToken: _tokenStore.readAccessToken,
  );

  Uri _uri(String path) => Uri.parse('$apiBase$path');

  Map<String, String> get _jsonHeaders => const {
    'Accept': 'application/json',
    'Content-Type': 'application/json',
  };

  /// Loads company memberships from Atlas; an Otya ID alone grants no company access.
  Future<OpointSession> _loadWorkspace({
    required String accessToken,
    required String refreshToken,
    required String userId,
    required String email,
    required bool emailVerified,
  }) async {
    final headers = {
      'Accept': 'application/json',
      'Authorization': 'Bearer $accessToken',
    };

    final responses = await Future.wait([
      _client.get(_uri('/opoint/me'), headers: headers),
      _client.get(_uri('/opoint/me/pending-memberships'), headers: headers),
    ]);

    final activeJson = _decode(responses[0]);
    final pendingJson = _decode(responses[1]);

    if (responses.any(
      (response) => response.statusCode == 401 || response.statusCode == 403,
    )) {
      await _tokenStore.clear();
      throw const OpointAuthException(
        'This Otya ID does not currently have access to Atlas.',
        code: 'company_access_denied',
      );
    }
    if (responses.any(
      (response) => response.statusCode < 200 || response.statusCode >= 300,
    )) {
      throw const OpointAuthException(
        'The Atlas membership service is temporarily unavailable.',
        code: 'membership_service_unavailable',
      );
    }

    final activeData = activeJson['data'];
    final activeMemberships =
        activeData is Map<String, dynamic> && activeData['memberships'] is List
        ? (activeData['memberships'] as List)
              .whereType<Map<String, dynamic>>()
              .map(OpointMembership.fromJson)
              .toList(growable: false)
        : <OpointMembership>[];

    final pendingData = pendingJson['data'];
    final pendingMemberships = pendingData is List
        ? pendingData
              .whereType<Map<String, dynamic>>()
              .map(OpointPendingMembership.fromJson)
              .toList(growable: false)
        : <OpointPendingMembership>[];

    return OpointSession(
      accessToken: accessToken,
      refreshToken: refreshToken,
      userId: userId,
      email: email,
      emailVerified: emailVerified,
      memberships: activeMemberships,
      pendingMemberships: pendingMemberships,
    );
  }

  @override
  Future<void> requestPasswordReset({required String email}) async {
    final normalizedEmail = email.trim().toLowerCase();
    if (!RegExp(r'^[^\s@]+@[^\s@]+\.[^\s@]+$').hasMatch(normalizedEmail)) {
      throw const OpointAuthException(
        'Enter the verified email address on your Otya account.',
        code: 'invalid_email',
      );
    }

    late final http.Response response;
    try {
      response = await _client
          .post(
            _uri('/auth/forgot-password'),
            headers: _jsonHeaders,
            body: jsonEncode({'email': normalizedEmail}),
          )
          .timeout(const Duration(seconds: 20));
    } catch (_) {
      throw const OpointAuthException(
        'Could not reach Otya account recovery. Try again.',
        code: 'identity_unavailable',
      );
    }

    final data = _decode(response);
    if (response.statusCode < 200 ||
        response.statusCode >= 300 ||
        data['ok'] != true) {
      throw OpointAuthException(
        _string(data['error']).isNotEmpty
            ? _string(data['error'])
            : 'Password recovery is temporarily unavailable.',
        code: _stringOrNull(data['code']),
      );
    }
  }

  @override
  Future<void> resetPassword({
    required String email,
    required String otp,
    required String newPassword,
  }) async {
    final normalizedEmail = email.trim().toLowerCase();
    final normalizedOtp = otp.trim().toUpperCase();
    if (!RegExp(r'^[^\s@]+@[^\s@]+\.[^\s@]+$').hasMatch(normalizedEmail)) {
      throw const OpointAuthException(
        'Enter the verified email address on your Otya account.',
        code: 'invalid_email',
      );
    }
    if (!RegExp(r'^[A-Z][0-9]{4}$').hasMatch(normalizedOtp) ||
        newPassword.length < 8 ||
        newPassword.length > 128) {
      throw const OpointAuthException(
        'Enter a valid reset code and a password of 8 to 128 characters.',
        code: 'invalid_reset_input',
      );
    }

    late final http.Response response;
    try {
      response = await _client
          .post(
            _uri('/auth/reset-password'),
            headers: _jsonHeaders,
            body: jsonEncode({
              'email': normalizedEmail,
              'otp': normalizedOtp,
              'new_password': newPassword,
            }),
          )
          .timeout(const Duration(seconds: 20));
    } catch (_) {
      throw const OpointAuthException(
        'Could not reach Otya account recovery. Try again.',
        code: 'identity_unavailable',
      );
    }

    final data = _decode(response);
    if (response.statusCode < 200 ||
        response.statusCode >= 300 ||
        data['ok'] != true) {
      throw OpointAuthException(
        _string(data['error']).isNotEmpty
            ? _string(data['error'])
            : 'The reset code is invalid or expired. Request a new code.',
        code: _stringOrNull(data['code']),
      );
    }
  }

  @override
  Future<OpointSession> signIn({
    required String identifier,
    required String password,
    String? totpCode,
    String? recoveryCode,
  }) async {
    final rawIdentifier = identifier.trim();
    final isNewOtyaId = RegExp(
      r'^3id[0-9]{5}$',
      caseSensitive: false,
    ).hasMatch(rawIdentifier);
    final isLegacyOtyaId = RegExp(
      r'^2IS[0-9]{8}$',
      caseSensitive: false,
    ).hasMatch(rawIdentifier);
    if (!isNewOtyaId && !isLegacyOtyaId) {
      throw const OpointAuthException(
        'Enter your Otya User ID: 3id followed by five digits.',
        code: 'invalid_otya_id',
      );
    }
    final normalizedIdentifier = isNewOtyaId
        ? rawIdentifier.toLowerCase()
        : rawIdentifier.toUpperCase();

    final payload = <String, dynamic>{
      'identifier': normalizedIdentifier,
      'password': password,
      if (totpCode != null && totpCode.trim().isNotEmpty)
        'totp_code': totpCode.trim(),
      if (recoveryCode != null && recoveryCode.trim().isNotEmpty)
        'recovery_code': recoveryCode.trim(),
    };

    late final http.Response response;
    try {
      response = await _client
          .post(
            _uri('/auth/login'),
            headers: _jsonHeaders,
            body: jsonEncode(payload),
          )
          .timeout(const Duration(seconds: 15));
    } catch (_) {
      throw const OpointAuthException(
        'Could not reach Otya ID. Check your connection and try again.',
        code: 'identity_unavailable',
      );
    }

    final data = _decode(response);
    final user = data['user'];
    final accessToken = _stringOrNull(data['access_token']);
    final refreshToken = _stringOrNull(data['refresh_token']);

    if (response.statusCode < 200 ||
        response.statusCode >= 300 ||
        data['ok'] != true) {
      throw OpointAuthException(
        _string(data['error']).isNotEmpty
            ? _string(data['error'])
            : 'Sign-in failed. Check your details and try again.',
        code: _stringOrNull(data['code']),
      );
    }

    if (accessToken == null ||
        refreshToken == null ||
        user is! Map<String, dynamic>) {
      throw const OpointAuthException(
        'Otya ID returned an incomplete session. Please try again.',
        code: 'invalid_identity_response',
      );
    }

    final userId = _stringOrNull(user['id']);
    final userEmail = _stringOrNull(user['email']);
    if (userId == null || userEmail == null) {
      throw const OpointAuthException(
        'Otya ID returned an incomplete account profile.',
        code: 'invalid_identity_profile',
      );
    }

    await _tokenStore.saveTokens(
      accessToken: accessToken,
      refreshToken: refreshToken,
    );

    return _loadWorkspace(
      accessToken: accessToken,
      refreshToken: refreshToken,
      userId: userId,
      email: userEmail,
      emailVerified:
          user['is_verified'] == true ||
          user['is_verified'] == 1 ||
          user['email_verified'] == true,
    );
  }

  @override
  Future<OpointSession?> restoreSession() async {
    final storedAccess = await _tokenStore.readAccessToken();
    final storedRefresh = await _tokenStore.readRefreshToken();
    if (storedAccess == null ||
        storedAccess.isEmpty ||
        storedRefresh == null ||
        storedRefresh.isEmpty) {
      return null;
    }

    var accessToken = storedAccess;
    var refreshToken = storedRefresh;
    late final Map<String, dynamic> identity;

    try {
      var verifyResponse = await _client
          .get(
            _uri('/auth/verify'),
            headers: {
              'Accept': 'application/json',
              'Authorization': 'Bearer $accessToken',
            },
          )
          .timeout(const Duration(seconds: 10));
      var verifyData = _decode(verifyResponse);

      if (verifyResponse.statusCode == 401 ||
          verifyResponse.statusCode == 403) {
        final refreshResponse = await _client
            .post(
              _uri('/auth/refresh'),
              headers: _jsonHeaders,
              body: jsonEncode({'refresh_token': refreshToken}),
            )
            .timeout(const Duration(seconds: 10));
        final refreshData = _decode(refreshResponse);
        final renewedAccess = _stringOrNull(refreshData['access_token']);
        if (refreshResponse.statusCode < 200 ||
            refreshResponse.statusCode >= 300 ||
            renewedAccess == null) {
          await _tokenStore.clear();
          return null;
        }
        accessToken = renewedAccess;
        refreshToken =
            _stringOrNull(refreshData['refresh_token']) ?? refreshToken;
        await _tokenStore.saveTokens(
          accessToken: accessToken,
          refreshToken: refreshToken,
        );

        verifyResponse = await _client
            .get(
              _uri('/auth/verify'),
              headers: {
                'Accept': 'application/json',
                'Authorization': 'Bearer $accessToken',
              },
            )
            .timeout(const Duration(seconds: 10));
        verifyData = _decode(verifyResponse);
      }

      if (verifyResponse.statusCode == 401 ||
          verifyResponse.statusCode == 403) {
        await _tokenStore.clear();
        return null;
      }
      if (verifyResponse.statusCode < 200 || verifyResponse.statusCode >= 300) {
        throw const OpointAuthException(
          'Could not verify the saved Otya ID session.',
          code: 'session_verification_unavailable',
        );
      }
      if (verifyData['ok'] != true) {
        await _tokenStore.clear();
        return null;
      }
      identity = verifyData;
    } on OpointAuthException {
      rethrow;
    } catch (_) {
      throw const OpointAuthException(
        'Could not verify your saved Otya ID session. Please retry.',
        code: 'session_verification_unavailable',
      );
    }

    final userId = _stringOrNull(identity['user_id']);
    final email = _stringOrNull(identity['email']);
    if (userId == null || email == null) {
      await _tokenStore.clear();
      return null;
    }

    return _loadWorkspace(
      accessToken: accessToken,
      refreshToken: refreshToken,
      userId: userId,
      email: email,
      emailVerified:
          identity['email_verified'] == true ||
          identity['email_verified'] == 1 ||
          identity['email_verified'] == 'true',
    );
  }

  @override
  Future<OpointSession> acceptInvitation(String token) async {
    final accessToken = await _tokenStore.readAccessToken();
    final refreshToken = await _tokenStore.readRefreshToken();
    if (accessToken == null ||
        accessToken.isEmpty ||
        refreshToken == null ||
        refreshToken.isEmpty) {
      throw const OpointAuthException(
        'Sign in to your Otya ID before accepting an invitation.',
        code: 'sign_in_required',
      );
    }

    final normalizedToken = token.trim().toLowerCase();
    if (!RegExp(r'^[a-f0-9]{64}$').hasMatch(normalizedToken)) {
      throw const OpointAuthException(
        'Enter the complete 64-character invitation code.',
        code: 'invalid_invitation_token',
      );
    }

    late final http.Response response;
    try {
      response = await _client
          .post(
            _uri('/opoint/staff/invitations/accept'),
            headers: {
              'Accept': 'application/json',
              'Content-Type': 'application/json',
              'Authorization': 'Bearer $accessToken',
            },
            body: jsonEncode({'token': normalizedToken}),
          )
          .timeout(const Duration(seconds: 15));
    } catch (_) {
      throw const OpointAuthException(
        'Could not reach Atlas. Your invitation code has not been confirmed.',
        code: 'invitation_service_unavailable',
      );
    }

    final payload = _decode(response);
    if (response.statusCode < 200 || response.statusCode >= 300) {
      final errorCode = _stringOrNull(payload['error']);
      final messages = <String, String>{
        'verified_account_email_required':
            'Verify your Otya account email before accepting this invitation.',
        'invalid_invitation_token':
            'The invitation code is invalid. Check the code and try again.',
        'invitation_not_found_or_used':
            'This invitation was not found or has already been used.',
        'invitation_email_mismatch':
            'This invitation belongs to a different email address.',
        'invitation_expired': 'This invitation has expired. Ask your company administrator for a new one.',
        'invitation_scope_unavailable':
            'The invited company or branch is not currently available.',
        'company_membership_already_exists':
            'A company membership already exists for this Otya ID.',
      };
      throw OpointAuthException(
        (errorCode == null ? null : messages[errorCode]) ?? 'The invitation could not be accepted. Contact your company administrator.',
        code: errorCode,
      );
    }

    final restored = await restoreSession();
    if (restored == null) {
      throw const OpointAuthException(
        'The invitation was accepted, but the Otya ID session needs to be renewed. Sign in again to view your membership.',
        code: 'session_refresh_required',
      );
    }
    return restored;
  }

  Future<String> _requireAccessToken() async {
    final token = await _tokenStore.readAccessToken();
    if (token == null || token.isEmpty) {
      throw const OpointAuthException(
        'Sign in to your Otya ID before using Atlas phone verification.',
        code: 'sign_in_required',
      );
    }
    return token;
  }

  @override
  Future<List<AgencyHistoryRecord>> loadAgencyHistory({
    required String companyId,
  }) async {
    final token = await _tokenStore.readAccessToken();
    if (token == null || token.isEmpty || companyId.trim().isEmpty) {
      throw const OpointAuthException(
        'Sign in and select an authorized company.',
        code: 'agency_history_access_required',
      );
    }
    late final http.Response response;
    try {
      final request = http.Request('GET', _uri('/opoint/agency/operations'))
        ..followRedirects = false
        ..headers.addAll({
          'Accept': 'application/json',
          'Authorization': 'Bearer $token',
          'x-company-id': companyId,
          'Cache-Control': 'no-store',
        });
      response = await _client
          .send(request)
          .then(http.Response.fromStream)
          .timeout(const Duration(seconds: 12));
    } catch (_) {
      throw const OpointAuthException(
        'Agency records are temporarily unavailable.',
        code: 'agency_history_unavailable',
      );
    }
    if (response.statusCode == 401 || response.statusCode == 403) {
      throw const OpointAuthException(
        'Mobile Money access is not available for this session.',
        code: 'agency_history_access_denied',
      );
    }
    if (response.statusCode != 200) {
      throw const OpointAuthException(
        'Agency records are temporarily unavailable.',
        code: 'agency_history_unavailable',
      );
    }
    final data = _decode(response)['data'];
    if (data is! List || data.length > 100) {
      throw const OpointAuthException(
        'Atlas could not verify the agency history response.',
        code: 'agency_history_invalid',
      );
    }
    return List.unmodifiable(
      data.map((row) {
        if (row is! Map<String, dynamic>) {
          throw const OpointAuthException(
            'Atlas could not verify the agency record.',
            code: 'agency_history_invalid',
          );
        }
        return AgencyHistoryRecord.fromJson(row);
      }),
    );
  }

  @override
  Future<bool> phoneVerificationEnabled() async {
    late final http.Response response;
    try {
      response = await _client
          .get(
            _uri('/opoint/capabilities'),
            headers: const {'Accept': 'application/json'},
          )
          .timeout(const Duration(seconds: 10));
    } catch (_) {
      throw const OpointAuthException(
        'Atlas capabilities are temporarily unavailable.',
        code: 'capabilities_unavailable',
      );
    }
    final data = _decode(response);
    if (response.statusCode < 200 || response.statusCode >= 300) {
      throw OpointAuthException(
        _string(data['error']).isNotEmpty
            ? _string(data['error'])
            : 'Atlas capabilities are temporarily unavailable.',
        code: _stringOrNull(data['code']),
      );
    }
    return data['phoneVerificationEnabled'] == true;
  }

  @override
  Future<String> requestPhoneVerification({
    required String companyId,
    required String phoneNumber,
  }) async {
    final normalizedPhone = phoneNumber.trim();
    if (!RegExp(r'^[+]256[0-9]{9}$').hasMatch(normalizedPhone)) {
      throw const OpointAuthException(
        'Enter a Uganda mobile number in +256 format.',
        code: 'invalid_uganda_phone_number',
      );
    }
    final token = await _requireAccessToken();
    final result = await _submitPhoneVerification(
      path: '/opoint/account/phone/request',
      companyId: companyId,
      token: token,
      body: {'phone_number': normalizedPhone},
      acceptedStatuses: const {200, 202},
    );
    return switch (_stringOrNull(result['status'])) {
      'accepted' => 'accepted',
      'already_verified' => 'already_verified',
      _ => 'unknown',
    };
  }

  @override
  Future<void> verifyPhoneVerification({
    required String companyId,
    required String otp,
  }) async {
    final normalizedOtp = otp.trim().toUpperCase();
    if (!RegExp(r'^[A-Z][0-9]{4}$').hasMatch(normalizedOtp)) {
      throw const OpointAuthException(
        'Enter the five-character code sent to your phone.',
        code: 'invalid_verification_code',
      );
    }
    final token = await _requireAccessToken();
    await _submitPhoneVerification(
      path: '/opoint/account/phone/verify',
      companyId: companyId,
      token: token,
      body: {'otp': normalizedOtp},
      acceptedStatuses: const {200},
    );
  }

  Future<Map<String, dynamic>> _submitPhoneVerification({
    required String path,
    required String companyId,
    required String token,
    required Map<String, dynamic> body,
    required Set<int> acceptedStatuses,
  }) async {
    late final http.Response response;
    try {
      response = await _client
          .post(
            _uri(path),
            headers: {
              'Accept': 'application/json',
              'Content-Type': 'application/json',
              'Authorization': 'Bearer $token',
              'x-company-id': companyId,
            },
            body: jsonEncode(body),
          )
          .timeout(const Duration(seconds: 15));
    } catch (_) {
      throw const OpointAuthException(
        'Atlas phone verification is temporarily unavailable. Try again.',
        code: 'phone_verification_unavailable',
      );
    }
    final data = _decode(response);
    if (!acceptedStatuses.contains(response.statusCode) || data['ok'] != true) {
      final code = _stringOrNull(data['error']) ?? _stringOrNull(data['code']);
      const messages = {
        'phone_verification_disabled':
            'Atlas phone verification is not enabled yet.',
        'company_access_denied':
            'An active Atlas company membership is required.',
        'invalid_uganda_phone_number':
            'Enter a valid Uganda mobile number in +256 format.',
        'invalid_or_expired_verification_code':
            'That code is invalid or expired. Request a new code.',
        'phone_verification_unavailable':
            'Atlas phone verification is temporarily unavailable.',
      };
      throw OpointAuthException(
        (code == null ? null : messages[code]) ??
            'Phone verification could not be completed. Try again.',
        code: code,
      );
    }
    return data;
  }

  @override
  Future<void> signOut() async {
    final refreshToken = await _tokenStore.readRefreshToken();
    await _tokenStore.clear();
    if (refreshToken == null || refreshToken.isEmpty) return;
    try {
      await _client
          .post(
            _uri('/auth/logout'),
            headers: _jsonHeaders,
            body: jsonEncode({'refresh_token': refreshToken}),
          )
          .timeout(const Duration(seconds: 8));
    } catch (_) {
      // Local sign-out always completes, even when the network is unavailable.
    }
  }

  Map<String, dynamic> _decode(http.Response response) {
    try {
      final value = jsonDecode(response.body);
      if (value is Map<String, dynamic>) return value;
    } catch (_) {
      // Avoid returning server HTML or raw upstream details to the UI.
    }
    return <String, dynamic>{};
  }

  static String _string(dynamic value) => value is String ? value.trim() : '';

  static String? _stringOrNull(dynamic value) {
    final result = _string(value);
    return result.isEmpty ? null : result;
  }
}
