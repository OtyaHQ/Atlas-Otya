import 'dart:async';
import 'dart:convert';

import 'package:http/http.dart' as http;

enum AtlasStaffOperation {
  capabilities('GET', '/atlas/capabilities'),
  branches('GET', '/atlas/branches'),
  products('GET', '/atlas/products'),
  stock('GET', '/atlas/stock'),
  sales('GET', '/atlas/sales'),
  purchaseLookup('GET', '/atlas/retail/purchase-lookup'),
  cashSessions('GET', '/atlas/cash/sessions'),
  quote('POST', '/atlas/retail/collection-quote'),
  cashSale('POST', '/atlas/sales'),
  saleStatus('GET', '/atlas/retail/cash-sale-status');

  const AtlasStaffOperation(this.method, this.path);
  final String method;
  final String path;
}

class AtlasStaffFailure implements Exception {
  const AtlasStaffFailure(this.status, [this.code = 'unavailable']);
  final int status;
  final String code;
}

abstract interface class AtlasStaffOperationsProvider {
  AtlasStaffApi get staffApi;
}

class AtlasStaffApi {
  AtlasStaffApi({
    required http.Client client,
    required String apiBase,
    required Future<String?> Function() accessToken,
  }) : this._(client, Uri.parse(apiBase), accessToken);

  AtlasStaffApi._(this._client, this._base, this._accessToken) {
    if (_base.scheme != 'https' ||
        _base.host.isEmpty ||
        _base.userInfo.isNotEmpty ||
        _base.hasQuery ||
        _base.hasFragment ||
        _base.path != '/v1') {
      throw ArgumentError('An HTTPS Otya API origin is required.');
    }
  }
  final http.Client _client;
  final Uri _base;
  final Future<String?> Function() _accessToken;
  static final _id = RegExp(r'^[A-Za-z0-9._:-]{1,80}$');
  static final _key = RegExp(r'^[a-f0-9]{32}$');

  Future<Map<String, dynamic>> request(
    AtlasStaffOperation op, {
    required String companyId,
    String? branchId,
    String? search,
    String? receipt,
    String? key,
    Map<String, dynamic>? body,
  }) async {
    final scoped =
        op != AtlasStaffOperation.capabilities &&
        op != AtlasStaffOperation.branches;
    final write =
        op == AtlasStaffOperation.cashSale || op == AtlasStaffOperation.quote;
    final keyed =
        op == AtlasStaffOperation.cashSale ||
        op == AtlasStaffOperation.saleStatus;
    if (!_id.hasMatch(companyId) ||
        (scoped && (branchId == null || !_id.hasMatch(branchId))) ||
        (!scoped && branchId != null) ||
        (keyed != (key != null)) ||
        (key != null && !_key.hasMatch(key)) ||
        (write != (body != null)) ||
        (search != null &&
            (op != AtlasStaffOperation.products ||
                search.length > 80 ||
                RegExp(r'[\x00-\x1f\x7f]').hasMatch(search))) ||
        ((op == AtlasStaffOperation.purchaseLookup) != (receipt != null)) ||
        (receipt != null && !_id.hasMatch(receipt))) {
      throw const AtlasStaffFailure(400, 'invalid_scope');
    }
    try {
      final token = await _accessToken();
      if (token == null ||
          token.isEmpty ||
          token.length > 8192 ||
          RegExp(r'\s').hasMatch(token)) {
        throw const AtlasStaffFailure(401, 'sign_in_required');
      }
      final query = <String, String>{
        if (search != null && search.isNotEmpty) 'q': search,
        if (receipt != null) 'receipt': receipt,
        if (op == AtlasStaffOperation.cashSessions) 'workArea': 'RETAIL',
      };
      final uri = _base.replace(
        path: _base.path + op.path,
        queryParameters: query.isEmpty ? null : query,
      );
      final req = http.Request(op.method, uri)
        ..followRedirects = false
        ..headers.addAll({
          'Accept': 'application/json',
          'Authorization': 'Bearer $token',
          'Cache-Control': 'no-store',
          'x-company-id': companyId,
          if (branchId != null) 'x-branch-id': branchId,
          if (key != null) 'idempotency-key': key,
          if (body != null) 'Content-Type': 'application/json',
        });
      if (body != null) req.body = jsonEncode(body);
      return await (() async {
        final response = await _client.send(req);
        if (response.statusCode >= 300 && response.statusCode < 400) {
          throw const AtlasStaffFailure(503);
        }
        final bytes = <int>[];
        await for (final chunk in response.stream) {
          if (bytes.length + chunk.length > 1024 * 1024) {
            throw const AtlasStaffFailure(503);
          }
          bytes.addAll(chunk);
        }
        final decoded = jsonDecode(utf8.decode(bytes));
        if (decoded is! Map<String, dynamic>) {
          throw const AtlasStaffFailure(503);
        }
        if (response.statusCode < 200 || response.statusCode >= 300) {
          final error = decoded['error'];
          throw AtlasStaffFailure(
            response.statusCode,
            error == 'retail_total_changed'
                ? 'retail_total_changed'
                : error == 'cash_sale_not_observed'
                ? 'cash_sale_not_observed'
                : 'unavailable',
          );
        }
        if (op == AtlasStaffOperation.cashSale && response.statusCode != 201) {
          throw const AtlasStaffFailure(503);
        }
        return decoded;
      })().timeout(const Duration(seconds: 15));
    } on AtlasStaffFailure {
      rethrow;
    } catch (_) {
      throw const AtlasStaffFailure(503);
    }
  }

  static List<Map<String, dynamic>> rows(
    Map<String, dynamic> value, {
    int max = 100,
  }) {
    final data = value['data'];
    if (data is! List ||
        data.length > max ||
        data.any((x) => x is! Map<String, dynamic>)) {
      throw const AtlasStaffFailure(503, 'invalid_response');
    }
    return data.cast<Map<String, dynamic>>();
  }

  static Map<String, dynamic> object(Map<String, dynamic> value) {
    final data = value['data'];
    if (data is! Map<String, dynamic>) {
      throw const AtlasStaffFailure(503, 'invalid_response');
    }
    return data;
  }

  static bool validId(Object? value) => value is String && _id.hasMatch(value);
  static bool ugx(Object? value) =>
      value is int && value >= 0 && value <= 1000000000000;
}
